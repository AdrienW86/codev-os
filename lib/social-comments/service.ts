import "server-only";
// Agent Messages et commentaires (étape « social_comments ») : toutes les 6 h, un client par passage, lecture des
// commentaires des posts Facebook et Instagram diffusés par CODE-V OS sur 30 jours (Graph API, LECTURE SEULE, jeton de
// Page déjà accordé). Signale les commentaires sans réponse de la Page, et en priorité les demandes commerciales.
// Ne répond jamais, ne masque ni ne supprime rien. Aucun texte ni nom d'internaute conservé. Sans IA, sans migration
// (relevé dans metric_snapshots, provider « social-comments »).
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import type { Actor } from "@/lib/core/actor";
import { getAgentByType, openIncident, resolveIncident } from "@/lib/agents/outputs";
import { metaOAuthConfig } from "@/lib/integrations/publications-oauth/config";
import { FACEBOOK_COMMENT_FIELDS, INSTAGRAM_COMMENT_FIELDS, metaStatsTransport, type MetaStatsTransport } from "@/lib/integrations/publications-meta-stats";
import { productionOAuthDeps } from "@/lib/publications/oauth/service";
import { isCredentialReference, type CredentialVault } from "@/lib/publications/connections/vault";
import { COMMENT_CODES, WINDOW_DAYS, commentsDue, commentsFingerprint, evaluateComments, mergeSummaries, readComments, summarizeComments, type CommentSummary } from "./model";

export const COMMENTS_PROVIDER = "social-comments";
const ACTOR: Actor = { kind: "system", worker: "social-comments" };
const MAX_POSTS = 20;
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const opaque = (v: unknown): v is string => typeof v === "string" && v.length >= 8 && v.length <= 8192 && /^[\x21-\x7e]+$/.test(v);

export type CommentsSummary = { disabled?: "meta" | "vault"; checked: number; failed: number; pending: number; alerts: number; resolved: number };
export type CommentsDeps = { db: SupabaseClient; vault: CredentialVault | null; meta: MetaStatsTransport | null };
export function productionCommentsDeps(): CommentsDeps {
  const meta = metaOAuthConfig();
  return { db: getSupabaseServerClient() as unknown as SupabaseClient, vault: productionOAuthDeps().vault, meta: meta ? metaStatsTransport(meta) : null };
}

type Delivery = { id: string; client_id: string; platform: string; remote_id: string | null; publication_account_id: string };

