import "server-only";
// Agent Architecte IA (étape « ai_architect ») : une revue par semaine (lundi dès 6 h, Paris) pour un client dont l'IA
// est active (plafond mensuel non nul), un client par passage. Lecture seule de la base (journal ai_usage, exécutions
// Publications, échecs journalisés, propositions en attente, point de situation des agents), puis au plus UN appel IA
// court (réflexion basse, budget du client) pour rédiger les propositions. Archivé dans metric_snapshots
// (provider « ai-architect ») ; chaque constat devient une recommandation « À valider ». Rien n'est appliqué.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { clientContextDenied, getAgentByType, recordRecommendation } from "@/lib/agents/outputs";
import { agentsAiConfigured } from "@/lib/ai/models";
import { clientAiBudget, structuredResponse, withAiScope } from "@/lib/ai/metered";
import { harnessCharters, withCharter } from "@/lib/harness/charter";
import { loadAgentBriefings } from "@/lib/harness/briefing-service";
import {
  ARCHITECT_FAILURE_ACTION, ARCHITECT_INSTRUCTIONS, ARCHITECT_METRIC, ARCHITECT_PROVIDER, ARCHITECT_WINDOW_DAYS,
  applyArchitectProposals, architectDue, architectPayload, architectSchema, buildArchitectReport, recommendationOf,
  type AgentState, type ArchitectInput, type ArchitectReport,
} from "./model";

const ACTOR: Actor = { kind: "system", worker: "ai-architect-weekly" };
const DAY = 86_400_000;

export type ArchitectSummary = { disabled?: "agent"; reports: number; findings: number; recommendations: number; ai: number; failed: number; pending: number };
export type ArchitectDeps = {
  db: SupabaseClient;
  budget: (clientId: string, now: Date) => Promise<{ spent: number; cap: number } | null>;
  agents: (clientId: string, now: Date) => Promise<AgentState[] | null>;
  write: (clientId: string, report: ArchitectReport) => Promise<{ report: ArchitectReport; ai: boolean }>;
};

export function productionArchitectDeps(): ArchitectDeps {
  return {
    db: getSupabaseServerClient() as unknown as SupabaseClient,
    budget: async (clientId, now) => { const b = await clientAiBudget(clientId, now); return b ? { spent: b.spent, cap: b.cap } : null; },
    agents: async (clientId, now) => (await loadAgentBriefings({ clientId, now })).map((b) => ({ agent: b.agent, name: b.name, state: b.state, stale: b.stale })),
    write: writeProposals,
  };
}

// options.clientId : lancement manuel pour ce client, sans attendre le lundi (IA coupée pour le client respectée).
export async function runArchitectTick(now = new Date(), deps: ArchitectDeps = productionArchitectDeps(), options: { clientId?: string } = {}): Promise<ArchitectSummary> {
  const summary: ArchitectSummary = { reports: 0, findings: 0, recommendations: 0, ai: 0, failed: 0, pending: 0 };
  // Porté par l'Agent Rapport du registre (rattaché à tous les clients) : Rapport en pause = Architecte en pause.
  const carrier = await getAgentByType("report");
  if (!carrier || !carrier.enabled || carrier.status !== "Actif") return { ...summary, disabled: "agent" };
  const since = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  const [clients, caps, history, failures] = await Promise.all([
    deps.db.from("clients").select("id,name,company_name").limit(500),
    deps.db.from("client_ai_budgets").select("client_id,monthly_cap_eur").limit(1000),
    deps.db.from("metric_snapshots").select("client_id,fetched_at").eq("provider", ARCHITECT_PROVIDER).gte("fetched_at", since(30)).order("fetched_at", { ascending: false }).limit(500),
    deps.db.from("audit_logs").select("resource_id,created_at").eq("action", ARCHITECT_FAILURE_ACTION).gte("created_at", since(2)).limit(200),
  ]);
  if (clients.error || history.error) throw new Error("architect read");
  // IA coupée pour le client (plafond 0 €) = rien à revoir ; table absente = plafond par défaut pour tous.
  const off = new Set(caps.error ? [] : ((caps.data ?? []) as { client_id: string; monthly_cap_eur: number | string }[]).filter((r) => Number(r.monthly_cap_eur) === 0).map((r) => r.client_id));
  const lastAt = new Map<string, string>(), lastFailure = new Map<string, string>();
  for (const row of (history.data ?? []) as { client_id: string; fetched_at: string }[]) if (!lastAt.has(row.client_id)) lastAt.set(row.client_id, row.fetched_at);
  for (const row of (failures.data ?? []) as { resource_id: string | null; created_at: string }[]) if (row.resource_id && (lastFailure.get(row.resource_id) ?? "") < row.created_at) lastFailure.set(row.resource_id, row.created_at);
  const due = ((clients.data ?? []) as { id: string }[])
    .filter((c) => !off.has(c.id) && (!options.clientId || c.id === options.clientId))
    .filter((c) => Boolean(options.clientId) || architectDue({ lastAt: lastAt.get(c.id) ?? null, lastFailureAt: lastFailure.get(c.id) ?? null }, now))
    .sort((a, b) => (lastAt.get(a.id) ?? "").localeCompare(lastAt.get(b.id) ?? ""));
  if (!due.length) return summary;
  const [target] = due;
  summary.pending = due.length - 1;
  try {
    const input = await gather(deps, target.id, now);
    const base = buildArchitectReport(input);
    const { report, ai } = base.findings.length ? await deps.write(target.id, base) : { report: base, ai: false };
    if (ai) summary.ai++;
    const saved = await deps.db.from("metric_snapshots").upsert({ client_id: target.id, provider: ARCHITECT_PROVIDER, metric_key: ARCHITECT_METRIC, period_start: report.periodStart, period_end: report.periodEnd, data: report, fetched_at: now.toISOString() }, { onConflict: "client_id,provider,metric_key,period_start,period_end" });
    if (saved.error) throw new Error("architect write");
    summary.reports++;
    summary.findings = report.findings.length;
    if ((await clientContextDenied(carrier, target.id).catch(() => "illisible")) === null) {
      for (const finding of report.findings) {
        const rec = recommendationOf(finding, report.periodEnd);
        const created = await recordRecommendation(ACTOR, { agentId: carrier.id, clientId: target.id, ...rec });
        if (created.created) summary.recommendations++;
      }
    }
    await writeAudit(ACTOR, { action: "ai_architect.report_ready", resource_type: "client", resource_id: target.id, metadata: { findings: report.findings.length, ai, eur: report.totals.eur } }).catch(() => undefined);
  } catch {
    summary.failed++;
    await writeAudit(ACTOR, { action: ARCHITECT_FAILURE_ACTION, resource_type: "client", resource_id: target.id, metadata: {} }).catch(() => undefined);
  }
  return summary;
}

