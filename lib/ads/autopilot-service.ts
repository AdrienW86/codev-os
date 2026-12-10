import "server-only";
// Pilote automatique Google Ads : réglages, journal, application et annulation.
// Triple verrou : CODEV_GOOGLE_ADS_WRITES_ENABLED=true ET CODEV_GOOGLE_ADS_AUTOPILOT=true (serveur) ET mode client
// différent de « off ». Chaque modification est écrite au journal AVANT l'appel Google Ads, auditée et annulable.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/require-admin";
import { getActiveScenario } from "@/lib/simulation/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { executeApprovedAdsChange } from "@/lib/ads/write-foundation";
import { negativesFromRecommendation } from "@/lib/ads/recommendation-negatives";
import { AUTOPILOT_MODES, DEFAULT_MAX_PER_CAMPAIGN_WEEK, type AutopilotCandidate, type AutopilotMode, type PauseCandidate, type PauseJournalEntry } from "@/lib/ads/autopilot";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const db = () => getSupabaseServerClient() as unknown as SupabaseClient;

export type AutopilotSettings = { available: boolean; mode: AutopilotMode; maxPerCampaignWeek: number; serverEnabled: boolean; maxCpc?: number | null };
export type AutopilotChange = { id: string; campaign_id: string; keyword: string; match_type: string; reason: string; status: string; created_at: string; applied_at: string | null; undone_at: string | null; error_code: string | null };

export function autopilotServerEnabled(env: Record<string, string | undefined> = process.env) {
  return env.CODEV_GOOGLE_ADS_WRITES_ENABLED === "true" && env.CODEV_GOOGLE_ADS_AUTOPILOT === "true";
}

export async function readAutopilotSettings(clientId: string): Promise<AutopilotSettings> {
  const serverEnabled = autopilotServerEnabled();
  if (!uuid.test(clientId)) return { available: false, mode: "off", maxPerCampaignWeek: DEFAULT_MAX_PER_CAMPAIGN_WEEK, serverEnabled };
  const { data, error } = await db().from("ads_autopilot_settings").select("mode,max_negatives_per_campaign_week").eq("client_id", clientId).maybeSingle();
  if (error) return { available: false, mode: "off", maxPerCampaignWeek: DEFAULT_MAX_PER_CAMPAIGN_WEEK, serverEnabled };
  const mode = AUTOPILOT_MODES.includes(data?.mode) ? data!.mode as AutopilotMode : "off";
  // Plafond de CPC (migration 20261236000000) : lu à part pour ne jamais casser le pilote si la colonne manque.
  const cap = await db().from("ads_autopilot_settings").select("max_cpc_eur").eq("client_id", clientId).maybeSingle();
  const maxCpc = !cap.error && cap.data?.max_cpc_eur !== null && cap.data?.max_cpc_eur !== undefined ? Number(cap.data.max_cpc_eur) : null;
  return { available: true, mode, maxPerCampaignWeek: Number(data?.max_negatives_per_campaign_week ?? DEFAULT_MAX_PER_CAMPAIGN_WEEK), serverEnabled, maxCpc };
}

/** Plafond de coût par clic du client (au-delà : alerte « campagne en difficulté » ; jamais une écriture d'enchère). */
export async function saveMaxCpc(clientId: string, value: unknown): Promise<{ ok: boolean; message: string }> {
  const { userId } = await requireAdmin();
  const raw = typeof value === "string" ? value.trim().replace(",", ".") : value;
  const cap = raw === "" || raw === null ? null : Number(raw);
  if (!uuid.test(clientId) || (cap !== null && (!Number.isFinite(cap) || cap <= 0 || cap > 100))) return { ok: false, message: "Plafond invalide (entre 0,01 et 100 €)." };
  const rounded = cap === null ? null : Math.round(cap * 100) / 100;
  const { error } = await db().from("ads_autopilot_settings").upsert({ client_id: clientId, max_cpc_eur: rounded, updated_by: userId, updated_at: new Date().toISOString() }, { onConflict: "client_id" });
  if (error) return { ok: false, message: "Plafond non enregistré : migration 20261236000000_ads_autopilot_extended à appliquer." };
  await writeAudit({ kind: "admin", userId }, { action: "ads.autopilot.max_cpc", resource_type: "client", resource_id: clientId, metadata: { max_cpc_eur: rounded } });
  return { ok: true, message: rounded === null ? "Plafond de CPC retiré." : `Plafond de CPC enregistré : ${String(rounded).replace(".", ",")} €.` };
}

