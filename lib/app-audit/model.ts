// Agent Audit application (équipe Pilotage) : règles pures. Une fois par semaine, il vérifie que CODE-V OS fonctionne
// (diagnostic de production, passages du planificateur, échecs journalisés, jobs, incidents, décisions en attente) et
// propose une amélioration concrète pour chaque constat. Il ne corrige, n'active et n'envoie jamais rien : le rapport
// est affiché sur la page « Audit du jour » et compté dans « À valider ». Aucun appel IA, aucun chiffre inventé :
// chaque mesure vient d'une ligne lue en base, chaque libellé d'un état classé par le diagnostic.

import type { BriefingSignals } from "@/lib/harness/briefing";

export const APP_AUDIT_PROVIDER = "app-audit";
export const APP_AUDIT_METRIC = "weekly";
export const APP_AUDIT_FAILURE_ACTION = "app_audit.failed";
export const APP_AUDIT_READY_ACTION = "app_audit.report_ready";
export const APP_AUDIT_WINDOW_DAYS = 7;
/** Heure (Paris) à partir de laquelle le passage du lundi peut tourner (après l'Architecte IA, avant l'audit de 12 h). */
export const APP_AUDIT_HOUR = 7;
/** Un rapport plus ancien n'est plus présenté comme l'état actuel de l'application. */
export const APP_AUDIT_FRESH_DAYS = 8;
const DAY = 86_400_000;
const MAX_FINDINGS = 25;

export type AuditSeverity = "high" | "medium" | "low";
export type AuditProposalKind = "fix" | "setting" | "manual" | "schedule" | "cleanup";
export const auditProposalLabels: Record<AuditProposalKind, string> = {
  fix: "correctif de code", setting: "réglage dans l’application", manual: "étape manuelle hors de l’application", schedule: "cadence ou durée", cleanup: "tri ou nettoyage",
};
export const auditSeverityLabels: Record<AuditSeverity, string> = { high: "Bloquant", medium: "À corriger", low: "Amélioration" };

export type AuditCode =
  | "mechanism-error" | "mechanism-unknown" | "section-unavailable"
  | "step-failed" | "step-skipped" | "step-slow" | "step-missing"
  | "repeated-failure" | "job-failures" | "automation-error"
  | "old-incidents" | "stale-decisions";

export type AppAuditFinding = {
  /** Clé stable (code + cible) : sert à suivre un constat d'une semaine à l'autre. */
  id: string;
  code: AuditCode;
  severity: AuditSeverity;
  title: string;
  detail: string;
  proposal: { kind: AuditProposalKind; change: string };
  /** Écran où constater ou corriger. */
  href: string;
  /** Semaines consécutives où le constat est présent (1 = nouveau). */
  weeks: number;
};

export type AppAuditReport = {
  version: 1;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  /** Compte des mécanismes classés par le diagnostic (preuve que l'audit a bien tout relu). */
  health: { operational: number; configured: number; disabled: number; error: number; unknown: number };
  checked: { mechanisms: number; steps: number; failures: number; jobs: number; incidents: number; decisions: number };
  findings: AppAuditFinding[];
  /** Constats de la semaine précédente disparus cette semaine. */
  resolved: string[];
};

// --- Entrées (lignes lues en base, déjà réduites à des états, des compteurs et des dates) ---
export type MechanismRow = { id: string; group: string; label: string; status: "configured" | "operational" | "disabled" | "error" | "unknown"; evidence: string };
export type StepRow = { name: string; status: "ok" | "failed" | "skipped" | "disabled"; ms: number };
export type FailureRow = { action: string; created_at: string };
export type JobRow = { run_type: string; created_at: string };
export type AutomationRow = { run_type: string; status: string; consecutive_failures: number | null };
export type IncidentRow = { source: string; severity: string; detected_at: string };
export type DecisionRow = { kind: "recommendation" | "action"; created_at: string };