async function gather(deps: ArchitectDeps, clientId: string, now: Date): Promise<ArchitectInput> {
  const since = new Date(now.getTime() - ARCHITECT_WINDOW_DAYS * DAY).toISOString();
  const [usage, runs, failures, pending, budget, agents] = await Promise.all([
    deps.db.from("ai_usage").select("agent,input_tokens,output_tokens,estimated_cost_eur,model,created_at").eq("client_id", clientId).gte("created_at", since).limit(5000),
    deps.db.from("agent_runs").select("status,estimated_cost_eur,started_at").eq("client_id", clientId).gte("started_at", since).limit(2000),
    deps.db.from("audit_logs").select("action,resource_id,metadata,created_at").ilike("action", "%failed%").gte("created_at", since).limit(3000),
    deps.db.from("recommendations").select("title,created_at,payload").eq("client_id", clientId).eq("status", "pending").limit(500),
    deps.budget(clientId, now).catch(() => null),
    deps.agents(clientId, now).catch(() => null),
  ]);
  // ai_usage absent (migration non appliquée) : aucune dépense mesurée, jamais une dépense nulle inventée ailleurs.
  if (runs.error || failures.error || pending.error) throw new Error("architect gather");
  const names = Object.fromEntries(harnessCharters.map((c) => [c.id, c.name]));
  return {
    clientId, now, names, budget, agents,
    usage: usage.error ? [] : (usage.data ?? []) as ArchitectInput["usage"][number][],
    runs: (runs.data ?? []) as ArchitectInput["runs"][number][],
    failures: (failures.data ?? []) as ArchitectInput["failures"][number][],
    pending: (pending.data ?? []) as ArchitectInput["pending"][number][],
  };
}

/** Un appel IA court (famille stratégie, réflexion basse) qui rédige les propositions ; repli sur les règles sinon. */
export async function writeProposals(clientId: string, report: ArchitectReport): Promise<{ report: ArchitectReport; ai: boolean }> {
  if (!agentsAiConfigured()) return { report: { ...report, summaryNote: "IA non configurée : propositions issues des règles." }, ai: false };
  const payload = architectPayload(report, harnessCharters);
  const source = JSON.stringify(payload);
  try {
    const result = await withAiScope({ agent: "architect", clientId }, () => structuredResponse(withCharter("architect", ARCHITECT_INSTRUCTIONS), source, architectSchema, { agent: "architect", clientId, maxOutputTokens: 1500 }));
    const applied = applyArchitectProposals(report, result.value, source);
    return { report: { ...applied.report, summaryNote: applied.rejected ? `${applied.rejected} proposition(s) de l’IA écartée(s) (chiffre absent des données ou constat inconnu).` : null }, ai: true };
  } catch (error) {
    const budget = (error as { message?: string } | null)?.message === "ai_budget_exceeded";
    return { report: { ...report, summaryNote: budget ? "Plafond IA du client atteint : propositions issues des règles." : "IA indisponible : propositions issues des règles." }, ai: false };
  }
}
