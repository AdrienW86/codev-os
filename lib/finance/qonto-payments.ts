// Suivi des paiements clients (Finance étape 2) : module pur, sans accès réseau ni base.
// Source : les factures clients émises dans Qonto (GET /v2/client_invoices, lecture seule).
// Règle : jamais de montant ni de retard inventé. Une facture illisible est ignorée, pas devinée.
import type { FinanceQontoInvoiceRow, QontoInvoiceStatus } from "@/lib/supabase/finance.types";

export const QONTO_API_BASE = "https://thirdparty.qonto.com";
export const QONTO_PER_PAGE = 100;
export const QONTO_MAX_PAGES = 50;
/** Délai minimal entre deux synchros automatiques (le planificateur passe toutes les 15 min). */
export const QONTO_SYNC_INTERVAL_MS = 2 * 60 * 60 * 1000;
/** Au-delà de ce retard, le point remonte en « bloquant » dans l'audit du jour. */
export const QONTO_LATE_BLOCKING_DAYS = 30;

type Env = Record<string, string | undefined>;
export const qontoConfigured = (env: Env) => Boolean(env.QONTO_API_LOGIN?.trim() && env.QONTO_API_SECRET_KEY?.trim());

const statuses: readonly QontoInvoiceStatus[] = ["draft", "unpaid", "paid", "canceled"];
const isoDay = (value: unknown): string | null => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
const text = (value: unknown, max: number): string | null => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