export async function saveAutopilotMode(clientId: string, mode: unknown): Promise<{ ok: boolean; message: string }> {
  const { userId } = await requireAdmin();
  if (!uuid.test(clientId) || typeof mode !== "string" || !AUTOPILOT_MODES.includes(mode as AutopilotMode)) return { ok: false, message: "Réglage invalide." };
  const { error } = await db().from("ads_autopilot_settings").upsert({ client_id: clientId, mode, updated_by: userId, updated_at: new Date().toISOString() }, { onConflict: "client_id" });
  if (error) return { ok: false, message: "Réglage non enregistré : migration 20261205000000_ads_autopilot à appliquer." };
  await writeAudit({ kind: "admin", userId }, { action: "ads.autopilot.configured", resource_type: "client", resource_id: clientId, metadata: { mode } });
  return { ok: true, message: mode === "off" ? "Pilote automatique désactivé." : mode === "extended" ? "Autonomie étendue activée : négatifs et pauses de mots-clés coûteux à la prochaine veille quotidienne." : "Pilote automatique activé : mots-clés négatifs appliqués à la prochaine veille quotidienne." };
}

export async function listAutopilotChanges(clientId: string, limit = 50): Promise<AutopilotChange[] | null> {
  if (!uuid.test(clientId)) return null;
  const { data, error } = await db().from("ads_autopilot_changes").select("id,campaign_id,keyword,match_type,reason,status,created_at,applied_at,undone_at,error_code").eq("client_id", clientId).order("created_at", { ascending: false }).limit(Math.min(limit, 200));
  return error ? null : (data ?? []) as AutopilotChange[];
}

export async function autopilotJournal(clientId: string): Promise<PauseJournalEntry[]> {
  const { data, error } = await db().from("ads_autopilot_changes").select("campaign_id,keyword,status,created_at,kind,resource_name").eq("client_id", clientId).order("created_at", { ascending: false }).limit(1000);
  if (error) throw new Error("Journal du pilote automatique illisible.");
  return (data ?? []).map((row) => ({ campaignId: row.campaign_id, keyword: row.keyword, status: row.status, createdAt: row.created_at, kind: row.kind, resourceName: row.resource_name }));
}

/**
 * Autonomie étendue : met en pause les mots-clés retenus par planKeywordPauses. Journal d'abord (ressource attendue
 * enregistrée, migration 20261236000000), une mutation par mot-clé, effet vérifié sur le nom de ressource renvoyé.
 */
