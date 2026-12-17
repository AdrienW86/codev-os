import "server-only";
// Agent Messages et commentaires, volet réponses (étape « social_replies » du planificateur) : toutes les heures par
// client, relève les commentaires récents laissés sous les posts Facebook et Instagram diffusés par CODE-V OS, classe
// chaque commentaire et rédige une réponse dans le ton du client (budget IA du client, cadre de mission), publie les
// réponses validées et, si le client l'a choisi, les réponses aux compliments après le délai de relecture.
// Questions, demandes de devis ou de prix et critiques attendent toujours « Publier » dans /commentaires.
// Sans la migration 20261248000000 : rien ne tourne (étape « disabled », écran /commentaires l'indique).
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { withCharter } from "@/lib/harness/charter";
import { structuredResponse, withAiScope, isBudgetExceeded } from "@/lib/ai/metered";
import { agentsAiConfigured } from "@/lib/ai/models";
import { addressFromGuidelines, STYLE_GOOD_SCORE, styleFeedback } from "@/lib/copywriter/style";
import { clientBrandContext } from "@/lib/visual-agent/service";
import { metaOAuthConfig } from "@/lib/integrations/publications-oauth/config";
import { FACEBOOK_REPLY_FIELDS, INSTAGRAM_REPLY_FIELDS, metaStatsTransport, type MetaStatsTransport } from "@/lib/integrations/publications-meta-stats";
import { metaCommentReplyTransport, type MetaCommentReplyTransport } from "@/lib/integrations/meta-comment-replies";
import { productionOAuthDeps } from "@/lib/publications/oauth/service";
import type { CredentialVault } from "@/lib/publications/connections/vault";
import { pageAccess } from "@/lib/social-comments/service";
import {
  MAX_DRAFT_ATTEMPTS, RECENT_REPLIES, REPLY_SCHEMA, RETENTION_DAYS, autoPublishAt, parseSettingsForm, planCommentSync, readCommentsForReply, replyErrorLabel,
  replyFailureLabels, replyInput, replyInstructions, settingsFromRow, syncDue, validateReply,
  type Category, type Platform, type ReplyContext, type SocialReplySettings, type StoredComment,
} from "./model";

const ACTOR: Actor = { kind: "system", worker: "social-replies" };
const AGENT = "social-comments" as const;
const MAX_CLIENTS_PER_TICK = 2, MAX_POSTS = 20, MAX_DRAFTS_PER_TICK = 4, MAX_PUBLISH_PER_TICK = 4;
const DRAFT_MS = 45_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const missingTable = (error: unknown) => { const e = error as { code?: string; message?: string } | null; return e?.code === "42P01" || e?.code === "PGRST205" || /could not find the table|does not exist/i.test(e?.message ?? ""); };
type Row = Record<string, unknown>;
type Outcome = { ok: boolean; message: string };

export type SocialRepliesDeps = { db: SupabaseClient; vault: CredentialVault | null; meta: MetaStatsTransport | null; writer: MetaCommentReplyTransport | null };
export function productionSocialRepliesDeps(): SocialRepliesDeps {
  const meta = metaOAuthConfig();
  return { db: getSupabaseServerClient() as unknown as SupabaseClient, vault: productionOAuthDeps().vault, meta: meta ? metaStatsTransport(meta) : null, writer: meta ? metaCommentReplyTransport(meta) : null };
}
export type SocialRepliesSummary = { disabled?: "migration" | "meta" | "vault"; synced: number; newComments: number; drafted: number; draftFailed: number; published: number; publishFailed: number; failed: number };
type Delivery = { client_id: string; platform: Platform; remote_id: string | null; publication_account_id: string };

async function readSettings(db: SupabaseClient, clientIds: string[]): Promise<Map<string, SocialReplySettings>> {
  const map = new Map<string, SocialReplySettings>();
  if (!clientIds.length) return map;
  const { data, error } = await db.from("social_comment_settings").select("*").in("client_id", clientIds);
  if (error) throw error;
  for (const row of (data ?? []) as Row[]) map.set(String(row.client_id), settingsFromRow(row));
  return map;
}
const settingsOf = (map: Map<string, SocialReplySettings>, clientId: string) => map.get(clientId) ?? settingsFromRow(null);

