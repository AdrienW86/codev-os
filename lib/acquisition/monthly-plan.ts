// Prospection e-mail : plan d'envoi mensuel et cycle automatique (fonctions pures, aucun accès réseau ni base).
//
// Cycle (règle de l'utilisateur, 2026-12-03) : l'application planifie les 30 jours à venir en respectant les paliers
// de préchauffage du domaine ; au 20e jour de la période elle prépare les 30 jours suivants ; sans réponse de
// l'utilisateur sous 5 jours, le lot est validé automatiquement. L'utilisateur coche seulement ce qu'il valide (ou
// exclut) dans la boîte d'envoi. Les verrous d'envoi (exclusions, adresse vérifiée, plafond du jour, créneaux de
// bureau, arrêt automatique sur plainte ou rebonds, expéditeur vérifié) restent rejoués avant chaque message.
import { HARD_DAILY_CAP, isFrenchHoliday, localTime } from "./send-plan";
import { auditOutreachDraft } from "./outreach";

/** Durée d'une période d'envoi. */
export const PERIOD_DAYS = 30;
/** Jour de la période où le lot suivant est préparé. */
export const PREPARE_AFTER_DAYS = 20;
/** Délai de relecture : sans réponse, le lot est validé automatiquement. */
export const REVIEW_DAYS = 5;
/** La relance unique part 5 jours ouvrés après le premier message. */
const FOLLOW_UP_DELAY = 5;
/** Heure locale de mise en file d'un message planifié (début du premier créneau de bureau). */
const PLANNED_MINUTES = 9 * 60;

/** Paliers recommandés (préchauffage du domaine) : 10 par jour la 1re semaine, 20 la 2e, 35 la 3e, puis 50. */
export const WARMUP_TIERS: readonly { fromDay: number; perDay: number; label: string }[] = [
  { fromDay: 0, perDay: 10, label: "Semaine 1" }, { fromDay: 7, perDay: 20, label: "Semaine 2" },
  { fromDay: 14, perDay: 35, label: "Semaine 3" }, { fromDay: 21, perDay: HARD_DAILY_CAP, label: "Ensuite" },
];

const pad = (n: number) => String(n).padStart(2, "0");
const parse = (date: string) => { const [y, m, d] = date.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const format = (ms: number) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };

