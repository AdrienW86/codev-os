import "server-only";
// Agent Mise en route (étape « client_onboarding ») : une fois par jour dès 8 h (Paris), pour chaque client ayant au moins
// un service actif, vérifie que tout ce dont ses services ont besoin est en place (fiche client, fiche Google, sources,
// comptes sociaux, formulaire de devis, logo, lien Qonto). Lecture seule, sans IA, sans appel externe : uniquement la base.
// Relevé dans metric_snapshots (provider « client-onboarding ») ; une étape manquante ouvre un incident dédoublonné
// (toutes pendant les 90 premiers jours du client, seulement les bloquantes ensuite), résolu dès qu'elle est faite.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import type { Actor } from "@/lib/core/actor";
import { getAgentByType, openIncident, resolveIncident } from "@/lib/agents/outputs";
import { clientGbpLocations } from "@/lib/publications/gbp-client-locations";
import {
  ONBOARDING_KEYS, isNewClient, onboardingDue, onboardingFingerprint, onboardingProgress, onboardingSteps, opensIncident, type OnboardingFacts,
} from "./model";

export const ONBOARDING_PROVIDER = "client-onboarding";
const ACTOR: Actor = { kind: "system", worker: "client-onboarding-daily" };

export type OnboardingSummary = { checked: number; complete: number; alerts: number; resolved: number; not_due?: 1 };

type Row = Record<string, unknown>;
const rows = (r: { data: unknown; error: unknown }) => (r.error ? [] : (r.data ?? []) as Row[]);
const str = (v: unknown) => (typeof v === "string" ? v : null);