export async function applyKeywordPauses(actor: Actor, input: { clientId: string; account: string; managerId: string | null; candidates: PauseCandidate[]; jobId: string | null }) {
  const result = { applied: 0, uncertain: 0, skipped: 0 };
  if (!input.candidates.length) return result;
  if (!autopilotServerEnabled()) { result.skipped = input.candidates.length; return result; }
  for (const item of input.candidates) {
    const resourceName = `customers/${input.account}/adGroupCriteria/${item.adGroupId}~${item.criterionId}`;
    const { data: row, error } = await db().from("ads_autopilot_changes").insert({
      client_id: input.clientId, account_id: input.account, campaign_id: item.campaignId, keyword: item.keyword, match_type: item.matchType, reason: item.reason, kind: "keyword_pause",
      resource_name: resourceName, evidence: { cost: item.cost, clicks: item.clicks, detail: item.detail }, job_id: input.jobId,
    }).select("id").single();
    if (error || !row) { result.skipped++; continue; } // migration absente ou doublon actif : rien n'est écrit chez Google
    try {
      const executed = await executeApprovedAdsChange({ kind: "keyword_pause", customerId: input.account, campaignId: item.campaignId, adGroupId: item.adGroupId, criterionId: item.criterionId }, { approved: true, dryRun: false, managerId: input.managerId });
      const names = ((executed.response as { results?: { resourceName?: unknown }[] } | undefined)?.results ?? []).map((entry) => entry.resourceName);
      const ok = names.includes(resourceName);
      await db().from("ads_autopilot_changes").update({ status: ok ? "applied" : "uncertain", applied_at: new Date().toISOString() }).eq("id", row.id).eq("status", "pending");
      if (ok) result.applied++; else result.uncertain++;
      await writeAudit(actor, { action: "ads.autopilot.keyword_paused", resource_type: "client", resource_id: input.clientId, metadata: { account: input.account, campaignId: item.campaignId, keyword: item.keyword, verified: ok } });
    } catch {
      await db().from("ads_autopilot_changes").update({ status: "uncertain", error_code: "mutation_failed_or_unknown" }).eq("id", row.id).eq("status", "pending");
      await writeAudit(actor, { action: "ads.autopilot.failed", resource_type: "client", resource_id: input.clientId, metadata: { account: input.account, campaignId: item.campaignId, kind: "keyword_pause" } });
      result.uncertain++;
    }
  }
  return result;
}

/** Applique les candidats (déjà filtrés par planAutopilot) : journal d'abord, une mutation par campagne, relecture des noms de ressources. */
export async function applyAutopilot(actor: Actor, input: { clientId: string; account: string; managerId: string | null; candidates: AutopilotCandidate[]; jobId: string | null; requireAutopilotSwitch?: boolean }) {
  const result = { applied: 0, uncertain: 0, skipped: 0 };
  if (!input.candidates.length) return result;
  // Décision humaine (clic sur une recommandation) : seul l'interrupteur d'écriture Google Ads compte ; le pilote
  // automatique, lui, exige en plus CODEV_GOOGLE_ADS_AUTOPILOT.
  const allowed = input.requireAutopilotSwitch === false ? process.env.CODEV_GOOGLE_ADS_WRITES_ENABLED === "true" : autopilotServerEnabled();
  if (!allowed) { result.skipped = input.candidates.length; return result; }
  const byCampaign = new Map<string, AutopilotCandidate[]>();
  for (const candidate of input.candidates) byCampaign.set(candidate.campaignId, [...(byCampaign.get(candidate.campaignId) ?? []), candidate]);
  for (const [campaignId, items] of byCampaign) {
    const { data: rows, error } = await db().from("ads_autopilot_changes").insert(items.map((item) => ({
      client_id: input.clientId, account_id: input.account, campaign_id: campaignId, keyword: item.keyword, match_type: item.matchType, reason: item.reason,
      evidence: { cost: item.cost, clicks: item.clicks, detail: item.detail }, job_id: input.jobId,
    }))).select("id,keyword");
    if (error || !rows?.length) { result.skipped += items.length; continue; } // doublon actif ou migration absente : rien n'est écrit chez Google
    const ids = rows.map((row) => row.id as string);
    await writeAudit(actor, { action: "ads.autopilot.requested", resource_type: "client", resource_id: input.clientId, metadata: { account: input.account, campaignId, keywords: rows.map((row) => row.keyword) } });
    try {
      const executed = await executeApprovedAdsChange({ kind: "negative_keyword_add", customerId: input.account, campaignId, keywords: rows.map((row) => ({ text: row.keyword as string, matchType: "EXACT" as const })) }, { approved: true, dryRun: false, managerId: input.managerId });
      const names = ((executed.response as { results?: { resourceName?: unknown }[] } | undefined)?.results ?? []).map((item) => typeof item.resourceName === "string" ? item.resourceName : null);
      for (const [index, id] of ids.entries()) {
        const name = names[index];
        const valid = name && new RegExp(`^customers/${input.account}/campaignCriteria/${campaignId}~\\d+$`).test(name) ? name : null;
        await db().from("ads_autopilot_changes").update({ status: valid ? "applied" : "uncertain", resource_name: valid, applied_at: new Date().toISOString() }).eq("id", id).eq("status", "pending");
        if (valid) result.applied++; else result.uncertain++;
      }
      await writeAudit(actor, { action: "ads.autopilot.applied", resource_type: "client", resource_id: input.clientId, metadata: { account: input.account, campaignId, count: ids.length } });
    } catch {
      // Effet incertain (délai, réseau) : jamais de nouvel essai automatique ; visible et vérifiable dans le journal.
      await db().from("ads_autopilot_changes").update({ status: "uncertain", error_code: "mutation_failed_or_unknown" }).in("id", ids).eq("status", "pending");
      await writeAudit(actor, { action: "ads.autopilot.failed", resource_type: "client", resource_id: input.clientId, metadata: { account: input.account, campaignId } });
      result.uncertain += ids.length;
    }
  }
  return result;
}

