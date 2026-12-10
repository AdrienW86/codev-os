import "server-only";
// Agent Audit application (étape « app_audit ») : un audit de CODE-V OS par semaine (lundi dès 7 h, Paris). Lecture
// seule : diagnostic de production, dernier passage du planificateur, échecs journalisés sur 14 jours, jobs et
// automatisations en échec, incidents ouverts, décisions en attente. Aucun appel IA (coût nul). Le rapport est archivé
// dans metric_snapshots (provider « app-audit », sans client) et affiché sur la page « Audit du jour ». Rien n'est
// corrigé, activé ou envoyé : chaque constat porte une amélioration proposée, l'administrateur décide.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { collectDiagnostic, type Diagnostic } from "@/lib/system/diagnostic";
import { STEP_LABELS } from "@/lib/system/diagnostic-model";
import { getSchedulerHeartbeat, schedulerSteps, type SchedulerHeartbeat } from "@/lib/scheduler/heartbeat";
import { STEP_MINIMUM_MS } from "@/lib/scheduler/step-budgets";
import {
  APP_AUDIT_FAILURE_ACTION, APP_AUDIT_METRIC, APP_AUDIT_PROVIDER, APP_AUDIT_READY_ACTION, APP_AUDIT_WINDOW_DAYS,
  appAuditDue, buildAppAuditReport, readAppAuditReport,
  type AppAuditInput, type AppAuditReport, type MechanismRow, type StepRow,
} from "./model";

const ACTOR: Actor = { kind: "system", worker: "app-audit-weekly" };
const DAY = 86_400_000;
const LIMIT = 2000;

export type AppAuditSummary = { reports: number; findings: number; high: number; failed: number; skipped?: "not_due" };
export type AppAuditDeps = {
  db: SupabaseClient;
  diagnostic: (now: Date) => Promise<Diagnostic>;
  heartbeat: () => Promise<SchedulerHeartbeat | null>;
};

export function productionAppAuditDeps(): AppAuditDeps {
  return {
    db: getSupabaseServerClient() as unknown as SupabaseClient,
    diagnostic: (now) => collectDiagnostic({ now }),
    heartbeat: () => getSchedulerHeartbeat(),
  };
}

const GROUP_NAMES: Record<string, string> = { scheduler: "planificateur", safety: "interrupteurs", agents: "agents", ai: "IA", media: "photos et WhatsApp", connections: "connexions", delays: "retards" };

/** États classés du diagnostic, sauf les étapes du planificateur (relues sur le battement avec leur durée). */
export function mechanismsOf(diagnostic: Diagnostic): { mechanisms: MechanismRow[]; unavailable: string[] } {
  const mechanisms: MechanismRow[] = [], unavailable: string[] = [];
  for (const [group, section] of Object.entries(diagnostic.status)) {
    if (!section.ok) { unavailable.push(GROUP_NAMES[group] ?? group); continue; }
    for (const item of section.data.items) if (!item.id.startsWith("step:")) mechanisms.push({ id: item.id, group, label: item.label, status: item.status, evidence: item.evidence });
  }
  return { mechanisms, unavailable };
}

/** options.force : lancement manuel, sans attendre le lundi (le rapport de la semaine est remplacé). */
export async function runAppAuditTick(now = new Date(), deps: AppAuditDeps = productionAppAuditDeps(), options: { force?: boolean } = {}): Promise<AppAuditSummary> {
  const summary: AppAuditSummary = { reports: 0, findings: 0, high: 0, failed: 0 };
  const since = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  const [history, failures] = await Promise.all([
    deps.db.from("metric_snapshots").select("fetched_at,data").eq("provider", APP_AUDIT_PROVIDER).is("client_id", null).gte("fetched_at", since(60)).order("fetched_at", { ascending: false }).limit(2),
    deps.db.from("audit_logs").select("created_at").eq("action", APP_AUDIT_FAILURE_ACTION).gte("created_at", since(2)).order("created_at", { ascending: false }).limit(1),
  ]);
  if (history.error) throw new Error("app audit read");
  const rows = (history.data ?? []) as { fetched_at: string; data: unknown }[];
  const lastFailureAt = failures.error ? null : ((failures.data ?? []) as { created_at: string }[])[0]?.created_at ?? null;
  if (!options.force && !appAuditDue({ lastAt: rows[0]?.fetched_at ?? null, lastFailureAt }, now)) return { ...summary, skipped: "not_due" };
  try {
    // Le rapport précédent sert au suivi d'une semaine à l'autre ; un relancement manuel garde le même point de comparaison.
    const report = buildAppAuditReport(await gather(deps, now, previousOf(rows, now)));
    const saved = await deps.db.from("metric_snapshots").upsert({ client_id: null, provider: APP_AUDIT_PROVIDER, metric_key: APP_AUDIT_METRIC, period_start: report.periodStart, period_end: report.periodEnd, data: report, fetched_at: now.toISOString() }, { onConflict: "client_id,provider,metric_key,period_start,period_end" });
    if (saved.error) throw new Error("app audit write");
    summary.reports = 1;
    summary.findings = report.findings.length;
    summary.high = report.findings.filter((f) => f.severity === "high").length;
    await writeAudit(ACTOR, { action: APP_AUDIT_READY_ACTION, resource_type: "system", resource_id: null, metadata: { findings: summary.findings, high: summary.high } }).catch(() => undefined);
  } catch {
    summary.failed = 1;
    await writeAudit(ACTOR, { action: APP_AUDIT_FAILURE_ACTION, resource_type: "system", resource_id: null, metadata: {} }).catch(() => undefined);
  }
  return summary;
}

