import "server-only";
// Agent Citations locales (étape « local_citations ») : une fois par mois, un client par passage (clients avec une fiche
// Google). Une recherche Google « site:annuaire "nom" ville » par annuaire via DataForSEO SERP live (6 recherches,
// environ 0,02 $ par client et par mois, dans le plafond DataForSEO existant). Référence NAP : le dernier audit de la
// fiche Google (Agent Fiche Google), sinon la fiche client. Relevé dans metric_snapshots (provider « local-citations »,
// aucune migration) ; incidents dédoublonnés. Ne crée ni ne modifie aucune fiche d'annuaire. Sans IA.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { clientContextDenied, getAgentByType, openIncident, recordRecommendation, resolveIncident } from "@/lib/agents/outputs";
import { organicSerpTransport, type OrganicSearch } from "@/lib/integrations/competitor-watch";
import { dataForSeoMeter, type DataForSeoMeter } from "@/lib/dataforseo/ledger";
import { estimateTaskUsd, responseCostUsd } from "@/lib/dataforseo/budget";
import { clientGbpLocations } from "@/lib/publications/gbp-client-locations";
import { parisHour } from "@/lib/performance/weekly-model";
import { DIRECTORIES, citationsDue, citationsFingerprint, evaluateCitations, matchDirectory, readSerpItems, searchFor, type DirectoryResult } from "./model";

export const CITATIONS_PROVIDER = "local-citations";
const ACTOR: Actor = { kind: "system", worker: "local-citations-monthly" };
const FAILURE_ACTION = "local_citations.check_failed";
const TASK_USD = estimateTaskUsd("live", 20);

export type CitationsSummary = { disabled?: "provider"; outside_window?: 1; capped?: 1; checked: number; failed: number; pending: number; alerts: number; resolved: number };
export type CitationsDeps = { db: SupabaseClient; serp: OrganicSearch | null; meter: DataForSeoMeter | null };
export function productionCitationsDeps(): CitationsDeps {
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  return { db, serp: organicSerpTransport({ login: process.env.DATAFORSEO_LOGIN, password: process.env.DATAFORSEO_PASSWORD }), meter: dataForSeoMeter(db) };
}

