import "server-only";
// Import des demandes et des signatures dans Google Ads (conversions hors ligne). Voir lib/ads/offline-conversions.ts.
// Double verrou : CODEV_GOOGLE_ADS_WRITES_ENABLED=true ET CODEV_GOOGLE_ADS_OFFLINE_CONVERSIONS=true (serveur), plus le
// réglage « Envoyer les demandes à Google Ads » du client. Sans verrou ouvert, rien n'est envoyé et rien n'est consommé :
// la file attend. Tables : migration 20261241000000_lead_attribution_outcomes.sql (client non typé).
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { googleAccessToken, providerJson, type FetchLike } from "@/lib/providers/api";
import { ProviderError } from "@/lib/providers/errors";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import {
  ACTION_RESOURCE, DATA_MANAGER_ACCESS_CODES, DATA_MANAGER_ACCESS_MISSING, IMPORT_ACTION_TEMPLATES, MAX_ATTEMPTS, MAX_CLICK_AGE_DAYS, RETRY_HOURS,
  buildClickConversion, dataManagerRequest, importActionCreate, type ConversionKind, type ConversionLead,
} from "./offline-conversions";

type Env = Record<string, string | undefined>;
const db = () => getSupabaseServerClient() as unknown as SupabaseClient;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CUSTOMER = /^\d{10}$/;
const SYSTEM: Actor = { kind: "system", worker: "ads-offline-conversions" };
const MAX_UPLOADS_PER_TICK = 10;
const LEAD_FIELDS = "id,client_id,state,received_at,won_at,won_amount_eur,contact_email,contact_phone,gclid,gbraid,wbraid,ad_consent";

export function offlineConversionsServerEnabled(env: Env = process.env) {
  return env.CODEV_GOOGLE_ADS_WRITES_ENABLED === "true" && env.CODEV_GOOGLE_ADS_OFFLINE_CONVERSIONS === "true";
}

export type Account = { connectionId: string; account: string; manager: string | null; metadata: Record<string, unknown> };
export async function adsAccount(clientId: string): Promise<Account | null> {
  const { data, error } = await db().from("client_connections").select("id,external_account_id,status,metadata").eq("client_id", clientId).eq("provider", "google_ads").maybeSingle();
  const row = data as { id: string; external_account_id: string | null; status: string; metadata: Record<string, unknown> | null } | null;
  if (error || !row || row.status !== "connected") return null;
  const account = String(row.external_account_id ?? "").replace(/-/g, "");
  const metadata = row.metadata ?? {};
  const manager = typeof metadata.manager_customer_id === "string" ? metadata.manager_customer_id.replace(/-/g, "") : null;
  if (!CUSTOMER.test(account) || (manager && !CUSTOMER.test(manager))) return null;
  return { connectionId: row.id, account, manager, metadata };
}

export async function adsHeaders(manager: string | null, env: Env, fetchImpl?: FetchLike) {
  if (!env.GOOGLE_ADS_CLIENT_ID || !env.GOOGLE_ADS_CLIENT_SECRET || !env.GOOGLE_ADS_REFRESH_TOKEN) throw new Error("Connexion Google Ads incomplète.");
  const token = await googleAccessToken("google-ads", { clientId: env.GOOGLE_ADS_CLIENT_ID, clientSecret: env.GOOGLE_ADS_CLIENT_SECRET, refreshToken: env.GOOGLE_ADS_REFRESH_TOKEN }, fetchImpl);
  return {
    Authorization: `Bearer ${token}`, "Content-Type": "application/json",
    ...(env.GOOGLE_ADS_DEVELOPER_TOKEN ? { "developer-token": env.GOOGLE_ADS_DEVELOPER_TOKEN } : {}),
    ...(manager ? { "login-customer-id": manager } : {}),
  };
}

// --- Création des deux actions d'import (bouton de l'administrateur) -----------------------------------------------

export type ImportActions = { lead: string; won: string; owner: string; created: number };

/**
 * Crée (ou retrouve par nom) « Demande qualifiée (CODE-V OS) » et « Client signé (CODE-V OS) », de type import de
 * clics, dans le compte qui porte le suivi des conversions : le compte du client, ou son compte administrateur s'il
 * suit les conversions pour lui (suivi multicompte). Les noms de ressource sont enregistrés dans les réglages Leads.
 */