/** Ajoute n jours calendaires à une date AAAA-MM-JJ. */
export function addDays(date: string, days: number): string { return format(parse(date) + days * 86_400_000); }
/** Écart en jours entre deux dates AAAA-MM-JJ (b - a). */
export function daysBetween(a: string, b: string): number { return Math.round((parse(b) - parse(a)) / 86_400_000); }
/** Jour ouvré : lundi-vendredi, hors fériés français. */
export function isBusinessDay(date: string): boolean {
  const ms = parse(date), d = new Date(ms), weekday = d.getUTCDay();
  return weekday >= 1 && weekday <= 5 && !isFrenchHoliday(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}
/** n-ième jour ouvré après une date (même logique que la relance unique). */
export function addBusinessDaysTo(date: string, n: number): string {
  let current = date, left = n;
  while (left > 0) { current = addDays(current, 1); if (isBusinessDay(current)) left--; }
  return current;
}

/** Date locale AAAA-MM-JJ d'un instant (fuseau de l'espace). */
export function localDate(now: Date, timeZone?: string): string {
  const t = localTime(now, timeZone);
  return `${t.year}-${pad(t.month)}-${pad(t.day)}`;
}

/** Instant UTC (ISO) correspondant à une date locale à une heure donnée dans le fuseau. */
export function zonedIso(date: string, minutes: number, timeZone?: string): string {
  const guess = parse(date) + minutes * 60_000;
  const t = localTime(new Date(guess), timeZone);
  const asLocal = Date.UTC(t.year, t.month - 1, t.day, Math.floor(t.minutes / 60), t.minutes % 60);
  return new Date(guess - (asLocal - guess)).toISOString();
}

/** Heure de mise en file d'un message planifié ce jour-là. */
export const plannedIso = (date: string, timeZone?: string) => zonedIso(date, PLANNED_MINUTES, timeZone);

/** Palier recommandé n jours après le début du préchauffage. */
export function tierFor(daysSinceWarmup: number): number {
  let perDay = WARMUP_TIERS[0].perDay;
  for (const tier of WARMUP_TIERS) if (daysSinceWarmup >= tier.fromDay) perDay = tier.perDay;
  return perDay;
}

export type PlanDay = { date: string; business: boolean; cap: number; followUps: number; firstContacts: number };

/**
 * Plan d'une période : pour chaque jour, plafond recommandé (palier de préchauffage, réglage de l'espace, plafond
 * absolu), relances attendues (5 jours ouvrés après chaque premier contact, plus la charge déjà prévue) et nombre de
 * premiers contacts qu'il reste possible de planifier. Week-ends et fériés : 0.
 */
export function planPeriod(input: {
  start: string; days?: number; workspaceLimit: number; warmupStart: string | null; followUp: boolean; load?: Record<string, number>;
}): PlanDay[] {
  const length = input.days ?? PERIOD_DAYS;
  const dates = Array.from({ length }, (_, i) => addDays(input.start, i));
  const firstBusiness = dates.find(isBusinessDay) ?? input.start;
  const warmupStart = input.warmupStart ?? firstBusiness;
  const limit = Number.isSafeInteger(input.workspaceLimit) && input.workspaceLimit > 0 ? Math.min(input.workspaceLimit, HARD_DAILY_CAP) : HARD_DAILY_CAP;
  const expected = new Map<string, number>(Object.entries(input.load ?? {}));
  return dates.map((date) => {
    const business = isBusinessDay(date);
    if (!business) return { date, business, cap: 0, followUps: 0, firstContacts: 0 };
    const cap = Math.min(limit, tierFor(Math.max(0, daysBetween(warmupStart, date))));
    const followUps = Math.min(cap, expected.get(date) ?? 0);
    const firstContacts = Math.max(0, cap - followUps);
    if (input.followUp && firstContacts > 0) {
      const due = addBusinessDaysTo(date, FOLLOW_UP_DELAY);
      expected.set(due, (expected.get(due) ?? 0) + firstContacts);
    }
    return { date, business, cap, followUps, firstContacts };
  });
}

/** Capacité de premiers contacts sur la période. */
export const planCapacity = (plan: readonly PlanDay[]) => plan.reduce((sum, day) => sum + day.firstContacts, 0);

/**
 * Répartit des premiers contacts sur les jours du plan. Les jours se remplissent dans l'ordre (le préchauffage
 * commence petit) : plan[i].firstContacts au plus par jour. Retourne une date par message (au plus la capacité).
 */
export function assignDays(plan: readonly PlanDay[], count: number): string[] {
  const out: string[] = [];
  for (const day of plan) for (let i = 0; i < day.firstContacts && out.length < count; i++) out.push(day.date);
  return out;
}

export type BatchWindow = { period_start: string; period_end: string };

/**
 * Ce que le cycle doit faire aujourd'hui pour un espace en envoi automatique : préparer le premier lot (aucun lot
 * ou dernier lot terminé), préparer le lot suivant (20e jour atteint) ou rien.
 */
export function cycleDue(latest: BatchWindow | null, today: string): "first" | "next" | null {
  if (!latest || today > latest.period_end) return "first";
  if (daysBetween(latest.period_start, today) >= PREPARE_AFTER_DAYS) return "next";
  return null;
}

/** Fenêtre du lot à préparer : le premier commence à la fin du délai de relecture, le suivant après le précédent. */
export function nextWindow(kind: "first" | "next", latest: BatchWindow | null, today: string): BatchWindow {
  const start = kind === "next" && latest ? addDays(latest.period_end, 1) : addDays(today, REVIEW_DAYS);
  return { period_start: start, period_end: addDays(start, PERIOD_DAYS - 1) };
}

/** Échéance de validation automatique : 5 jours après la préparation. */
export const autoApproveAt = (preparedAt: Date) => new Date(preparedAt.getTime() + REVIEW_DAYS * 86_400_000).toISOString();

export type SilentBlock = "writing" | "generic" | "quality";
/**
 * Un brouillon n'est validé en silence que s'il est prêt et propre : rédaction personnalisée terminée, pas de repli
 * générique (rédacteur en échec) et aucun avertissement du contrôle qualité. Sinon il attend une correction.
 */
export function silentApprovalBlock(m: { draft_source?: string | null; last_error?: string | null; subject: string; body_text: string }, company?: string | null): SilentBlock | null {
  if (m.draft_source === "ai_pending") return "writing";
  if (m.draft_source !== "ai" && (m.last_error ?? "").startsWith("writer_")) return "generic";
  if (auditOutreachDraft({ subject: m.subject, body: m.body_text }, company).issues.some((i) => i.level === "warning")) return "quality";
  return null;
}