/** Rapport de comparaison : le dernier d'une semaine antérieure (un relancement le même jour ne se compare pas à lui-même). */
function previousOf(rows: readonly { fetched_at: string; data: unknown }[], now: Date): AppAuditInput["previous"] {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(now);
  for (const row of rows) {
    const report = readAppAuditReport(row.data);
    if (report && report.periodEnd !== today) return { findings: report.findings.map((f) => ({ id: f.id, weeks: Number(f.weeks) || 1, title: f.title })) };
  }
  return null;
}

async function gather(deps: AppAuditDeps, now: Date, previous: AppAuditInput["previous"]): Promise<AppAuditInput> {
  const since = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  const [diagnostic, beat, failures, jobs, automations, incidents, recommendations, actions] = await Promise.all([
    deps.diagnostic(now),
    deps.heartbeat().catch(() => null),
    deps.db.from("audit_logs").select("action,created_at").like("action", "%.failed").gte("created_at", since(2 * APP_AUDIT_WINDOW_DAYS)).limit(5000),
    deps.db.from("jobs").select("run_type,created_at").eq("status", "failed").gte("created_at", since(APP_AUDIT_WINDOW_DAYS)).limit(LIMIT),
    deps.db.from("automations").select("run_type,status,consecutive_failures").neq("status", "archived").limit(LIMIT),
    deps.db.from("incidents").select("source,severity,detected_at").neq("status", "resolved").limit(LIMIT),
    deps.db.from("recommendations").select("created_at").eq("status", "pending").limit(LIMIT),
    deps.db.from("actions").select("created_at").eq("status", "pending_approval").limit(LIMIT),
  ]);
  if (failures.error || jobs.error || automations.error || incidents.error) throw new Error("app audit gather");
  const { mechanisms, unavailable } = mechanismsOf(diagnostic);
  const steps: StepRow[] = beat ? Object.entries(beat.steps).map(([name, s]) => ({ name, status: s.status, ms: s.ms })) : [];
  return {
    now, mechanisms, unavailable, previous,
    heartbeat: beat ? { finishedAt: beat.finishedAt, steps } : null,
    expectedSteps: schedulerSteps, stepLabels: STEP_LABELS, stepBudgets: STEP_MINIMUM_MS,
    failures: (failures.data ?? []) as AppAuditInput["failures"][number][],
    failedJobs: (jobs.data ?? []) as AppAuditInput["failedJobs"][number][],
    automations: (automations.data ?? []) as AppAuditInput["automations"][number][],
    openIncidents: (incidents.data ?? []) as AppAuditInput["openIncidents"][number][],
    pendingDecisions: [
      ...(recommendations.error ? [] : (recommendations.data ?? []) as { created_at: string }[]).map((r) => ({ kind: "recommendation" as const, created_at: r.created_at })),
      ...(actions.error ? [] : (actions.data ?? []) as { created_at: string }[]).map((r) => ({ kind: "action" as const, created_at: r.created_at })),
    ],
  };
}

/** Dernier rapport archivé (page « Audit du jour », « À valider », lancement manuel) ; null si aucun ou illisible. */
export async function loadLatestAppAudit(db: SupabaseClient = getSupabaseServerClient() as unknown as SupabaseClient): Promise<{ report: AppAuditReport; fetchedAt: string } | null> {
  const { data, error } = await db.from("metric_snapshots").select("fetched_at,data").eq("provider", APP_AUDIT_PROVIDER).is("client_id", null).order("fetched_at", { ascending: false }).limit(1);
  if (error) throw new Error("app audit read");
  const row = (data ?? [])[0] as { fetched_at: string; data: unknown } | undefined;
  const report = row ? readAppAuditReport(row.data) : null;
  return report && row ? { report, fetchedAt: row.fetched_at } : null;
}
