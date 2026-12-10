import "server-only";
// Agent Mesure des conversions (étape « conversion_tracking ») : un client par passage, une fois par jour à partir de 6 h
// (heure de Paris). Lit la page d'accueil du site et ses scripts, le conteneur Google Tag Manager publié, le compte
// Google Ads (lecture seule) et les demandes reçues par l'Agent Leads. Archivé dans metric_snapshots (provider
// « conversion-tracking », aucune migration) ; chaque constat important ouvre un incident dédoublonné, résolu dès qu'un
// contrôle réellement passé le fait disparaître. Ne modifie jamais ni le site, ni Google Ads, ni aucun réglage. Sans IA.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { clientContextDenied, getAgentByType, openIncident, recordRecommendation, resolveIncident } from "@/lib/agents/outputs";
import { siteUrl } from "@/lib/monitoring/evaluate";
import { parisHour } from "@/lib/performance/weekly-model";
import { fetchSitePage } from "@/lib/integrations/site-health";
import { clientAnalyticsProperty } from "@/lib/integrations/google-analytics/sync";
import { adsAccount, adsHeaders } from "@/lib/ads/offline-conversions-service";
import { providerJson } from "@/lib/providers/api";
import {
  CHECK_OF, TRACKING_CODES, evaluateTracking, mergeTags, opensIncident, readTags, scriptSources, trackingDue, trackingFingerprint,
  type SiteTags, type TrackingInput,
} from "./model";

export const TRACKING_PROVIDER = "conversion-tracking";
const ACTOR: Actor = { kind: "system", worker: "conversion-tracking-daily" };
const FAILURE_ACTION = "conversion_tracking.check_failed";
const DAY = 86_400_000;

export type ConversionTrackingSummary = { outside_window?: 1; checked: number; failed: number; pending: number; alerts: number; resolved: number };