/** Montant exact en centimes, depuis total_amount_cents (entier) ou total_amount.value (« 1200.50 »). Jamais de flottant. */
export function amountCents(invoice: Record<string, unknown>): number | null {
  const direct = invoice.total_amount_cents;
  if (typeof direct === "number" && Number.isSafeInteger(direct) && direct >= 0) return direct;
  const total = invoice.total_amount as { value?: unknown } | null | undefined;
  const raw = typeof total?.value === "number" ? String(total.value) : total?.value;
  if (typeof raw !== "string") return null;
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

/** Nom affiché du client Qonto : raison sociale, sinon prénom + nom. */
export function qontoClientName(client: Record<string, unknown> | null | undefined): string | null {
  if (!client) return null;
  return text(client.name, 300) ?? text([client.first_name, client.last_name].filter((v) => typeof v === "string" && v.trim()).join(" "), 300);
}

export type ParsedQontoInvoice = FinanceQontoInvoiceRow & { qonto_client_email: string | null };

/** Facture Qonto → ligne locale. null si un champ indispensable manque (id, statut, montant). */
export function parseQontoInvoice(raw: unknown, syncedAt: string): ParsedQontoInvoice | null {
  if (!raw || typeof raw !== "object") return null;
  const invoice = raw as Record<string, unknown>;
  const id = text(invoice.id, 100);
  const status = statuses.find((s) => s === invoice.status);
  const total = amountCents(invoice);
  if (!id || !status || total === null) return null;
  const client = (invoice.client && typeof invoice.client === "object" ? invoice.client : null) as Record<string, unknown> | null;
  const currency = text((invoice.total_amount as { currency?: unknown } | null)?.currency, 3) ?? text(invoice.currency, 3) ?? "EUR";
  return {
    qonto_id: id, number: text(invoice.number, 100) ?? text(invoice.invoice_number, 100), status,
    qonto_client_id: text(client?.id, 100) ?? text(invoice.client_id, 100),
    qonto_client_name: qontoClientName(client),
    qonto_client_email: text(client?.email, 320)?.toLowerCase() ?? null,
    total_cents: total, currency: currency.toUpperCase(),
    issue_date: isoDay(invoice.issue_date), due_date: isoDay(invoice.due_date),
    paid_at: typeof invoice.paid_at === "string" && Number.isFinite(Date.parse(invoice.paid_at)) ? invoice.paid_at : null,
    synced_at: syncedAt,
  };
}

/** Page suivante d'une réponse paginée Qonto (meta.next_page), null à la fin. */
export function nextPage(body: unknown): number | null {
  const next = (body as { meta?: { next_page?: unknown } } | null)?.meta?.next_page;
  return typeof next === "number" && Number.isSafeInteger(next) && next > 0 ? next : null;
}

const LEGAL_FORMS = /\b(sarl|sas|sasu|eurl|sa|sci|ei|eirl|scop|snc|micro entreprise|auto entrepreneur|entreprise|ets|societe)\b/g;
/** Nom comparable : minuscules, sans accents, sans ponctuation ni forme juridique. */
export function normalizeName(name: string | null | undefined): string {
  return (name ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").replace(LEGAL_FORMS, " ").replace(/\s+/g, " ").trim();
}

export type MatchableClient = { id: string; name: string; company_name: string | null; email: string | null };

/** Rapprochement automatique prudent : un seul client CODE-V OS avec le même nom ou le même e-mail, sinon rien. */
export function autoMatchClient(qonto: { name: string | null; email: string | null }, clients: readonly MatchableClient[]): string | null {
  const name = normalizeName(qonto.name);
  const email = qonto.email?.trim().toLowerCase() || null;
  const hits = clients.filter((c) =>
    (name.length >= 3 && (normalizeName(c.name) === name || normalizeName(c.company_name) === name)) ||
    (email !== null && c.email?.trim().toLowerCase() === email));
  return hits.length === 1 ? hits[0].id : null;
}

/** Jour calendaire de Paris (AAAA-MM-JJ). */
export function parisDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
const dayIndex = (day: string) => Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
export const daysBetween = (from: string, to: string) => dayIndex(to) - dayIndex(from);

export type PaymentState = "late" | "pending" | "ok" | "none";
export type ClientPaymentSummary = {
  state: PaymentState;
  /** Reste à encaisser (factures non payées), en centimes. */
  dueCents: number;
  overdueCents: number;
  overdueCount: number;
  unpaidCount: number;
  /** Retard de la plus ancienne facture échue, en jours. */
  maxDaysLate: number;
  oldestOverdueNumber: string | null;
  nextDueDate: string | null;
  lastPaidAt: string | null;
  invoices: number;
};

/** État de paiement d'un client à partir de ses factures Qonto (brouillons et annulées exclues). */
export function summarizePayments(rows: readonly Pick<FinanceQontoInvoiceRow, "status" | "total_cents" | "due_date" | "paid_at" | "number">[], today: string): ClientPaymentSummary {
  const issued = rows.filter((r) => r.status === "unpaid" || r.status === "paid");
  const unpaid = issued.filter((r) => r.status === "unpaid");
  const overdue = unpaid.filter((r) => r.due_date !== null && r.due_date < today)
    .sort((a, b) => (a.due_date ?? "").localeCompare(b.due_date ?? ""));
  const upcoming = unpaid.map((r) => r.due_date).filter((d): d is string => d !== null && d >= today).sort();
  const lastPaidAt = issued.map((r) => r.paid_at).filter((d): d is string => d !== null).sort().at(-1) ?? null;
  const sum = (list: typeof issued) => list.reduce((total, r) => total + r.total_cents, 0);
  return {
    state: !issued.length ? "none" : overdue.length ? "late" : unpaid.length ? "pending" : "ok",
    dueCents: sum(unpaid), overdueCents: sum(overdue), overdueCount: overdue.length, unpaidCount: unpaid.length,
    maxDaysLate: overdue.length ? daysBetween(overdue[0].due_date as string, today) : 0,
    oldestOverdueNumber: overdue[0]?.number ?? null,
    nextDueDate: upcoming[0] ?? null, lastPaidAt, invoices: issued.length,
  };
}

export const paymentStateLabel: Record<PaymentState, string> = { late: "En retard", pending: "Facture en cours", ok: "À jour", none: "Aucune facture" };

const euros = (cents: number) => (cents / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
/** Phrase courte pour l'audit du jour et la fiche client. */
export function paymentDetail(summary: ClientPaymentSummary): string {
  if (summary.state === "late") return `${euros(summary.overdueCents)} en retard sur ${summary.overdueCount} facture${summary.overdueCount > 1 ? "s" : ""} Qonto, la plus ancienne depuis ${summary.maxDaysLate} jour${summary.maxDaysLate > 1 ? "s" : ""}${summary.oldestOverdueNumber ? ` (${summary.oldestOverdueNumber})` : ""}.`;
  if (summary.state === "pending") return `${euros(summary.dueCents)} à encaisser, pas encore échu${summary.nextDueDate ? ` (échéance le ${summary.nextDueDate.split("-").reverse().join("/")})` : ""}.`;
  if (summary.state === "ok") return "Toutes les factures Qonto sont payées.";
  return "Aucune facture Qonto rattachée à ce client.";
}