async function syncClient(deps: SocialRepliesDeps, clientId: string, deliveries: Delivery[], now: Date, summary: SocialRepliesSummary): Promise<void> {
  const db = deps.db;
  const tokens = new Map<string, { token: string; owner: string } | null>();
  const failedPlatforms = new Set<Platform>();
  let read = 0;
  try {
    for (const delivery of deliveries.slice(0, MAX_POSTS)) {
      const access = await pageAccess(delivery, deps, tokens).catch(() => null);
      if (!access || !/^[0-9]{1,30}(_[0-9]{1,30})?$/.test(delivery.remote_id ?? "")) { failedPlatforms.add(delivery.platform); continue; }
      const r = await deps.meta!.read({ path: `${delivery.remote_id}/comments`, fields: delivery.platform === "facebook" ? FACEBOOK_REPLY_FIELDS : INSTAGRAM_REPLY_FIELDS, token: access.token }).catch(() => null);
      const comments = r?.status === 200 ? readCommentsForReply(r.body, delivery.platform, access.owner) : null;
      if (!comments) { failedPlatforms.add(delivery.platform); continue; }
      read++;
      if (!comments.length) continue;
      const stored = await db.from("social_comments").select("id,comment_id,status").in("comment_id", comments.map((c) => c.commentId));
      if (stored.error) throw Error("comments read");
      const plan = planCommentSync(comments, access.owner, (stored.data ?? []) as StoredComment[], now);
      if (plan.inserts.length) {
        const inserted = await db.from("social_comments").upsert(plan.inserts.map((c) => ({
          client_id: clientId, platform: c.platform, comment_id: c.commentId, post_id: delivery.remote_id, publication_account_id: delivery.publication_account_id,
          author: c.author, comment: c.text || null, comment_created_at: c.createdAt, status: "to_draft",
        })), { onConflict: "comment_id", ignoreDuplicates: true });
        if (inserted.error) throw Error("comments write");
        summary.newComments += plan.inserts.length;
      }
      if (plan.answered.length) await db.from("social_comments").update({ status: "replied_elsewhere", auto_publish_at: null, updated_at: now.toISOString() }).in("id", plan.answered).in("status", ["to_draft", "draft", "failed"]);
    }
  } catch (failure) {
    failedPlatforms.add("facebook");
    console.error("[social-replies] Relevé interrompu :", failure instanceof Error ? failure.message : "erreur");
  }
  const error = failedPlatforms.size
    ? `commentaires ${[...failedPlatforms].map((p) => (p === "facebook" ? "Facebook" : "Instagram")).join(" et ")} illisibles sur certains posts${failedPlatforms.has("instagram") ? " (droit instagram_manage_comments : reconnecter Instagram)" : ""}`.slice(0, 160)
    : null;
  await db.from("social_comment_settings").upsert({ client_id: clientId, last_sync_at: now.toISOString(), last_sync_error: error }, { onConflict: "client_id" });
  if (read) summary.synced++; else summary.failed++;
}

async function recentReplies(db: SupabaseClient, clientId: string, excludeId: string): Promise<string[]> {
  const { data } = await db.from("social_comments").select("id,draft,published_reply").eq("client_id", clientId).or("published_reply.not.is.null,draft.not.is.null").order("updated_at", { ascending: false }).limit(RECENT_REPLIES + 1);
  return ((data ?? []) as { id: string; draft: string | null; published_reply: string | null }[]).filter((r) => r.id !== excludeId).flatMap((r) => (r.published_reply ?? r.draft ? [String(r.published_reply ?? r.draft)] : [])).slice(0, RECENT_REPLIES);
}