export async function runClientOnboardingTick(now = new Date(), options: { clientId?: string } = {}): Promise<OnboardingSummary> {
  const summary: OnboardingSummary = { checked: 0, complete: 0, alerts: 0, resolved: 0 };
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  if (!options.clientId) {
    const last = await db.from("metric_snapshots").select("fetched_at").eq("provider", ONBOARDING_PROVIDER).order("fetched_at", { ascending: false }).limit(1).maybeSingle();
    if (!onboardingDue(now, str((last.data as Row | null)?.fetched_at))) return { ...summary, not_due: 1 };
  }
  const since60 = new Date(now.getTime() - 60 * 86_400_000).toISOString();
  const [clients, services, connections, accounts, projects, leadSettings, leads, visuals, qontoLinks, qontoState, gbp] = await Promise.all([
    db.from("clients").select("id,name,email,phone,website,activity,geographic_area,created_at").limit(500),
    db.from("client_services").select("client_id,service_key,lifecycle,monthly_fee_eur").limit(5000),
    db.from("client_connections").select("client_id,provider,status").not("client_id", "is", null).in("provider", ["search-console", "google-analytics", "google_ads"]).limit(2000),
    db.from("publication_accounts").select("client_id,platform,status").in("platform", ["facebook", "instagram"]).eq("status", "active").limit(2000),
    db.from("publication_agent_projects").select("client_id,drive_folder_id").limit(2000),
    db.from("lead_settings").select("client_id,enabled").limit(1000),
    db.from("leads").select("client_id").gte("received_at", since60).neq("state", "spam").limit(5000),
    db.from("client_visual_agents").select("client_id,enabled,logo_path").limit(1000),
    db.from("finance_qonto_client_links").select("client_id").not("client_id", "is", null).limit(2000),
    db.from("finance_qonto_sync_state").select("last_success_at").eq("id", 1).maybeSingle(),
    clientGbpLocations(db).catch(() => []),
  ]);
  const openIncidents = await db.from("incidents").select("fingerprint").like("fingerprint", "onboarding:%").neq("status", "resolved").limit(2000);
  const alreadyOpen = new Set(rows(openIncidents).map((r) => String(r.fingerprint)));
  if (clients.error) throw new Error("clients read");
  const qontoSynced = !qontoState.error && Boolean(str((qontoState.data as Row | null)?.last_success_at));
  const by = (list: Row[], test: (r: Row) => boolean = () => true) => { const m = new Map<string, Row[]>(); for (const r of list) if (test(r)) { const k = String(r.client_id); m.set(k, [...(m.get(k) ?? []), r]); } return m; };
  const svc = by(rows(services)), conn = by(rows(connections)), acc = by(rows(accounts)), proj = by(rows(projects)), lead = by(rows(leads));
  const leadSet = new Map(rows(leadSettings).map((r) => [String(r.client_id), r.enabled === true]));
  const visual = new Map(rows(visuals).map((r) => [String(r.client_id), r]));
  const qonto = new Set(rows(qontoLinks).map((r) => String(r.client_id)));
  const gbpClients = new Set(gbp.map((l) => l.client_id));
  const agent = await getAgentByType("report").catch(() => null);
  const today = now.toISOString().slice(0, 10);

  for (const client of rows(clients)) {
    const id = String(client.id);
    if (options.clientId && id !== options.clientId) continue;
    const active = (svc.get(id) ?? []).filter((s) => s.lifecycle === "active");
    if (!active.length) {
      for (const key of ONBOARDING_KEYS) if (alreadyOpen.has(onboardingFingerprint(id, key))) summary.resolved += await resolveIncident(ACTOR, onboardingFingerprint(id, key));
      continue;
    }
    const connected = (provider: string) => (conn.get(id) ?? []).some((c) => c.provider === provider && (provider !== "google_ads" || c.status === "connected"));
    const v = visual.get(id);
    const facts: OnboardingFacts = {
      createdAt: str(client.created_at), services: active.map((s) => String(s.service_key ?? "")),
      website: str(client.website), phone: str(client.phone), email: str(client.email), activity: str(client.activity), area: str(client.geographic_area),
      gbp: gbpClients.has(id), searchConsole: connected("search-console"), ga4: connected("google-analytics"), ads: connected("google_ads"),
      facebook: (acc.get(id) ?? []).some((a) => a.platform === "facebook"), instagram: (acc.get(id) ?? []).some((a) => a.platform === "instagram"),
      driveFolder: (proj.get(id) ?? []).some((p) => Boolean(str(p.drive_folder_id))),
      leadsEnabled: leadSet.has(id) ? leadSet.get(id)! : null, leads60d: (lead.get(id) ?? []).length,
      visualEnabled: v?.enabled === true, logo: Boolean(str(v?.logo_path)),
      monthlyFee: active.reduce((sum, s) => sum + (Number(s.monthly_fee_eur) || 0), 0), qontoSynced, qontoLinked: qonto.has(id),
    };
    const steps = onboardingSteps(id, facts);
    const progress = onboardingProgress(steps);
    const newClient = isNewClient(facts.createdAt, now);
    const saved = await db.from("metric_snapshots").upsert({ client_id: id, provider: ONBOARDING_PROVIDER, metric_key: "daily", period_start: today, period_end: today,
      data: { ...progress, score: progress.percent, new_client: newClient, findings: steps.filter((s) => !s.done).map((s) => ({ title: s.label, severity: s.blocking ? "medium" : "low" })), steps: steps.map((s) => ({ key: s.key, label: s.label, done: s.done, blocking: s.blocking, href: s.href })) }, fetched_at: now.toISOString() },
    { onConflict: "client_id,provider,metric_key,period_start,period_end" });
    if (saved.error) throw new Error("onboarding write");
    summary.checked++;
    if (progress.done === progress.total) summary.complete++;
    const name = String(client.name ?? "Client").slice(0, 60);
    const open = new Set<string>();
    for (const step of steps.filter((s) => opensIncident(s, newClient))) {
      const fingerprint = onboardingFingerprint(id, step.key);
      open.add(fingerprint);
      const incident = await openIncident(ACTOR, { clientId: id, agentId: agent?.id ?? null, source: "system", severity: step.blocking ? "medium" : "low",
        title: `${name} : ${step.label} manquant`, fingerprint, details: { code: step.key, detail: step.why, fix: step.fix, href: step.href, source: "Agent Mise en route" } });
      if (incident.created) summary.alerts++;
    }
    // Une étape faite, ou qui n'est plus demandée (service arrêté, client sorti de la période de mise en route), est résolue.
    for (const key of ONBOARDING_KEYS) {
      const fingerprint = onboardingFingerprint(id, key);
      if (!open.has(fingerprint) && (openIncidents.error || alreadyOpen.has(fingerprint))) summary.resolved += await resolveIncident(ACTOR, fingerprint);
    }
  }
  return summary;
}