export async function runLocalCitationsTick(now = new Date(), deps: CitationsDeps = productionCitationsDeps(), options: { clientId?: string } = {}): Promise<CitationsSummary> {
  const summary: CitationsSummary = { checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0 };
  if (!deps.serp) return { ...summary, disabled: "provider" };
  if (!options.clientId && parisHour(now) < 6) return { ...summary, outside_window: 1 };
  const db = deps.db;
  const since = new Date(now.getTime() - 40 * 86_400_000).toISOString();
  const [locations, last, failures] = await Promise.all([
    clientGbpLocations(db),
    db.from("metric_snapshots").select("client_id,fetched_at").eq("provider", CITATIONS_PROVIDER).gte("fetched_at", since).order("fetched_at", { ascending: false }).limit(500),
    db.from("audit_logs").select("resource_id,created_at").eq("action", FAILURE_ACTION).gte("created_at", since).order("created_at", { ascending: false }).limit(500),
  ]);
  const lastAt = new Map<string, string>(), lastFailure = new Map<string, string>();
  for (const r of (last.data ?? []) as { client_id: string; fetched_at: string }[]) if (!lastAt.has(r.client_id)) lastAt.set(r.client_id, r.fetched_at);
  for (const r of (failures.data ?? []) as { resource_id: string | null; created_at: string }[]) if (r.resource_id && !lastFailure.has(r.resource_id)) lastFailure.set(r.resource_id, r.created_at);
  const clients = [...new Set(locations.map((l) => l.client_id))].filter((id) => !options.clientId || id === options.clientId);
  const due = clients.filter((id) => Boolean(options.clientId) || citationsDue({ lastAt: lastAt.get(id) ?? null, lastFailureAt: lastFailure.get(id) ?? null }, now))
    .sort((a, b) => (lastAt.get(a) ?? "").localeCompare(lastAt.get(b) ?? ""));
  if (!due.length) return summary;
  const [clientId] = due;
  summary.pending = due.length - 1;

  // Référence NAP : dernière lecture de la fiche Google, sinon fiche client CODE-V OS.
  const [client, profile] = await Promise.all([
    db.from("clients").select("name,company_name,phone,geographic_area").eq("id", clientId).maybeSingle(),
    db.from("metric_snapshots").select("data").eq("client_id", clientId).eq("provider", "gbp-profile").order("fetched_at", { ascending: false }).limit(1),
  ]);
  const c = (client.data ?? {}) as { name?: string; company_name?: string | null; phone?: string | null; geographic_area?: string | null };
  const p = ((profile.data?.[0] as { data?: { title?: string | null; profile?: { locality?: string | null; phone?: string | null } } } | undefined)?.data) ?? {};
  const name = (p.title || c.company_name || c.name || "").trim();
  const city = (p.profile?.locality || c.geographic_area?.split(/[,(]/)[0] || "").trim() || null;
  const phone = p.profile?.phone ?? c.phone ?? null;
  if (name.length < 3) { summary.failed++; await writeAudit(ACTOR, { action: FAILURE_ACTION, resource_type: "client", resource_id: clientId, metadata: { kind: "no_name" } }).catch(() => undefined); return summary; }

  if (deps.meter && !(await deps.meter.reserve({ agent: "local-citations", step: "local_citations", clientId, estimateUsd: TASK_USD * DIRECTORIES.length }))) return { ...summary, capped: 1 };
  const results: DirectoryResult[] = [];
  const spend = { tasks: 0, usd: 0, estimated: false };
  for (const dir of DIRECTORIES) {
    const response = await deps.serp(searchFor(dir, name, city)).catch(() => null);
    if (response?.status === 200) { const cost = responseCostUsd(response.body); spend.tasks++; spend.usd += cost ?? TASK_USD; if (cost === null) spend.estimated = true; }
    results.push(matchDirectory(dir, response?.status === 200 ? readSerpItems(response.body) : null, name));
  }
  if (deps.meter && spend.tasks) await deps.meter.record({ agent: "local-citations", step: "local_citations", clientId, endpoint: "serp/google/organic/live/advanced", mode: "live", tasks: spend.tasks, costUsd: spend.usd, estimated: spend.estimated });
  if (results.every((r) => r.state === "unverified")) { summary.failed++; await writeAudit(ACTOR, { action: FAILURE_ACTION, resource_type: "client", resource_id: clientId, metadata: { kind: "serp" } }).catch(() => undefined); return summary; }

  const findings = evaluateCitations(results, phone);
  const today = now.toISOString().slice(0, 10);
  const saved = await db.from("metric_snapshots").upsert({ client_id: clientId, provider: CITATIONS_PROVIDER, metric_key: "monthly", period_start: today, period_end: today,
    data: { name, city, reference_phone: phone, directories: results, findings, score: Math.round((100 * results.filter((r) => r.state === "present").length) / results.length) }, fetched_at: now.toISOString() },
  { onConflict: "client_id,provider,metric_key,period_start,period_end" });
  if (saved.error) throw new Error("local citations write");
  summary.checked++;

  const agent = await getAgentByType("seo").catch(() => null);
  const canRecommend = agent?.enabled ? (await clientContextDenied(agent, clientId).catch(() => "denied")) === null : false;
  const open = new Set<string>();
  for (const finding of findings.filter((f) => f.severity !== "low")) {
    const fingerprint = citationsFingerprint(clientId, finding.code);
    open.add(fingerprint);
    const incident = await openIncident(ACTOR, { clientId, agentId: agent?.id ?? null, source: "seo", severity: finding.severity, title: `Annuaires : ${finding.title}`, fingerprint,
      details: { code: finding.code, detail: finding.detail, fix: finding.fix, source: "Agent Citations locales" } });
    if (!incident.created) continue;
    summary.alerts++;
    if (!canRecommend || !agent) continue;
    const recommendation = await recordRecommendation(ACTOR, { agentId: agent.id, clientId, title: `Annuaires : ${finding.title}`, severity: finding.severity, reason: `${finding.detail} Correction proposée : ${finding.fix}`, payload: { incident_id: incident.id, code: finding.code } });
    await db.from("incidents").update({ recommendation_id: recommendation.id }).eq("id", incident.id);
  }
  // Un incident ne se ferme que si tous les annuaires concernés ont été réellement lus.
  const complete = results.every((r) => r.state !== "unverified");
  if (complete) for (const code of ["major_missing", "phone_mismatch"] as const) { const fp = citationsFingerprint(clientId, code); if (!open.has(fp)) summary.resolved += await resolveIncident(ACTOR, fp); }
  return summary;
}