type DraftRow = { id: string; client_id: string; platform: Platform; author: string | null; comment: string | null; draft_attempts: number };
async function draftOne(db: SupabaseClient, row: DraftRow, settings: SocialReplySettings, now: Date): Promise<"drafted" | "failed"> {
  let ctx: ReplyContext;
  try {
    const brand = await clientBrandContext(row.client_id, AGENT);
    const tone = [settings.toneNotes, brand.guidelines].filter(Boolean).join("\n");
    ctx = { business: { name: brand.client.name, activity: brand.client.activity, zone: brand.client.zone, facts: brand.facts, tone, signature: settings.signature },
      comment: { author: row.author, text: row.comment ?? "", platform: row.platform }, exclusions: brand.exclusions, address: addressFromGuidelines(tone), recent: await recentReplies(db, row.client_id, row.id) };
  } catch { return markDraftFailure(db, row, "empty_context"); }
  let feedback = "", lastReason = "ai_unavailable", lastCategory: Category | null = null;
  let best: { reply: string | null; category: Category; score: number | null } | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await withAiScope({ agent: AGENT, clientId: row.client_id }, () => structuredResponse(withCharter(AGENT, replyInstructions(ctx.address)),
        feedback ? `${replyInput(ctx)}\n\nPREMIER ESSAI REFUSÉ, à corriger : ${feedback}` : replyInput(ctx), REPLY_SCHEMA, { maxOutputTokens: 500, timeoutMs: DRAFT_MS, agent: AGENT, clientId: row.client_id }));
      const verdict = validateReply(result.value as Row, ctx);
      if (!verdict.ok) { lastReason = verdict.reason; lastCategory = verdict.category ?? lastCategory; if (verdict.reason === "refused") break; feedback = `${replyFailureLabels[verdict.reason] ?? verdict.reason}${verdict.detail ? ` (${verdict.detail})` : ""}`; continue; }
      best = { reply: verdict.reply, category: verdict.category, score: verdict.audit?.score ?? null };
      if (!verdict.audit || verdict.audit.score >= STYLE_GOOD_SCORE) break;
      feedback = styleFeedback(verdict.audit);
    } catch (error) { lastReason = isBudgetExceeded(error) ? "ai_budget_exceeded" : "ai_unavailable"; if (lastReason === "ai_budget_exceeded") break; }
  }
  if (!best) return markDraftFailure(db, row, lastReason, lastCategory);
  // Spam ou hors sujet : aucune réponse (rien n'est masqué ni supprimé), visible dans « Tous les commentaires ».
  if (!best.reply) {
    await db.from("social_comments").update({ status: "skipped", category: best.category, last_error: "Spam ou hors sujet : pas de réponse.", updated_at: now.toISOString() }).eq("id", row.id).eq("status", "to_draft");
    return "drafted";
  }
  await db.from("social_comments").update({ status: "draft", category: best.category, draft: best.reply, draft_score: best.score, draft_at: now.toISOString(), draft_attempts: (row.draft_attempts ?? 0) + 1,
    auto_publish_at: autoPublishAt(settings, best.category, row.comment ?? "", now), last_error: null, updated_at: now.toISOString() }).eq("id", row.id).eq("status", "to_draft");
  return "drafted";
}
async function markDraftFailure(db: SupabaseClient, row: DraftRow, reason: string, category: Category | null = null): Promise<"failed"> {
  const attempts = (row.draft_attempts ?? 0) + 1;
  const final = reason === "refused" || attempts >= MAX_DRAFT_ATTEMPTS;
  await db.from("social_comments").update({ status: final ? "failed" : "to_draft", ...(category ? { category } : {}), draft_attempts: attempts, last_error: (replyFailureLabels[reason] ?? reason).slice(0, 200), updated_at: new Date().toISOString() }).eq("id", row.id).eq("status", "to_draft");
  return "failed";
}