export type AppAuditInput = {
  now: Date;
  mechanisms: readonly MechanismRow[];
  /** Groupes du diagnostic illisibles (lecture en échec). */
  unavailable: readonly string[];
  /** Dernier passage complet du planificateur (null : aucun passage lisible). */
  heartbeat: { finishedAt: string | null; steps: readonly StepRow[] } | null;
  expectedSteps: readonly string[];
  stepLabels: Readonly<Record<string, string>>;
  /** Réserve de temps de chaque étape (ms) : au-delà, l'étape risque d'être sautée faute de temps. */
  stepBudgets: Readonly<Record<string, number>>;
  /** Échecs journalisés (actions « *.failed ») sur 14 jours, pour comparer avec la semaine précédente. */
  failures: readonly FailureRow[];
  failedJobs: readonly JobRow[];
  automations: readonly AutomationRow[];
  openIncidents: readonly IncidentRow[];
  pendingDecisions: readonly DecisionRow[];
  /** Constats du rapport précédent (id → semaines consécutives), pour suivre ce qui dure ou disparaît. */
  previous: { findings: readonly { id: string; weeks: number; title: string }[] } | null;
};

const valid = (at: string | null | undefined): at is string => typeof at === "string" && Number.isFinite(Date.parse(at));
const ageDays = (at: string, now: Date) => (now.getTime() - Date.parse(at)) / DAY;
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;

function parisParts(now: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { weekday: get("weekday"), hour: Number(get("hour")) };
}
const parisDay = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);

/**
 * Cadence hebdomadaire : le lundi à partir de 7 h (Paris) si le dernier rapport a plus de 6 jours ; un lundi manqué
 * (plus de 8 jours) est rattrapé au passage suivant. Après un échec, nouvel essai 6 heures plus tard.
 */
export function appAuditDue(input: { lastAt: string | null; lastFailureAt: string | null }, now: Date): boolean {
  if (valid(input.lastFailureAt) && now.getTime() - Date.parse(input.lastFailureAt) < 6 * 3_600_000) return false;
  const { weekday, hour } = parisParts(now);
  const age = valid(input.lastAt) ? ageDays(input.lastAt, now) : Infinity;
  if (weekday === "Mon") return hour >= APP_AUDIT_HOUR && age > 6;
  return age > 8;
}

/** Proposition selon le groupe du mécanisme en erreur : une connexion se répare dans l'application, le reste se corrige. */
function mechanismProposal(row: MechanismRow): { kind: AuditProposalKind; change: string; href: string } {
  if (row.group === "connections") return { kind: "setting", change: "Reconnecter le compte concerné depuis la fiche du client (Connexions), puis relancer la diffusion bloquée.", href: "/settings/diagnostic" };
  if (row.group === "safety") return { kind: "setting", change: "Vérifier l’interrupteur concerné dans Réglages : il bloque une partie des automatismes.", href: "/settings" };
  if (row.group === "delays") return { kind: "fix", change: "Rechercher pourquoi la file n’est plus vidée (étape du planificateur en échec ou sautée) et la débloquer.", href: "/settings/diagnostic" };
  if (row.group === "media") return { kind: "manual", change: "Vérifier l’accès Google Drive ou WhatsApp (jeton, dossier partagé) : sans lui, les photos n’arrivent plus.", href: "/settings/diagnostic" };
  if (row.group === "ai") return { kind: "setting", change: "Vérifier la clé et le plafond IA : les agents rédacteurs tombent sur leurs règles de repli.", href: "/settings" };
  return { kind: "fix", change: "Lire le journal du mécanisme et corriger la cause de l’échec (le diagnostic donne la date du dernier échec).", href: "/settings/diagnostic" };
}

/** Famille lisible d'une action journalisée (« publication_image.failed » → « publication image »). */
const actionFamily = (action: string) => action.replace(/\.failed$/, "").replace(/[._]/g, " ");