/** Annulation par un administrateur : retire le négatif chez Google Ads, puis marque la ligne « annulée ». */
export async function undoAutopilotChange(changeId: string): Promise<{ ok: boolean; message: string }> {
  const { userId } = await requireAdmin();
  if (!uuid.test(changeId)) return { ok: false, message: "Modification inconnue." };
  if (await getActiveScenario()) return { ok: false, message: "Simulation active : aucune modification Google Ads." };
  const { data: row, error } = await db().from("ads_autopilot_changes").select("id,client_id,account_id,campaign_id,status,resource_name,keyword,kind").eq("id", changeId).maybeSingle();
  if (error || !row) return { ok: false, message: "Modification introuvable." };
  if (row.status !== "applied" || !row.resource_name) return { ok: false, message: "Seule une modification appliquée et vérifiée peut être annulée ici." };
  const { data: connection } = await getSupabaseServerClient().from("client_connections").select("external_account_id,status,metadata").eq("client_id", row.client_id).eq("provider", "google_ads").maybeSingle();
  const account = String(connection?.external_account_id ?? "").replace(/-/g, "");
  if (connection?.status !== "connected" || account !== row.account_id) return { ok: false, message: "Le compte Google Ads lié a changé : annulation à faire dans Google Ads." };
  const manager = (connection.metadata as { manager_customer_id?: string } | null)?.manager_customer_id?.replace(/-/g, "") ?? null;
  try {
    if (row.kind === "keyword_pause") {
      // Remise en service du mot-clé mis en pause : identifiants relus depuis la ressource enregistrée.
      const match = /^customers\/\d{10}\/adGroupCriteria\/(\d+)~(\d+)$/.exec(row.resource_name);
      if (!match) return { ok: false, message: "Ressource du mot-clé illisible : réactivation à faire dans Google Ads." };
      await executeApprovedAdsChange({ kind: "keyword_enable", customerId: account, campaignId: row.campaign_id, adGroupId: match[1], criterionId: match[2] }, { approved: true, dryRun: false, managerId: manager });
    } else await executeApprovedAdsChange({ kind: "negative_keyword_remove", customerId: account, campaignId: row.campaign_id, resourceNames: [row.resource_name] }, { approved: true, dryRun: false, managerId: manager });
  } catch { return { ok: false, message: "Google Ads a refusé l’annulation (droits ou écriture désactivée)." }; }
  await db().from("ads_autopilot_changes").update({ status: "undone", undone_at: new Date().toISOString(), undone_by: userId }).eq("id", changeId).eq("status", "applied");
  await writeAudit({ kind: "admin", userId }, { action: "ads.autopilot.undone", resource_type: "client", resource_id: row.client_id, metadata: { changeId, keyword: row.keyword } });
  return { ok: true, message: row.kind === "keyword_pause" ? `« ${row.keyword} » est de nouveau actif.` : `« ${row.keyword} » n’est plus exclu.` };
}