/** Publie une réponse sous le commentaire (après validation ou par la règle des compliments). */
async function publishReply(deps: SocialRepliesDeps, id: string, text: string, by: string, now: Date): Promise<Outcome> {
  const db = deps.db;
  const { data, error } = await db.from("social_comments").select("id,client_id,platform,comment_id,publication_account_id,status,category").eq("id", id).maybeSingle();
  const row = data as { id: string; client_id: string; platform: Platform; comment_id: string; publication_account_id: string | null; status: string; category: Category | null } | null;
  if (error || !row) return { ok: false, message: "Commentaire introuvable." };
  if (!["draft", "failed", "to_draft", "skipped"].includes(row.status)) return { ok: false, message: "Ce commentaire a déjà une réponse." };
  if (by === "auto" && (row.status !== "draft" || row.category !== "positive")) return { ok: false, message: "Publication automatique refusée." };
  if (!deps.writer || !deps.vault || !deps.meta) return { ok: false, message: "Connexion Meta non configurée." };
  const reply = text.replace(/\r/g, "").trim().slice(0, 1000);
  if (reply.length < 1) return { ok: false, message: "Réponse vide." };
  // Réservation : un seul envoi par commentaire, même en cas de double clic ou de passage concurrent du planificateur.
  const claimed = await db.from("social_comments").update({ status: "publishing", updated_at: now.toISOString() }).eq("id", id).eq("status", row.status).select("id");
  if (claimed.error || !claimed.data?.length) return { ok: false, message: "Publication déjà en cours." };
  const fail = async (message: string) => { await db.from("social_comments").update({ status: "failed", last_error: message.slice(0, 200), auto_publish_at: null, updated_at: new Date().toISOString() }).eq("id", id).eq("status", "publishing"); return { ok: false, message }; };
  const access = row.publication_account_id ? await pageAccess({ platform: row.platform, publication_account_id: row.publication_account_id }, deps, new Map()).catch(() => null) : null;
  if (!access) return fail(`Compte ${row.platform === "facebook" ? "Facebook" : "Instagram"} non connecté ou connexion expirée : reconnectez-le pour ce client.`);
  let response: { status: number; body: unknown };
  try { response = await deps.writer.reply({ platform: row.platform, commentId: row.comment_id, message: reply, token: access.token }); }
  catch { return fail("Meta ne répond pas : la réponse n’a peut-être pas été publiée, vérifiez le post avant de réessayer."); }
  if (response.status !== 200) return fail(replyErrorLabel(response.status, response.body, row.platform));
  await db.from("social_comments").update({ status: "published", published_reply: reply, published_at: now.toISOString(), published_by: by, auto_publish_at: null, last_error: null, updated_at: now.toISOString() }).eq("id", id);
  await writeAudit(by === "auto" ? ACTOR : { kind: "admin", userId: by }, { action: "social_comments.reply_published", resource_type: "client", resource_id: row.client_id, metadata: { platform: row.platform, category: row.category, automatic: by === "auto" } }).catch(() => undefined);
  return { ok: true, message: `Réponse publiée sur ${row.platform === "facebook" ? "Facebook" : "Instagram"}.` };
}