export async function setupImportActions(actor: Actor & { kind: "admin" }, clientId: string, env: Env = process.env, fetchImpl?: FetchLike): Promise<ImportActions> {
  if (!UUID.test(clientId)) throw new Error("Client invalide.");
  if (env.CODEV_GOOGLE_ADS_WRITES_ENABLED !== "true") throw new Error("Écriture Google Ads non activée sur le serveur (CODEV_GOOGLE_ADS_WRITES_ENABLED).");
  const account = await adsAccount(clientId);
  if (!account) throw new Error("Compte Google Ads du client non connecté.");
  const headers = await adsHeaders(account.manager, env, fetchImpl);
  const search = async <T,>(customer: string, query: string) => (await providerJson<{ results?: T[] }>("google-ads",
    `https://googleads.googleapis.com/v25/customers/${customer}/googleAds:search`, { method: "POST", fetchImpl, headers, body: JSON.stringify({ query }) })).results ?? [];
  const setting = (await search<{ customer?: { conversionTrackingSetting?: { crossAccountConversionTrackingId?: string | number } } }>(account.account,
    "SELECT customer.conversion_tracking_setting.cross_account_conversion_tracking_id FROM customer LIMIT 1"))[0]?.customer?.conversionTrackingSetting;
  const cross = setting?.crossAccountConversionTrackingId ? String(setting.crossAccountConversionTrackingId) : null;
  // Suivi multicompte : les actions et les imports vivent dans le compte administrateur.
  const owner = cross ? account.manager : account.account;
  if (!owner) throw new Error("Le suivi des conversions est porté par un compte administrateur non renseigné dans la connexion Google Ads.");
  const names = IMPORT_ACTION_TEMPLATES.map((t) => `'${t.name}'`).join(", ");
  const existing = await search<{ conversionAction?: { id?: string | number; name?: string } }>(owner,
    `SELECT conversion_action.id, conversion_action.name FROM conversion_action WHERE conversion_action.name IN (${names}) AND conversion_action.status != 'REMOVED'`);
  const ids = new Map<string, string>();
  for (const row of existing) if (row.conversionAction?.name && /^\d+$/.test(String(row.conversionAction.id))) ids.set(row.conversionAction.name, String(row.conversionAction.id));
  const missing = IMPORT_ACTION_TEMPLATES.filter((t) => !ids.has(t.name));
  if (missing.length) {
    await writeAudit(actor, { action: "ads.import_actions.create_requested", resource_type: "client", resource_id: clientId, metadata: { owner, names: missing.map((t) => t.name) } });
    const result = await providerJson<{ results?: { resourceName?: string }[] }>("google-ads", `https://googleads.googleapis.com/v25/customers/${owner}/conversionActions:mutate`, {
      method: "POST", fetchImpl, headers, body: JSON.stringify({ operations: missing.map((t) => ({ create: importActionCreate(t) })), partialFailure: false, validateOnly: false }),
    });
    for (const [index, item] of (result.results ?? []).entries()) {
      const match = item.resourceName?.match(ACTION_RESOURCE);
      if (!match || match[1] !== owner) throw new Error("Réponse Google Ads inattendue.");
      ids.set(missing[index].name, match[2]);
    }
  }
  const lead = ids.get(IMPORT_ACTION_TEMPLATES[0].name), won = ids.get(IMPORT_ACTION_TEMPLATES[1].name);
  if (!lead || !won) throw new Error("Actions d'import introuvables après création.");
  const actions = { lead: `customers/${owner}/conversionActions/${lead}`, won: `customers/${owner}/conversionActions/${won}` };
  const { error } = await db().from("lead_settings").update({ ads_lead_action: actions.lead, ads_won_action: actions.won, updated_at: new Date().toISOString(), updated_by: actor.userId.slice(0, 120) }).eq("client_id", clientId);
  if (error) throw new Error("Actions créées mais non enregistrées : enregistrez d’abord les réglages de l’Agent Leads (migration 20261241000000 appliquée ?).");
  await writeAudit(actor, { action: "ads.import_actions.ready", resource_type: "client", resource_id: clientId, metadata: { ...actions, created: missing.length } });
  return { ...actions, owner, created: missing.length };
}