/**
 * « Exclure ces recherches » depuis une recommandation de l'Agent Google Ads (termes coûteux sans conversion ou
 * exclus par le client) : le clic de l'administrateur est la décision. Mots-clés négatifs EXACTS sur la campagne du
 * constat, journal d'abord, effet vérifié, annulables un par un dans Campagnes publicitaires → Pilote automatique.
 */
export async function applyRecommendationNegatives(recommendationId: string): Promise<{ ok: boolean; message: string }> {
  const { userId } = await requireAdmin();
  if (!uuid.test(recommendationId)) return { ok: false, message: "Recommandation inconnue." };
  if (await getActiveScenario()) return { ok: false, message: "Simulation active : aucune modification Google Ads." };
  if (process.env.CODEV_GOOGLE_ADS_WRITES_ENABLED !== "true") return { ok: false, message: "Écriture Google Ads désactivée sur le serveur (CODEV_GOOGLE_ADS_WRITES_ENABLED) : rien n’a été modifié." };
  const { data: reco, error } = await db().from("recommendations").select("id,client_id,status,payload").eq("id", recommendationId).maybeSingle();
  if (error || !reco) return { ok: false, message: "Recommandation introuvable." };
  if (!["pending", "accepted"].includes(reco.status)) return { ok: false, message: "Recommandation déjà close." };
  const journal = await autopilotJournal(reco.client_id).catch(() => null);
  if (!journal) return { ok: false, message: "Journal du pilote automatique illisible : rien n’a été modifié." };
  const plan = negativesFromRecommendation(reco.payload, journal.filter((entry) => entry.kind !== "keyword_pause").map((entry) => entry.keyword));
  if (!plan) return { ok: false, message: "Aucun terme à exclure (déjà exclus ou recommandation sans terme)." };
  const { data: connection } = await getSupabaseServerClient().from("client_connections").select("external_account_id,status,metadata").eq("client_id", reco.client_id).eq("provider", "google_ads").maybeSingle();
  const account = String(connection?.external_account_id ?? "").replace(/-/g, "");
  if (connection?.status !== "connected" || !/^\d{10}$/.test(account)) return { ok: false, message: "Compte Google Ads du client non connecté." };
  const manager = (connection.metadata as { manager_customer_id?: string } | null)?.manager_customer_id?.replace(/-/g, "") ?? null;
  const actor: Actor = { kind: "admin", userId };
  const candidates: AutopilotCandidate[] = plan.terms.map((term) => ({ campaignId: plan.campaignId, keyword: term.keyword, matchType: "EXACT", reason: plan.kind === "excluded_terms" ? "client_exclusion" : "off_target_waste",
    cost: term.cost ?? 0, clicks: term.clicks ?? 0, detail: "Exclusion validée par l’administrateur depuis la recommandation de l’Agent Google Ads" }));
  const result = await applyAutopilot(actor, { clientId: reco.client_id, account, managerId: manager, candidates, jobId: null, requireAutopilotSwitch: false });
  if (result.applied > 0) {
    await db().from("recommendations").update({ status: "accepted" }).eq("id", reco.id).in("status", ["pending", "accepted"]);
    await writeAudit(actor, { action: "recommendation.applied", resource_type: "recommendation", resource_id: reco.id, metadata: { kind: plan.kind, applied: result.applied, uncertain: result.uncertain, skipped: result.skipped } });
  }
  const saved = plan.terms.reduce((sum, term) => sum + (term.cost ?? 0), 0);
  if (!result.applied) return { ok: false, message: result.uncertain ? "Google Ads n’a pas confirmé l’exclusion : vérifiez le journal du pilote automatique." : "Aucune exclusion appliquée (déjà au journal ou écriture refusée)." };
  return { ok: true, message: `${result.applied} recherche(s) exclue(s) sur la campagne${saved ? ` (${saved.toFixed(2).replace(".", ",")} € dépensés sans conversion sur 30 jours)` : ""}. Annulable dans Google Ads → Gérer les campagnes (journal du pilote automatique).${result.uncertain ? ` ${result.uncertain} à vérifier.` : ""}` };
}