export function buildAppAuditReport(input: AppAuditInput): AppAuditReport {
  const { now } = input;
  const findings: Omit<AppAuditFinding, "weeks">[] = [];
  const push = (f: Omit<AppAuditFinding, "weeks">) => findings.push(f);

  // 1. Diagnostic de production : un mécanisme en erreur ou illisible.
  for (const row of input.mechanisms) {
    if (row.status === "error") {
      const p = mechanismProposal(row);
      push({ id: `mechanism-error:${row.id}`, code: "mechanism-error", severity: row.group === "scheduler" || row.group === "delays" ? "high" : "medium", title: `${row.label} en erreur`, detail: row.evidence, proposal: { kind: p.kind, change: p.change }, href: p.href });
    } else if (row.status === "unknown" && row.group !== "scheduler") {
      push({ id: `mechanism-unknown:${row.id}`, code: "mechanism-unknown", severity: "low", title: `${row.label} : état illisible`, detail: row.evidence,
        proposal: { kind: "fix", change: "Rendre ce mécanisme lisible par le diagnostic (table ou colonne manquante, migration non appliquée ?) : sans preuve, personne ne sait s’il tourne." }, href: "/settings/diagnostic" });
    }
  }
  for (const group of input.unavailable) push({ id: `section-unavailable:${group}`, code: "section-unavailable", severity: "medium", title: `Diagnostic « ${group} » illisible`,
    detail: "La lecture de cette partie du diagnostic a échoué pendant l’audit.", proposal: { kind: "fix", change: "Corriger la lecture en échec (requête, table absente) pour que l’audit puisse prouver l’état de cette partie." }, href: "/settings/diagnostic" });

  // 2. Planificateur : étapes en échec, sautées, plus longues que leur réserve, absentes du passage.
  const beat = input.heartbeat;
  const label = (name: string) => input.stepLabels[name] ?? name;
  if (beat) {
    const seen = new Set(beat.steps.map((s) => s.name));
    for (const step of beat.steps) {
      if (step.status === "failed") push({ id: `step-failed:${step.name}`, code: "step-failed", severity: "high", title: `Étape « ${label(step.name)} » en échec au dernier passage`, detail: `Durée ${seconds(step.ms)} avant l’échec.`,
        proposal: { kind: "fix", change: "Lire le journal du passage (Vercel) pour cette étape et corriger l’erreur ; les étapes suivantes continuent mais celle-ci ne produit plus rien." }, href: "/settings/diagnostic" });
      else if (step.status === "skipped") push({ id: `step-skipped:${step.name}`, code: "step-skipped", severity: "medium", title: `Étape « ${label(step.name)} » sautée faute de temps`,
        detail: "Le passage de 5 minutes était épuisé avant elle.", proposal: { kind: "schedule", change: "Alléger les étapes qui la précèdent ou la déplacer plus tôt dans le passage, pour qu’elle tourne à chaque fois." }, href: "/settings/diagnostic" });
      const budget = input.stepBudgets[step.name] ?? 0;
      if (step.status === "ok" && budget > 0 && step.ms > budget && step.ms >= 20_000) push({ id: `step-slow:${step.name}`, code: "step-slow", severity: "low", title: `Étape « ${label(step.name)} » plus longue que sa réserve`,
        detail: `${seconds(step.ms)} au dernier passage pour une réserve de ${seconds(budget)} : elle peut priver les étapes suivantes de temps.`,
        proposal: { kind: "schedule", change: `Relever sa réserve à ${seconds(Math.ceil(step.ms / 5000) * 5000)} ou découper son travail (moins d’éléments par passage).` }, href: "/settings/diagnostic" });
    }
    const missing = input.expectedSteps.filter((name) => !seen.has(name));
    if (missing.length) push({ id: "step-missing", code: "step-missing", severity: "medium", title: plural(missing.length, "étape absente du dernier passage", "étapes absentes du dernier passage"),
      detail: missing.map(label).join(", "), proposal: { kind: "fix", change: "Vérifier que ces étapes sont bien appelées par le passage du planificateur et enregistrées dans son battement." }, href: "/settings/diagnostic" });
  }

  // 3. Échecs journalisés : même action en échec au moins 3 fois en 7 jours, avec la tendance sur la semaine d'avant.
  const week = new Map<string, number>(), before = new Map<string, number>();
  for (const f of input.failures) {
    if (!valid(f.created_at)) continue;
    const age = ageDays(f.created_at, now);
    if (age < 0 || age > 2 * APP_AUDIT_WINDOW_DAYS) continue;
    const map = age <= APP_AUDIT_WINDOW_DAYS ? week : before;
    map.set(f.action, (map.get(f.action) ?? 0) + 1);
  }
  for (const [action, n] of [...week.entries()].sort((a, b) => b[1] - a[1])) {
    if (n < 3) continue;
    const prev = before.get(action) ?? 0;
    const trend = prev === 0 ? "nouveau cette semaine" : n > prev * 1.5 ? `en hausse (${prev} la semaine précédente)` : n < prev / 1.5 ? `en baisse (${prev} la semaine précédente)` : `stable (${prev} la semaine précédente)`;
    push({ id: `repeated-failure:${action}`, code: "repeated-failure", severity: n >= 10 ? "high" : "medium", title: `« ${actionFamily(action)} » a échoué ${n} fois en 7 jours`, detail: `Échec ${trend}.`,
      proposal: { kind: "fix", change: "Corriger la cause commune de ces échecs (journal d’audit, action « " + action + " ») ; s’ils viennent d’un service externe, espacer les nouveaux essais." }, href: "/settings/diagnostic" });
  }

  // 4. Jobs des automatisations en échec, automatisations arrêtées sur erreur.
  const jobs = new Map<string, number>();
  for (const j of input.failedJobs) if (valid(j.created_at) && ageDays(j.created_at, now) <= APP_AUDIT_WINDOW_DAYS) jobs.set(j.run_type, (jobs.get(j.run_type) ?? 0) + 1);
  for (const [runType, n] of jobs) if (n >= 2) push({ id: `job-failures:${runType}`, code: "job-failures", severity: n >= 5 ? "high" : "medium", title: `Tâche « ${runType} » en échec ${n} fois en 7 jours`, detail: "Jobs des automatisations terminés en échec après leurs nouveaux essais.",
    proposal: { kind: "fix", change: "Ouvrir l’automatisation, lire la dernière erreur et corriger la cause (connexion expirée, donnée manquante ou erreur de code)." }, href: "/settings?tab=automations" });
  for (const a of input.automations) {
    const failures = Number(a.consecutive_failures ?? 0);
    if (a.status === "error" || failures >= 3) push({ id: `automation-error:${a.run_type}`, code: "automation-error", severity: "high", title: `Automatisation « ${a.run_type} » ${a.status === "error" ? "arrêtée sur erreur" : `en échec ${failures} fois de suite`}`,
      detail: "Elle ne produit plus rien tant que la cause n’est pas corrigée.", proposal: { kind: "setting", change: "Corriger la cause puis la réactiver depuis Réglages → Automatisations (l’agent ne la réactive jamais seul)." }, href: "/settings?tab=automations" });
  }

  // 5. Incidents ouverts depuis plus de 7 jours : alertes que personne ne traite.
  const oldIncidents = new Map<string, number>();
  for (const i of input.openIncidents) if (valid(i.detected_at) && ageDays(i.detected_at, now) > APP_AUDIT_WINDOW_DAYS) oldIncidents.set(i.source, (oldIncidents.get(i.source) ?? 0) + 1);
  for (const [source, n] of oldIncidents) push({ id: `old-incidents:${source}`, code: "old-incidents", severity: "low", title: `${plural(n, "incident", "incidents")} « ${source} » ouvert${n > 1 ? "s" : ""} depuis plus de 7 jours`,
    detail: "Une alerte qui reste ouverte n’attire plus l’attention et masque les nouvelles.", proposal: { kind: "cleanup", change: "Traiter ou clore ces incidents ; si la cause est connue et acceptée, la faire résoudre automatiquement par le contrôle qui l’a ouverte." }, href: "/work?kind=incident" });

  // 6. Décisions en attente depuis plus de 14 jours dans « À valider ».
  const stale = input.pendingDecisions.filter((d) => valid(d.created_at) && ageDays(d.created_at, now) > 14);
  if (stale.length >= 5) push({ id: "stale-decisions", code: "stale-decisions", severity: "low", title: `${stale.length} propositions d’agents en attente depuis plus de 14 jours`,
    detail: `${stale.filter((d) => d.kind === "recommendation").length} recommandation(s), ${stale.filter((d) => d.kind === "action").length} action(s).`,
    proposal: { kind: "cleanup", change: "Décider ou archiver ces propositions ; une proposition jamais décidée au bout de 30 jours pourrait être archivée automatiquement." }, href: "/validation" });

  // Suivi d'une semaine à l'autre : un constat qui dure monte d'un cran à partir de 3 semaines.
  const prior = new Map((input.previous?.findings ?? []).map((f) => [f.id, f.weeks]));
  const order: Record<AuditSeverity, number> = { high: 0, medium: 1, low: 2 };
  const withWeeks: AppAuditFinding[] = findings.map((f) => {
    const weeks = (prior.get(f.id) ?? 0) + 1;
    const severity: AuditSeverity = weeks >= 3 && f.severity !== "high" ? (f.severity === "low" ? "medium" : "high") : f.severity;
    return { ...f, severity, weeks, detail: weeks >= 2 ? `${f.detail} Constaté depuis ${weeks} semaines.` : f.detail };
  }).sort((a, b) => order[a.severity] - order[b.severity] || b.weeks - a.weeks || a.title.localeCompare(b.title, "fr"));
  const current = new Set(withWeeks.map((f) => f.id));
  const resolved = (input.previous?.findings ?? []).filter((f) => !current.has(f.id)).map((f) => f.title);

  const health = { operational: 0, configured: 0, disabled: 0, error: 0, unknown: 0 };
  for (const row of input.mechanisms) health[row.status]++;
  const end = parisDay(now);
  return {
    version: 1,
    periodStart: parisDay(new Date(now.getTime() - (APP_AUDIT_WINDOW_DAYS - 1) * DAY)),
    periodEnd: end,
    generatedAt: now.toISOString(),
    health,
    checked: { mechanisms: input.mechanisms.length, steps: beat?.steps.length ?? 0, failures: [...week.values()].reduce((s, n) => s + n, 0), jobs: [...jobs.values()].reduce((s, n) => s + n, 0), incidents: input.openIncidents.length, decisions: input.pendingDecisions.length },
    findings: withWeeks.slice(0, MAX_FINDINGS),
    resolved: resolved.slice(0, 20),
  };
}