export async function runSocialCommentsTick(now = new Date(), deps: CommentsDeps = productionCommentsDeps(), options: { clientId?: string } = {}): Promise<CommentsSummary> {
  const summary: CommentsSummary = { checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0 };
  if (!deps.meta) return { ...summary, disabled: "meta" };
  if (!deps.vault) return { ...summary, disabled: "vault" };
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000).toISOString();
  const deliveries = await deps.db.from("publication_deliveries").select("id,client_id,platform,remote_id,publication_account_id").eq("status", "published").in("platform", ["facebook", "instagram"]).gte("scheduled_for", since).order("scheduled_for", { ascending: false }).limit(2000);
  if (deliveries.error) throw new Error("deliveries read");
  const byClient = new Map<string, Delivery[]>();
  for (const d of (deliveries.data ?? []) as Delivery[]) if (!options.clientId || d.client_id === options.clientId) byClient.set(d.client_id, [...(byClient.get(d.client_id) ?? []), d]);
  if (!byClient.size) return summary;
  const last = await deps.db.from("metric_snapshots").select("client_id,fetched_at").eq("provider", COMMENTS_PROVIDER).gte("fetched_at", new Date(now.getTime() - 2 * 86_400_000).toISOString()).order("fetched_at", { ascending: false }).limit(500);
  const lastAt = new Map<string, string>();
  for (const row of (last.data ?? []) as { client_id: string; fetched_at: string }[]) if (!lastAt.has(row.client_id)) lastAt.set(row.client_id, row.fetched_at);
  const due = [...byClient.keys()].filter((c) => Boolean(options.clientId) || commentsDue(lastAt.get(c) ?? null, now)).sort((a, b) => (lastAt.get(a) ?? "").localeCompare(lastAt.get(b) ?? ""));
  if (!due.length) return summary;
  const [clientId] = due;
  summary.pending = due.length - 1;

  const tokens = new Map<string, { token: string; owner: string } | null>();
  const parts: CommentSummary[] = [];
  let read = 0, errors = 0;
  for (const delivery of byClient.get(clientId)!.slice(0, MAX_POSTS)) {
    const access = await pageAccess(delivery, deps, tokens).catch(() => null);
    if (!access || !/^[0-9]{1,30}(_[0-9]{1,30})?$/.test(delivery.remote_id ?? "")) { errors++; continue; }
    const r = await deps.meta.read({ path: `${delivery.remote_id}/comments`, fields: delivery.platform === "facebook" ? FACEBOOK_COMMENT_FIELDS : INSTAGRAM_COMMENT_FIELDS, token: access.token }).catch(() => null);
    const comments = r?.status === 200 ? readComments(r.body) : null;
    if (!comments) { errors++; continue; }
    read++;
    parts.push(summarizeComments(comments, [access.owner], now, (id) => (delivery.platform === "facebook" ? `https://www.facebook.com/${id}` : `https://www.instagram.com/`)));
  }
  if (!read) { summary.failed++; return summary; }
  const result = mergeSummaries(parts);
  const findings = evaluateComments(result);
  const today = now.toISOString().slice(0, 10);
  await deps.db.from("metric_snapshots").upsert({ client_id: clientId, provider: COMMENTS_PROVIDER, metric_key: "daily", period_start: today, period_end: today,
    data: { posts_read: read, posts_failed: errors, unanswered: result.unanswered, requests: result.requests, oldest_unanswered_at: result.oldestUnansweredAt, findings }, fetched_at: now.toISOString() },
  { onConflict: "client_id,provider,metric_key,period_start,period_end" });
  summary.checked++;
  const agent = await getAgentByType("publications").catch(() => null);
  const open = new Set<string>();
  for (const finding of findings) {
    const fingerprint = commentsFingerprint(clientId, finding.code);
    open.add(fingerprint);
    const incident = await openIncident(ACTOR, { clientId, agentId: agent?.id ?? null, source: "publications", severity: finding.severity, title: finding.title, fingerprint,
      details: { code: finding.code, detail: finding.detail, fix: finding.fix, links: result.links, source: "Agent Messages et commentaires" } });
    if (incident.created) summary.alerts++;
  }
  // Seule une lecture complète (aucun post en échec) prouve qu'il ne reste plus de commentaire sans réponse.
  if (!errors) for (const code of COMMENT_CODES) { const fp = commentsFingerprint(clientId, code); if (!open.has(fp)) summary.resolved += await resolveIncident(ACTOR, fp); }
  return summary;
}

/** Jeton de Page et identifiant du propriétaire (Page Facebook, ou compte Instagram professionnel). */
export async function pageAccess(delivery: Pick<Delivery, "platform" | "publication_account_id">, deps: Pick<CommentsDeps, "db" | "vault" | "meta">, cache: Map<string, { token: string; owner: string } | null>) {
  if (cache.has(delivery.publication_account_id)) return cache.get(delivery.publication_account_id) ?? null;
  cache.set(delivery.publication_account_id, null);
  const account = await deps.db.from("publication_accounts").select("connection_id,external_account_id,parent_external_id").eq("id", delivery.publication_account_id).maybeSingle();
  const a = account.data as { connection_id: string | null; external_account_id: string; parent_external_id: string | null } | null;
  if (account.error || !a?.connection_id) return null;
  const pageId = delivery.platform === "facebook" ? a.external_account_id : a.parent_external_id;
  if (!pageId || !/^[0-9]{1,30}$/.test(pageId)) return null;
  const connection = await deps.db.from("client_connections").select("credential_reference,status").eq("id", a.connection_id).maybeSingle();
  const c = connection.data as { credential_reference?: unknown; status?: unknown } | null;
  if (connection.error || c?.status !== "active" || !isCredentialReference(c.credential_reference)) return null;
  const credential = await deps.vault!.readCredential(c.credential_reference, "meta").catch(() => null);
  if (!credential || !opaque(credential.accessToken)) return null;
  const r = await deps.meta!.read({ path: pageId, fields: "access_token", token: credential.accessToken }).catch(() => null);
  const token = r?.status === 200 ? record(r.body).access_token : null;
  if (!opaque(token)) return null;
  const value = { token, owner: delivery.platform === "facebook" ? pageId : a.external_account_id };
  cache.set(delivery.publication_account_id, value);
  return value;
}