// options.clientId : lancement manuel pour ce client, relevé immédiat sans attendre l'échéance d'une heure.
export async function runSocialRepliesTick(now = new Date(), deps: SocialRepliesDeps = productionSocialRepliesDeps(), options: { clientId?: string; deadline?: number } = {}): Promise<SocialRepliesSummary> {
  const summary: SocialRepliesSummary = { synced: 0, newComments: 0, drafted: 0, draftFailed: 0, published: 0, publishFailed: 0, failed: 0 };
  const deadline = options.deadline ?? Date.now() + 100_000;
  const probe = await deps.db.from("social_comment_settings").select("client_id").limit(1);
  if (probe.error) { if (missingTable(probe.error)) return { ...summary, disabled: "migration" }; throw Error("social replies settings read"); }
  if (!deps.meta || !deps.writer) return { ...summary, disabled: "meta" };
  if (!deps.vault) return { ...summary, disabled: "vault" };
  if (options.clientId && !UUID.test(options.clientId)) return summary;

  // 1. Relevé des commentaires des posts diffusés sur 30 jours (une heure entre deux relevés d'un client).
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  let query = deps.db.from("publication_deliveries").select("client_id,platform,remote_id,publication_account_id").eq("status", "published").in("platform", ["facebook", "instagram"]).gte("scheduled_for", since).order("scheduled_for", { ascending: false }).limit(2000);
  if (options.clientId) query = query.eq("client_id", options.clientId);
  const deliveries = await query;
  if (!deliveries.error) {
    const byClient = new Map<string, Delivery[]>();
    for (const d of (deliveries.data ?? []) as Delivery[]) byClient.set(d.client_id, [...(byClient.get(d.client_id) ?? []), d]);
    const settings = await readSettings(deps.db, [...byClient.keys()]);
    const due = [...byClient.keys()].filter((id) => settingsOf(settings, id).enabled && (options.clientId || syncDue(settingsOf(settings, id), now)))
      .sort((a, b) => (settingsOf(settings, a).lastSyncAt ?? "").localeCompare(settingsOf(settings, b).lastSyncAt ?? ""));
    for (const clientId of due.slice(0, MAX_CLIENTS_PER_TICK)) { if (deadline - Date.now() < 30_000) break; await syncClient(deps, clientId, byClient.get(clientId)!, now, summary); }
  }

  // 2. Classement et brouillons (les plus anciens d'abord).
  if (agentsAiConfigured()) {
    let pendingQuery = deps.db.from("social_comments").select("id,client_id,platform,author,comment,draft_attempts").eq("status", "to_draft").order("first_seen_at", { ascending: true }).limit(MAX_DRAFTS_PER_TICK * 3);
    if (options.clientId) pendingQuery = pendingQuery.eq("client_id", options.clientId);
    const pending = await pendingQuery;
    if (!pending.error) {
      const rows = (pending.data ?? []) as DraftRow[];
      const draftSettings = await readSettings(deps.db, [...new Set(rows.map((r) => r.client_id))]);
      for (const row of rows.filter((r) => settingsOf(draftSettings, r.client_id).enabled).slice(0, MAX_DRAFTS_PER_TICK)) {
        if (deadline - Date.now() < DRAFT_MS * 2 + 5_000) break;
        if ((await draftOne(deps.db, row, settingsOf(draftSettings, row.client_id), now)) === "drafted") summary.drafted++; else summary.draftFailed++;
      }
    }
  }

  // 3. Publication automatique des réponses aux compliments (règle du client, après le délai de relecture).
  const autoRows = await deps.db.from("social_comments").select("id,client_id,draft,category,comment").eq("status", "draft").not("auto_publish_at", "is", null).lte("auto_publish_at", now.toISOString()).limit(MAX_PUBLISH_PER_TICK);
  if (!autoRows.error) {
    const rows = (autoRows.data ?? []) as { id: string; client_id: string; draft: string | null; category: Category | null; comment: string | null }[];
    const autoSettings = await readSettings(deps.db, [...new Set(rows.map((r) => r.client_id))]);
    for (const row of rows) {
      const s = settingsOf(autoSettings, row.client_id);
      // Règle retirée depuis la rédaction : la réponse reste à valider.
      if (!s.enabled || !row.draft || !row.category || !autoPublishAt(s, row.category, row.comment ?? "", now)) { await deps.db.from("social_comments").update({ auto_publish_at: null }).eq("id", row.id).eq("status", "draft"); continue; }
      if (deadline - Date.now() < 10_000) break;
      const r = await publishReply(deps, row.id, row.draft, "auto", now);
      if (r.ok) summary.published++; else summary.publishFailed++;
    }
  }

  // 4. Conservation : texte et prénom des internautes effacés 90 jours après le relevé (commentaires clos).
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * 86_400_000).toISOString();
  await deps.db.from("social_comments").update({ comment: null, author: null, purged_at: now.toISOString() }).in("status", ["published", "replied_elsewhere", "skipped", "failed"]).is("purged_at", null).lt("first_seen_at", cutoff);
  return summary;
}

// --- Écran /commentaires (administrateur) ------------------------------------------------------------------------
export type CommentRow = { id: string; platform: Platform; post_id: string; author: string | null; comment: string | null; comment_created_at: string; status: string; category: Category | null;
  draft: string | null; draft_score: number | null; auto_publish_at: string | null; published_reply: string | null; published_at: string | null; published_by: string | null; last_error: string | null };
export type SocialRepliesView = { ready: boolean; settings: SocialReplySettings; comments: CommentRow[]; stats: { toValidate: number; published30: number; accounts: number }; ai: boolean };

export async function getSocialRepliesView(clientId: string, now = new Date()): Promise<SocialRepliesView> {
  if (!UUID.test(clientId)) throw Error("invalid client");
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  const [settingsRow, comments, accounts] = await Promise.all([
    db.from("social_comment_settings").select("*").eq("client_id", clientId).maybeSingle(),
    db.from("social_comments").select("id,platform,post_id,author,comment,comment_created_at,status,category,draft,draft_score,auto_publish_at,published_reply,published_at,published_by,last_error").eq("client_id", clientId).order("comment_created_at", { ascending: false }).limit(200),
    db.from("publication_accounts").select("id").eq("client_id", clientId).eq("status", "active").in("platform", ["facebook", "instagram"]),
  ]);
  const base = { settings: settingsFromRow(null), comments: [], stats: { toValidate: 0, published30: 0, accounts: (accounts.data ?? []).length }, ai: agentsAiConfigured() };
  if (settingsRow.error || comments.error) { if ([settingsRow.error, comments.error].some(missingTable)) return { ...base, ready: false }; throw Error("comments read"); }
  const rows = (comments.data ?? []) as CommentRow[];
  const since = now.getTime() - 30 * 86_400_000;
  return { ...base, ready: true, settings: settingsFromRow(settingsRow.data as Row | null), comments: rows,
    stats: { ...base.stats, toValidate: rows.filter((r) => r.status === "draft" && !r.auto_publish_at).length, published30: rows.filter((r) => r.status === "published" && r.published_at && Date.parse(r.published_at) >= since).length } };
}

