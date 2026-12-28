// Devis et factures Qonto (Finance étape 3) : module pur, sans réseau ni base.
// Formats d'après la documentation Qonto Business API (POST /v2/client_invoices, /v2/quotes, /v2/clients) :
// montants en chaînes décimales (« 300.00 »), quantités en chaînes, taux de TVA en fraction (« 0.2 » = 20 %).
import type { FinanceContractRow } from "@/lib/supabase/finance.types";

export type QontoBillingSettings = {
  writes_enabled: boolean; monthly_drafts: boolean; vat_rate: string; vat_exemption_reason: string | null;
  terms_and_conditions: string; payment_days: number; quote_validity_days: number;
};
export type BillingLine = { title: string; description: string; quantity: number; unit_price_cents: number };

const money = (cents: number) => `${Math.trunc(cents / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
const qty = (value: number) => (Math.round(value * 100) / 100).toString();

/** Montant HT d'une ligne en centimes (arrondi au centime, comme Qonto). */
export const lineTotalCents = (line: BillingLine) => Math.round(line.unit_price_cents * line.quantity);
export const totalHtCents = (lines: readonly BillingLine[]) => lines.reduce((sum, line) => sum + lineTotalCents(line), 0);

/** Lignes de facture à partir des contrats ACTIFS d'une fréquence donnée (jamais de prix estimé). */
export function linesFromContracts(contracts: readonly FinanceContractRow[], frequency: FinanceContractRow["billing_frequency"], day: string): BillingLine[] {
  return contracts
    .filter((c) => c.status === "active" && c.billing_frequency === frequency && c.starts_on <= day && (!c.ends_on || c.ends_on >= day))
    .map((c) => ({ title: c.name, description: c.description, quantity: Number(c.quantity), unit_price_cents: c.unit_price_cents }));
}

function items(lines: readonly BillingLine[], settings: QontoBillingSettings) {
  return lines.map((line) => ({
    title: line.title.slice(0, 120),
    ...(line.description.trim() ? { description: line.description.trim().slice(0, 2000) } : {}),
    quantity: qty(line.quantity),
    unit_price: { value: money(line.unit_price_cents), currency: "EUR" },
    vat_rate: settings.vat_rate,
    ...(settings.vat_rate === "0" && settings.vat_exemption_reason ? { vat_exemption_reason: settings.vat_exemption_reason } : {}),
  }));
}

/** Corps de POST /v2/client_invoices (brouillon : pas de numéro, rien d'envoyé). */
export function invoicePayload(input: { qontoClientId: string; issueDate: string; lines: readonly BillingLine[]; settings: QontoBillingSettings; iban: string | null; header?: string }) {
  return { client_invoice: {
    client_id: input.qontoClientId, issue_date: input.issueDate, due_date: addDays(input.issueDate, input.settings.payment_days), currency: "EUR",
    terms_and_conditions: input.settings.terms_and_conditions, items: items(input.lines, input.settings),
    ...(input.header ? { header: input.header.slice(0, 500) } : {}),
    ...(input.iban ? { payment_methods: { iban: input.iban } } : {}),
  } };
}

/** Corps de POST /v2/quotes. */
export function quotePayload(input: { qontoClientId: string; issueDate: string; lines: readonly BillingLine[]; settings: QontoBillingSettings; header?: string }) {
  return {
    client_id: input.qontoClientId, issue_date: input.issueDate, expiry_date: addDays(input.issueDate, input.settings.quote_validity_days), currency: "EUR",
    terms_and_conditions: input.settings.terms_and_conditions, items: items(input.lines, input.settings),
    ...(input.header ? { header: input.header.slice(0, 500) } : {}),
  };
}

/** Corps de POST /v2/clients pour un client CODE-V OS absent de Qonto (société). */
export function clientPayload(client: { name: string; company_name: string | null; email: string | null }) {
  return { kind: "company", name: (client.company_name?.trim() || client.name).slice(0, 250), currency: "EUR", locale: "fr",
    ...(client.email?.trim() ? { email: client.email.trim().toLowerCase() } : {}) };
}

/** Corps de POST …/send (facture ou devis). */
export function sendPayload(kind: "quote" | "invoice", to: string, number: string | null) {
  const label = kind === "quote" ? "Devis" : "Facture";
  return { send_to: [to], copy_to_self: true, email_title: `${label}${number ? ` ${number}` : ""} – CODE-V`,
    email_body: kind === "quote" ? "Bonjour,\n\nVeuillez trouver ci-joint notre devis.\n\nBien cordialement,\nCODE-V" : "Bonjour,\n\nVeuillez trouver ci-joint votre facture.\n\nBien cordialement,\nCODE-V" };
}

export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Mois de facturation (AAAA-MM) et intitulé « Prestations de décembre 2026 ». */
export const billingPeriod = (day: string) => day.slice(0, 7);
export function periodLabel(period: string): string {
  const [y, m] = period.split("-").map(Number);
  return `Prestations de ${new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" })}`;
}

/** Message d'erreur Qonto lisible (detail/message), sans jamais renvoyer d'en-tête ni d'identifiant. */
export function qontoErrorMessage(status: number, body: unknown): string {
  const errors = (body as { errors?: unknown } | null)?.errors;
  const list = Array.isArray(errors) ? errors : [];
  const parts = list.map((e) => {
    const item = e as { detail?: unknown; message?: unknown; source?: { pointer?: unknown } };
    const text = typeof item.detail === "string" ? item.detail : typeof item.message === "string" ? item.message : "";
    const where = typeof item.source?.pointer === "string" ? ` (${item.source.pointer})` : "";
    return text ? text + where : "";
  }).filter(Boolean);
  const base = status === 401 ? "Identifiants Qonto refusés" : status === 403 ? "Action refusée par Qonto" : status === 422 ? "Qonto a refusé les données" : `Erreur Qonto ${status}`;
  return (parts.length ? `${base} : ${parts.join(" ; ")}` : base).slice(0, 480);
}