// --- File d'envoi ---------------------------------------------------------------------------------------------------

type Settings = { client_id: string; ads_conversions_enabled: boolean; ads_lead_action: string | null; ads_won_action: string | null };
type QueueRow = { id: string; lead_id: string; client_id: string; kind: ConversionKind; attempts: number; conversion_action: string | null };

/**
 * Met en file les conversions à envoyer : demande qualifiée (tout sauf « Reçue » et « Indésirable ») de moins de
 * 90 jours, et signature avec montant. Idempotent (une ligne par demande et par type).
 */
export async function enqueueConversions(now = new Date()): Promise<{ queued: number }> {
  const settings = await db().from("lead_settings").select("client_id,ads_conversions_enabled,ads_lead_action,ads_won_action").eq("ads_conversions_enabled", true);
  if (settings.error) return { queued: 0 };
  let queued = 0;
  const since = new Date(now.getTime() - MAX_CLICK_AGE_DAYS * 86_400_000).toISOString();
  for (const s of (settings.data ?? []) as Settings[]) {
    const leads = await db().from("leads").select("id,state,received_at,won_at,won_amount_eur").eq("client_id", s.client_id).gte("received_at", since).not("state", "in", "(new,spam)").limit(500);
    if (leads.error || !leads.data?.length) continue;
    const ids = (leads.data as { id: string }[]).map((l) => l.id);
    const known = await db().from("lead_ads_conversions").select("lead_id,kind").in("lead_id", ids);
    if (known.error) continue;
    const seen = new Set(((known.data ?? []) as { lead_id: string; kind: string }[]).map((k) => `${k.lead_id}:${k.kind}`));
    const rows: Record<string, unknown>[] = [];
    const fresh = { status: "pending", attempts: 0, next_attempt_at: now.toISOString() };
    for (const lead of leads.data as { id: string; state: string; received_at: string; won_at: string | null; won_amount_eur: number | string | null }[]) {
      if (s.ads_lead_action && !seen.has(`${lead.id}:lead`)) rows.push({ ...fresh, lead_id: lead.id, client_id: s.client_id, kind: "lead", conversion_action: s.ads_lead_action, conversion_at: lead.received_at });
      if (s.ads_won_action && lead.state === "won" && lead.won_at && Number(lead.won_amount_eur) > 0 && !seen.has(`${lead.id}:won`))
        rows.push({ ...fresh, lead_id: lead.id, client_id: s.client_id, kind: "won", conversion_action: s.ads_won_action, conversion_at: lead.won_at, value_eur: Number(lead.won_amount_eur) });
    }
    if (!rows.length) continue;
    const { data, error } = await db().from("lead_ads_conversions").upsert(rows, { onConflict: "lead_id,kind", ignoreDuplicates: true }).select("id");
    if (!error) queued += data?.length ?? 0;
  }
  return { queued };
}

export const DATA_MANAGER_INGEST_URL = "https://datamanager.googleapis.com/v1/events:ingest";

/**
 * Jeton pour la Data Manager API (scope https://www.googleapis.com/auth/datamanager, sans jeton développeur).
 * GOOGLE_DATA_MANAGER_REFRESH_TOKEN si présent, sinon le jeton Google Ads (valable s'il a été émis avec les deux scopes).
 */