/** options.clientId : lancement manuel pour ce client, à toute heure et sans attendre l'échéance. */
export async function runConversionTrackingTick(now = new Date(), options: { clientId?: string } = {}): Promise<ConversionTrackingSummary> {
  const summary: ConversionTrackingSummary = { checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0 };
  if (!options.clientId && parisHour(now) < 6) return { ...summary, outside_window: 1 };
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  const [clients, ads, leadSettings] = await Promise.all([
    db.from("clients").select("id,name,website").limit(500),
    db.from("client_connections").select("client_id").eq("provider", "google_ads").eq("status", "connected").limit(500),
    db.from("lead_settings").select("client_id").limit(500),
  ]);
  if (clients.error) throw new Error("clients read");
  // Clients concernés : un site, et de la publicité Google Ads ou des demandes de devis suivies.
  const concerned = new Set<string>([...((ads.data ?? []) as { client_id: string }[]).map((r) => r.client_id), ...((leadSettings.data ?? []) as { client_id: string }[]).map((r) => r.client_id)]);
  const sites = ((clients.data ?? []) as { id: string; name: string; website: string | null }[])
    .filter((c) => (options.clientId ? c.id === options.clientId : concerned.has(c.id)))
    .flatMap((c) => { const url = siteUrl(c.website); return url ? [{ id: c.id, name: c.name, url }] : []; });
  if (!sites.length) return summary;
  const since = new Date(now.getTime() - 3 * DAY).toISOString();
  const [last, failures] = await Promise.all([
    db.from("metric_snapshots").select("client_id,fetched_at").eq("provider", TRACKING_PROVIDER).gte("fetched_at", since).order("fetched_at", { ascending: false }).limit(500),
    db.from("audit_logs").select("resource_id,created_at").eq("action", FAILURE_ACTION).eq("resource_type", "client").gte("created_at", since).order("created_at", { ascending: false }).limit(500),
  ]);
  const lastCheck = new Map<string, string>(), lastFailure = new Map<string, string>();
  for (const row of (last.data ?? []) as { client_id: string; fetched_at: string }[]) if (!lastCheck.has(row.client_id)) lastCheck.set(row.client_id, row.fetched_at);
  for (const row of (failures.data ?? []) as { resource_id: string | null; created_at: string }[]) if (row.resource_id && !lastFailure.has(row.resource_id)) lastFailure.set(row.resource_id, row.created_at);
  const due = sites.filter((s) => Boolean(options.clientId) || trackingDue({ lastCheckAt: lastCheck.get(s.id) ?? null, lastFailureAt: lastFailure.get(s.id) ?? null }, now))
    .sort((a, b) => (lastCheck.get(a.id) ?? "").localeCompare(lastCheck.get(b.id) ?? ""));
  if (!due.length) return summary;
  const [site] = due;
  summary.pending = due.length - 1;

  let input: TrackingInput;
  try { input = await gather(db, site, now); }
  catch { summary.failed++; await writeAudit(ACTOR, { action: FAILURE_ACTION, resource_type: "client", resource_id: site.id, metadata: { kind: "gather" } }).catch(() => undefined); return summary; }
  const result = evaluateTracking(input);
  const today = now.toISOString().slice(0, 10);
  const saved = await db.from("metric_snapshots").upsert({ client_id: site.id, provider: TRACKING_PROVIDER, metric_key: "daily", period_start: today, period_end: today,
    data: { url: site.url, score: result.score, checks: result.checks, findings: result.findings, tags: input.site.tags, ads: input.ads, leads: input.leads }, fetched_at: now.toISOString() },
  { onConflict: "client_id,provider,metric_key,period_start,period_end" });
  if (saved.error) throw new Error("conversion tracking write");
  summary.checked++;

  // Constats portés par le registre Google Ads (incidents « ads ») ; recommandation seulement si l'agent est rattaché au client.
  const agent = await getAgentByType("google-ads").catch(() => null);
  const canRecommend = agent?.enabled ? (await clientContextDenied(agent, site.id).catch(() => "denied")) === null : false;
  const open = new Set<string>();
  for (const finding of result.findings.filter(opensIncident)) {
    const fingerprint = trackingFingerprint(site.id, finding.code);
    open.add(fingerprint);
    const incident = await openIncident(ACTOR, { clientId: site.id, agentId: agent?.id ?? null, source: "ads", severity: finding.severity, title: `${site.name} : ${finding.title}`, fingerprint,
      details: { code: finding.code, detail: finding.detail, fix: finding.fix, checked_at: now.toISOString(), source: "Agent Mesure des conversions" } });
    if (!incident.created) continue;
    summary.alerts++;
    if (!canRecommend || !agent) continue;
    const recommendation = await recordRecommendation(ACTOR, { agentId: agent.id, clientId: site.id, title: `Mesure des conversions : ${finding.title}`, severity: finding.severity,
      reason: `${finding.detail} Correction proposée : ${finding.fix}`, payload: { incident_id: incident.id, code: finding.code, score: result.score } });
    await db.from("incidents").update({ recommendation_id: recommendation.id }).eq("id", incident.id);
  }
  const verified = new Set(result.checks.filter((c) => c.state !== "unverified").map((c) => c.key));
  for (const code of TRACKING_CODES) {
    const fingerprint = trackingFingerprint(site.id, code);
    if (!open.has(fingerprint) && verified.has(CHECK_OF[code])) summary.resolved += await resolveIncident(ACTOR, fingerprint);
  }
  return summary;
}