/** Lecture défensive d'un rapport archivé (metric_snapshots.data) ; null s'il n'a pas la forme attendue. */
export function readAppAuditReport(data: unknown): AppAuditReport | null {
  if (!data || typeof data !== "object") return null;
  const r = data as Partial<AppAuditReport>;
  if (r.version !== 1 || typeof r.periodEnd !== "string" || !Array.isArray(r.findings) || !r.health || !r.checked) return null;
  const findings = r.findings.filter((f): f is AppAuditFinding => Boolean(f) && typeof f.id === "string" && typeof f.title === "string" && typeof f.detail === "string" && Boolean(f.proposal) && typeof f.proposal.change === "string");
  return { ...(r as AppAuditReport), findings, resolved: Array.isArray(r.resolved) ? r.resolved.filter((t): t is string => typeof t === "string") : [] };
}

/** Rapport encore représentatif de l'état actuel (moins de 8 jours). */
export const appAuditFresh = (generatedAt: string, now: Date) => valid(generatedAt) && ageDays(generatedAt, now) <= APP_AUDIT_FRESH_DAYS;

/** Une ligne de synthèse (page « Audit du jour », lancement manuel, point de situation). */
export function appAuditSummary(report: AppAuditReport): string {
  const high = report.findings.filter((f) => f.severity === "high").length;
  if (!report.findings.length) return `Semaine close le ${report.periodEnd} : ${report.checked.mechanisms} mécanismes relus, tout fonctionne, aucune amélioration urgente.`;
  return `Semaine close le ${report.periodEnd} : ${plural(report.findings.length, "constat", "constats")}${high ? ` dont ${high} bloquant${high > 1 ? "s" : ""}` : ""}, chacun avec une amélioration proposée.`;
}

/** Point de situation de l'agent (écran Agents) : les deux derniers rapports. */
export function appAuditSignals(rows: readonly { fetched_at: string; data: unknown }[]): BriefingSignals {
  const facts: BriefingSignals["facts"] = [];
  for (const row of rows.slice(0, 2)) {
    const report = readAppAuditReport(row.data);
    if (report) facts.push({ statement: appAuditSummary(report), at: row.fetched_at, href: "/audit#application" });
  }
  return { facts, gaps: facts.length ? [] : ["Aucun audit hebdomadaire de l’application enregistré."] };
}