export async function dataManagerAuthHeaders(env: Env, fetchImpl?: FetchLike) {
  const refreshToken = env.GOOGLE_DATA_MANAGER_REFRESH_TOKEN || env.GOOGLE_ADS_REFRESH_TOKEN;
  if (!env.GOOGLE_ADS_CLIENT_ID || !env.GOOGLE_ADS_CLIENT_SECRET || !refreshToken) throw new Error("Connexion Google Ads incomplète.");
  const token = await googleAccessToken("google-ads", { clientId: env.GOOGLE_ADS_CLIENT_ID, clientSecret: env.GOOGLE_ADS_CLIENT_SECRET, refreshToken }, fetchImpl);
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

/** Code court d'un échec Data Manager (jamais de donnée du prospect). */
export function dataManagerErrorCode(error: unknown): string {
  if (error instanceof ProviderError) {
    if (error.status === 401 || error.status === 403 || (error.code && DATA_MANAGER_ACCESS_CODES.has(error.code))) return DATA_MANAGER_ACCESS_MISSING;
    return [error.status, error.code ?? error.kind].filter(Boolean).join(":").slice(0, 80) || "upload_failed";
  }
  return (error instanceof Error ? error.message : "network").replace(/[^\w .:-]/g, "").slice(0, 120) || "network";
}

export type UploadTick = { disabled?: "server"; queued: number; uploaded: number; skipped: number; failed: number; waiting: number };

/** Passage du planificateur : mise en file puis envoi d'au plus 10 conversions, une par appel (erreurs isolées). */
export async function runOfflineConversionsTick(now = new Date(), env: Env = process.env, fetchImpl?: FetchLike): Promise<UploadTick> {
  const { queued } = await enqueueConversions(now);
  const summary: UploadTick = { queued, uploaded: 0, skipped: 0, failed: 0, waiting: 0 };
  if (!offlineConversionsServerEnabled(env)) return { ...summary, disabled: "server" };
  const due = await db().from("lead_ads_conversions").select("id,lead_id,client_id,kind,attempts,conversion_action").eq("status", "pending").lte("next_attempt_at", now.toISOString()).order("created_at").limit(MAX_UPLOADS_PER_TICK);
  if (due.error || !due.data?.length) return summary;
  const accounts = new Map<string, Account | null>();
  let dataManagerHeaders: Record<string, string> | null = null;
  const at = now.toISOString();
  const update = (id: string, patch: Record<string, unknown>) => db().from("lead_ads_conversions").update({ ...patch, updated_at: at }).eq("id", id).eq("status", "pending");
  for (const row of due.data as QueueRow[]) {
    const lead = await db().from("leads").select(LEAD_FIELDS).eq("id", row.lead_id).maybeSingle();
    if (lead.error) { summary.waiting++; continue; }
    if (!lead.data) { await update(row.id, { status: "skipped", last_error: "lead_deleted" }); summary.skipped++; continue; }
    const action = row.conversion_action ?? "";
    const built = buildClickConversion({ lead: lead.data as ConversionLead, kind: row.kind, action, now });
    if (!built.ok) { await update(row.id, { status: "skipped", last_error: built.reason }); summary.skipped++; continue; }
    if (!accounts.has(row.client_id)) accounts.set(row.client_id, await adsAccount(row.client_id).catch(() => null));
    const account = accounts.get(row.client_id);
    const owner = action.match(ACTION_RESOURCE)?.[1];
    // L'action doit appartenir au compte du client ou à son compte administrateur (suivi multicompte).
    if (!account || !owner || (owner !== account.account && owner !== account.manager)) { await update(row.id, { status: "skipped", last_error: "account_mismatch" }); summary.skipped++; continue; }
    const request = dataManagerRequest({ event: built.event, action, manager: account.manager });
    if (!request) { await update(row.id, { status: "skipped", last_error: "action_missing" }); summary.skipped++; continue; }
    try {
      if (!dataManagerHeaders) dataManagerHeaders = await dataManagerAuthHeaders(env, fetchImpl);
      const response = await providerJson<{ requestId?: unknown }>("google-ads", DATA_MANAGER_INGEST_URL, {
        method: "POST", fetchImpl, headers: dataManagerHeaders, body: JSON.stringify(request),
      });
      await update(row.id, { status: "uploaded", uploaded_at: at, last_error: null, attempts: row.attempts + 1, matched_by: built.matchedBy });
      await writeAudit(SYSTEM, { action: "ads.offline_conversion.uploaded", resource_type: "lead", resource_id: row.lead_id, metadata: { client_id: row.client_id, kind: row.kind, matched_by: built.matchedBy, transport: "data_manager", request_id: typeof response?.requestId === "string" ? response.requestId.slice(0, 80) : null } });
      summary.uploaded++;
    } catch (error) {
      const code = dataManagerErrorCode(error);
      const retryAt = new Date(now.getTime() + RETRY_HOURS * 3_600_000).toISOString();
      if (code === DATA_MANAGER_ACCESS_MISSING) {
        // Configuration côté Google à faire : la conversion attend, sans consommer d'essai.
        await update(row.id, { last_error: code, next_attempt_at: retryAt });
        summary.waiting++;
      } else {
        await update(row.id, { status: row.attempts + 1 >= MAX_ATTEMPTS ? "failed" : "pending", last_error: code, attempts: row.attempts + 1, next_attempt_at: retryAt });
        summary.failed++;
      }
    }
  }
  return summary;
}

export type ConversionQueueView = { lead_id: string; kind: ConversionKind; status: string; last_error: string | null; uploaded_at: string | null; matched_by: string | null };

/** État de l'envoi à Google Ads pour les demandes affichées (écran Leads). */
export async function conversionStatuses(leadIds: string[]): Promise<ConversionQueueView[]> {
  if (!leadIds.length) return [];
  const { data, error } = await db().from("lead_ads_conversions").select("lead_id,kind,status,last_error,uploaded_at,matched_by").in("lead_id", leadIds.slice(0, 200));
  return error ? [] : (data ?? []) as ConversionQueueView[];
}

// --- Réglage par client (écran Leads) -------------------------------------------------------------------------------

export type AdsConversionSettings = { ready: boolean; enabled: boolean; leadAction: string | null; wonAction: string | null; serverEnabled: boolean; writesEnabled: boolean };

/** Réglage d'envoi à Google Ads du client ; ready=false tant que la migration 20261241000000 n'est pas appliquée. */
export async function readAdsConversionSettings(clientId: string, env: Env = process.env): Promise<AdsConversionSettings> {
  const base = { serverEnabled: offlineConversionsServerEnabled(env), writesEnabled: env.CODEV_GOOGLE_ADS_WRITES_ENABLED === "true" };
  if (!UUID.test(clientId)) return { ready: false, enabled: false, leadAction: null, wonAction: null, ...base };
  const { data, error } = await db().from("lead_settings").select("ads_conversions_enabled,ads_lead_action,ads_won_action").eq("client_id", clientId).maybeSingle();
  const row = data as { ads_conversions_enabled?: boolean; ads_lead_action?: string | null; ads_won_action?: string | null } | null;
  if (error) return { ready: false, enabled: false, leadAction: null, wonAction: null, ...base };
  return { ready: true, enabled: row?.ads_conversions_enabled === true, leadAction: row?.ads_lead_action ?? null, wonAction: row?.ads_won_action ?? null, ...base };
}

export async function saveAdsConversionsEnabled(actor: Actor & { kind: "admin" }, clientId: string, enabled: boolean): Promise<{ ok: boolean; message: string }> {
  if (!UUID.test(clientId)) return { ok: false, message: "Client invalide." };
  const current = await readAdsConversionSettings(clientId);
  if (!current.ready) return { ok: false, message: "Migration 20261241000000_lead_attribution_outcomes à appliquer." };
  if (enabled && (!current.leadAction || !current.wonAction)) return { ok: false, message: "Créez d’abord les actions d’import dans Google Ads (bouton ci-dessous)." };
  const { data, error } = await db().from("lead_settings").update({ ads_conversions_enabled: enabled, updated_at: new Date().toISOString(), updated_by: actor.userId.slice(0, 120) }).eq("client_id", clientId).select("client_id");
  if (error || !data?.length) return { ok: false, message: "Enregistrez d’abord les réglages de l’Agent Leads." };
  await writeAudit(actor, { action: "ads.offline_conversions.configured", resource_type: "client", resource_id: clientId, metadata: { enabled } });
  return { ok: true, message: enabled
    ? `Envoi à Google Ads activé : demandes qualifiées et signatures partent au prochain passage${current.serverEnabled ? "" : " (en attente : CODEV_GOOGLE_ADS_OFFLINE_CONVERSIONS=true à ajouter sur Vercel)"}.`
    : "Envoi à Google Ads désactivé." };
}
