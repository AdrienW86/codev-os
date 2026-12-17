// Audit quotidien de 12 h (demande de l'administrateur, 2026-12-03) : UNE notification par jour avec l'état de chaque
// client, et pour chaque problème la solution à appliquer d'un clic. Module pur : à partir des lignes de service
// (lib/agency/service-lines.ts) et de quelques comptes lus en base. Jamais de problème inventé.
import type { ServiceLine } from "./service-lines";
import { QONTO_LATE_BLOCKING_DAYS, paymentDetail, type ClientPaymentSummary } from "@/lib/finance/qonto-payments";

export const DAILY_AUDIT_HOUR = 12;
export const DAILY_AUDIT_PREFIX = "daily-audit:";
/** Une demande de devis sans réponse n'est signalée que 7 jours (2026-12-17) : au-delà, elle reste dans /leads sans relancer. */
export const LEAD_WAIT_DAYS = 7;

/** Clé de la notification du jour : un seul envoi par jour, comptes inclus pour le texte du push. */
export const dailyAuditKey = (day: string, problems: number, clients: number) => `${DAILY_AUDIT_PREFIX}${day}:${problems}:${clients}`;
export const dailyAuditDayPrefix = (day: string) => `${DAILY_AUDIT_PREFIX}${day}:`;

export function parseDailyAuditKey(key: string | null | undefined): { day: string; problems: number; clients: number } | null {
  const match = /^daily-audit:(\d{4}-\d{2}-\d{2}):(\d{1,4}):(\d{1,4})$/.exec(key ?? "");
  return match ? { day: match[1], problems: Number(match[2]), clients: Number(match[3]) } : null;
}

/** Texte du push : « Audit du jour : 4 points à traiter chez 2 clients. » ou « tout tourne ». */
export function dailyAuditText(key: string | null | undefined): string {
  const parsed = parseDailyAuditKey(key);
  if (!parsed) return "Audit du jour disponible.";
  if (!parsed.problems) return "Audit du jour : tous les services de tous les clients tournent seuls.";
  return `Audit du jour : ${parsed.problems} point${parsed.problems > 1 ? "s" : ""} à traiter chez ${parsed.clients} client${parsed.clients > 1 ? "s" : ""}, chacun avec sa solution en un clic.`;
}

/** Jour de Paris (AAAA-MM-JJ) si l'audit est dû (à partir de 12 h, heure de Paris), sinon null. */
export function dailyAuditDue(now: Date): string | null {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return Number(get("hour")) >= DAILY_AUDIT_HOUR ? `${get("year")}-${get("month")}-${get("day")}` : null;
}

export type AuditFix =
  | { kind: "launch"; task: string; label: string }
  | { kind: "link"; href: string; label: string };
export type AuditProblem = { id: string; label: string; detail: string; severity: "blocked" | "watch"; fix: AuditFix | null };
export type ClientAudit = { clientId: string; name: string; problems: AuditProblem[]; running: number };
export type AuditExtras = { pendingImages: number; pendingRecommendations: number; pendingActions: number;
  /** Demandes de devis reçues depuis plus d'une heure, sans aucune réponse au prospect (LEAD_WAIT_DAYS derniers jours). */
  leadsWaiting?: number;
  /** État des paiements lu dans Qonto (factures clients) ; absent si Qonto n'est pas relié ou le client pas rapproché. */
  payment?: ClientPaymentSummary | null;
  /** Devis ou factures préparés dans Qonto (brouillons ou création refusée) en attente de ta validation. */
  billingDrafts?: number };

/** Ce qu'il faut faire pour débloquer une ligne : un réglage (lien direct) ou une relance de l'agent (un clic). */
function fixFor(clientId: string, line: ServiceLine): AuditFix | null {
  const base = `/clients/${clientId}`;
  if (line.state === "blocked") {
    if (line.id === "google-business" && /Google Cloud/.test(line.blocker ?? "")) return null; // étape manuelle dans Google Cloud
    switch (line.id) {
      case "google-business": case "search-console": case "audience": case "google-ads": return { kind: "link", href: `${base}?tab=agents`, label: "Connecter" };
      case "social": return { kind: "link", href: `${base}?tab=publications`, label: "Configurer les publications" };
      case "site": return { kind: "link", href: `${base}/edit`, label: "Renseigner le site" };
      case "reports": return { kind: "link", href: "/settings?tab=automations", label: "Planifier les rapports" };
      default: return null;
    }
  }
  return line.launchTask ? { kind: "launch", task: line.launchTask, label: "Relancer maintenant" } : { kind: "link", href: line.href, label: "Voir" };
}

export function auditClient(client: { id: string; name: string }, lines: readonly ServiceLine[], extras: AuditExtras): ClientAudit {
  const problems: AuditProblem[] = lines
    .filter((line) => line.state === "blocked" || line.state === "watch")
    .map((line) => ({ id: line.id, label: line.label, detail: line.detail, severity: line.state === "blocked" ? "blocked" as const : "watch" as const, fix: fixFor(client.id, line) }));
  if (extras.pendingImages > 0) problems.push({ id: "images", label: "Images générées", severity: "watch", fix: { kind: "link", href: "/publications/images", label: "Valider les images" },
    detail: `${extras.pendingImages} image${extras.pendingImages > 1 ? "s" : ""} créée${extras.pendingImages > 1 ? "s" : ""} pour des publications sans photo, en attente de ta validation.` });
  // Une demande de devis sans réponse est un chantier perdu : en tête, avec le lien direct vers la réponse prête.
  if (extras.leadsWaiting) problems.push({ id: "leads", label: "Demandes de devis sans réponse", severity: "blocked", fix: { kind: "link", href: `/leads?client=${client.id}`, label: "Répondre" },
    detail: `${extras.leadsWaiting} demande${extras.leadsWaiting > 1 ? "s" : ""} de devis attend${extras.leadsWaiting > 1 ? "ent" : ""} une réponse depuis plus d'une heure.` });
  const decisions = extras.pendingRecommendations + extras.pendingActions;
  if (decisions > 0) problems.push({ id: "decisions", label: "Propositions des agents", severity: "watch", fix: { kind: "link", href: "/validation", label: "Décider" },
    detail: `${decisions} proposition${decisions > 1 ? "s" : ""} d'agent en attente de ta décision.` });
  // Paiements : seulement une facture Qonto échue et non payée, jamais une estimation.
  if (extras.payment?.state === "late") problems.push({ id: "payment", label: "Paiement en retard",
    severity: extras.payment.maxDaysLate > QONTO_LATE_BLOCKING_DAYS ? "blocked" : "watch",
    fix: { kind: "link", href: `/finance?client=${client.id}#paiements`, label: "Voir les factures" }, detail: paymentDetail(extras.payment) });
  if (extras.billingDrafts) problems.push({ id: "billing", label: "Facturation à valider", severity: "watch",
    fix: { kind: "link", href: `/finance?client=${client.id}#facturation`, label: "Valider et envoyer" },
    detail: `${extras.billingDrafts} devis ou facture${extras.billingDrafts > 1 ? "s" : ""} Qonto en brouillon, à relire puis valider d'un clic.` });
  // Les blocages d'abord, puis le reste dans l'ordre des services.
  problems.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "blocked" ? -1 : 1));
  return { clientId: client.id, name: client.name, problems, running: lines.filter((line) => line.state === "autonomous").length };
}

export function auditTotals(audits: readonly ClientAudit[]) {
  return { problems: audits.reduce((sum, a) => sum + a.problems.length, 0), clients: audits.filter((a) => a.problems.length > 0).length };
}