async function readSite(url: string): Promise<{ reachable: boolean; tags: SiteTags | null }> {
  const home = await fetchSitePage(url, 1_500_000);
  if (home.status !== 200 || !home.body) return { reachable: false, tags: null };
  const found: SiteTags[] = [readTags(home.body)];
  const scripts = scriptSources(home.body, home.finalUrl ?? url);
  for (let i = 0; i < scripts.length; i += 5) {
    const pages = await Promise.all(scripts.slice(i, i + 5).map((src) => fetchSitePage(src, 2_000_000)));
    for (const page of pages) if (page.status === 200 && page.body) found.push(readTags(page.body));
  }
  // Conteneur Google Tag Manager publié (public) : les balises Ads et GA4 déclarées dedans comptent comme présentes.
  for (const id of mergeTags(found).gtm.slice(0, 2)) {
    const container = await fetchSitePage(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(id)}`, 3_000_000);
    if (container.status === 200 && container.body) found.push({ ...readTags(container.body), clickIdCapture: false });
  }
  return { reachable: true, tags: mergeTags(found) };
}

type SearchRow = { customer?: { conversionTrackingSetting?: { conversionTrackingId?: string | number; crossAccountConversionTrackingId?: string | number } }; metrics?: { clicks?: string | number; conversions?: string | number } };

async function readAds(clientId: string): Promise<TrackingInput["ads"]> {
  const account = await adsAccount(clientId).catch(() => null);
  if (!account) {
    const { data } = await (getSupabaseServerClient() as unknown as SupabaseClient).from("client_connections").select("status").eq("client_id", clientId).eq("provider", "google_ads").maybeSingle();
    return (data as { status?: string } | null)?.status === "connected" ? { readable: false, trackingId: null, crossAccountId: null, enabledActions: null, clicks30: null, conversions30: null } : null;
  }
  try {
    const headers = await adsHeaders(account.manager, process.env);
    const search = async <T,>(query: string) => (await providerJson<{ results?: T[] }>("google-ads", `https://googleads.googleapis.com/v25/customers/${account.account}/googleAds:search`, { method: "POST", headers, body: JSON.stringify({ query }) })).results ?? [];
    const [setting, actions, metrics] = await Promise.all([
      search<SearchRow>("SELECT customer.conversion_tracking_setting.conversion_tracking_id, customer.conversion_tracking_setting.cross_account_conversion_tracking_id FROM customer LIMIT 1"),
      search<unknown>("SELECT conversion_action.id FROM conversion_action WHERE conversion_action.status = 'ENABLED' LIMIT 50"),
      search<SearchRow>("SELECT metrics.clicks, metrics.conversions FROM customer WHERE segments.date DURING LAST_30_DAYS"),
    ]);
    const s = setting[0]?.customer?.conversionTrackingSetting;
    const sum = (key: "clicks" | "conversions") => metrics.reduce((total, row) => total + Number(row.metrics?.[key] ?? 0), 0);
    return {
      readable: true, trackingId: s?.conversionTrackingId ? String(s.conversionTrackingId) : null, crossAccountId: s?.crossAccountConversionTrackingId ? String(s.crossAccountConversionTrackingId) : null,
      enabledActions: actions.length, clicks30: sum("clicks"), conversions30: Math.round(sum("conversions") * 100) / 100,
    };
  } catch { return { readable: false, trackingId: null, crossAccountId: null, enabledActions: null, clicks30: null, conversions30: null }; }
}

async function readLeads(db: SupabaseClient, clientId: string, now: Date): Promise<TrackingInput["leads"]> {
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  const [settings, leads] = await Promise.all([
    db.from("lead_settings").select("*").eq("client_id", clientId).maybeSingle(),
    db.from("leads").select("state,gclid,gbraid,wbraid").eq("client_id", clientId).gte("received_at", since).neq("state", "spam").limit(2000),
  ]);
  if (settings.error || leads.error) {
    // Colonnes d'attribution absentes (migration 20261241000000) : seul le nombre de demandes est lu.
    const plain = await db.from("leads").select("state").eq("client_id", clientId).gte("received_at", since).neq("state", "spam").limit(2000);
    if (plain.error) return { readable: false, settings: false, received30: 0, withClickId30: 0, qualified30: 0, importEnabled: false };
    const rows = (plain.data ?? []) as { state: string }[];
    return { readable: true, settings: Boolean(settings.data), received30: rows.length, withClickId30: 0, qualified30: rows.filter((r) => r.state !== "new").length, importEnabled: false };
  }
  const rows = (leads.data ?? []) as { state: string; gclid: string | null; gbraid: string | null; wbraid: string | null }[];
  const s = settings.data as { ads_conversions_enabled?: boolean; ads_lead_action?: string | null } | null;
  return {
    readable: true, settings: Boolean(s), received30: rows.length,
    withClickId30: rows.filter((r) => r.gclid || r.gbraid || r.wbraid).length,
    qualified30: rows.filter((r) => r.state !== "new").length,
    importEnabled: Boolean(s?.ads_conversions_enabled && s.ads_lead_action),
  };
}

async function gather(db: SupabaseClient, site: { id: string; url: string }, now: Date): Promise<TrackingInput> {
  const [siteRead, ads, leads, property] = await Promise.all([
    readSite(site.url), readAds(site.id), readLeads(db, site.id, now),
    clientAnalyticsProperty(db as never, site.id).catch(() => null),
  ]);
  return { site: { url: site.url, ...siteRead }, ads, leads, ga4: { propertyLinked: Boolean(property) } };
}