async function owned(db: SupabaseClient, clientId: string, id: string) {
  if (!UUID.test(clientId) || !UUID.test(id)) return null;
  const { data } = await db.from("social_comments").select("id,status").eq("id", id).eq("client_id", clientId).maybeSingle();
  return data as { id: string; status: string } | null;
}
export async function publishCommentReply(actor: Actor & { kind: "admin" }, clientId: string, id: string, text: string): Promise<Outcome> {
  const deps = productionSocialRepliesDeps();
  if (!(await owned(deps.db, clientId, id))) return { ok: false, message: "Commentaire introuvable." };
  return publishReply(deps, id, text, actor.userId, new Date());
}
export async function saveCommentDraft(_actor: Actor & { kind: "admin" }, clientId: string, id: string, text: string): Promise<Outcome> {
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  if (!(await owned(db, clientId, id))) return { ok: false, message: "Commentaire introuvable." };
  const draft = text.replace(/\r/g, "").trim().slice(0, 1000);
  if (!draft) return { ok: false, message: "Réponse vide." };
  // Une réponse modifiée à la main n'est jamais publiée automatiquement : elle attend « Publier ».
  const { error } = await db.from("social_comments").update({ draft, status: "draft", auto_publish_at: null, last_error: null, updated_at: new Date().toISOString() }).eq("id", id).in("status", ["draft", "failed", "to_draft", "skipped"]);
  return error ? { ok: false, message: "Enregistrement impossible." } : { ok: true, message: "Réponse enregistrée (publication automatique annulée pour ce commentaire)." };
}
export async function skipComment(_actor: Actor & { kind: "admin" }, clientId: string, id: string): Promise<Outcome> {
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  if (!(await owned(db, clientId, id))) return { ok: false, message: "Commentaire introuvable." };
  const { error } = await db.from("social_comments").update({ status: "skipped", auto_publish_at: null, updated_at: new Date().toISOString() }).eq("id", id).in("status", ["draft", "failed", "to_draft"]);
  return error ? { ok: false, message: "Mise à jour impossible." } : { ok: true, message: "Commentaire laissé sans réponse." };
}
export async function redraftComment(_actor: Actor & { kind: "admin" }, clientId: string, id: string): Promise<Outcome> {
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  if (!(await owned(db, clientId, id))) return { ok: false, message: "Commentaire introuvable." };
  const { error } = await db.from("social_comments").update({ status: "to_draft", draft: null, draft_attempts: 0, auto_publish_at: null, last_error: null, updated_at: new Date().toISOString() }).eq("id", id).in("status", ["draft", "failed", "skipped"]);
  return error ? { ok: false, message: "Mise à jour impossible." } : { ok: true, message: "Nouvelle réponse demandée : elle arrive au prochain passage (quelques minutes)." };
}
export async function saveSocialReplySettings(actor: Actor & { kind: "admin" }, clientId: string, form: FormData): Promise<Outcome> {
  if (!UUID.test(clientId)) return { ok: false, message: "Client inconnu." };
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  const payload = parseSettingsForm(form);
  const { error } = await db.from("social_comment_settings").upsert({ client_id: clientId, ...payload, updated_by: actor.userId, updated_at: new Date().toISOString() }, { onConflict: "client_id" });
  // Règle des compliments retirée ou agent coupé : plus aucune publication automatique en attente pour ce client.
  if (!error && (!payload.enabled || !payload.auto_publish)) await db.from("social_comments").update({ auto_publish_at: null }).eq("client_id", clientId).eq("status", "draft");
  return error ? { ok: false, message: "Enregistrement impossible." } : { ok: true, message: "Réglages enregistrés." };
}
