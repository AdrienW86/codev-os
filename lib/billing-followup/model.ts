// Agent Facturation : suivi des factures clients émises dans Qonto (copie locale, lecture seule). Règles PURES, sans
// import ni IA : factures échues non payées (relance graduée selon le retard, texte prêt à envoyer par l'administrateur),
// facture du mois non émise pour un client dont les services actifs ont un tarif mensuel. Jamais de montant inventé :
// une facture sans montant ou sans échéance est ignorée.

export type BillingSeverity = "high" | "medium" | "low";
export type BillingFinding = { key: string; code: "overdue" | "invoice_missing"; severity: BillingSeverity; title: string; detail: string; fix: string; draft: string | null };
export type BillingInvoice = { qonto_id: string; number: string | null; status: string; total_cents: number; issue_date: string | null; due_date: string | null; paid_at: string | null };

/** Jour à partir duquel l'absence de facture du mois est signalée. */
export const INVOICE_MISSING_FROM_DAY = 10;

const euros = (cents: number) => `${(cents / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const frDate = (iso: string) => iso.split("-").reverse().join("/");
const dayIndex = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);

/** Niveau de relance selon le retard : rappel (1-14 j), relance (15-29 j), dernière relance avant mise en demeure (30 j et plus). */
export function reminderLevel(daysLate: number): 1 | 2 | 3 {
  return daysLate >= 30 ? 3 : daysLate >= 15 ? 2 : 1;
}

/** Texte de relance prêt à envoyer (jamais envoyé par l'agent). Seuls les faits de la facture y figurent. */
export function reminderDraft(input: { clientName: string; number: string | null; amountCents: number; dueDate: string; daysLate: number }): string {
  const ref = input.number ? `la facture ${input.number}` : "notre facture";
  const facts = `${ref} d'un montant de ${euros(input.amountCents)}, arrivée à échéance le ${frDate(input.dueDate)}`;
  const level = reminderLevel(input.daysLate);
  if (level === 1) return `Bonjour,\n\nSauf erreur de notre part, ${facts}, ne nous est pas encore parvenue. Il s'agit peut-être d'un simple oubli : pourriez-vous procéder au règlement dès que possible ?\n\nSi le paiement est déjà parti, merci de ne pas tenir compte de ce message.\n\nBien cordialement,`;
  if (level === 2) return `Bonjour,\n\nMalgré notre précédent rappel, ${facts}, reste impayée à ce jour (${input.daysLate} jours de retard). Merci de procéder au règlement sous 8 jours ou de nous indiquer la date prévue de paiement.\n\nBien cordialement,`;
  return `Bonjour,\n\n${facts.charAt(0).toUpperCase()}${facts.slice(1)}, reste impayée depuis ${input.daysLate} jours malgré nos relances. Sans règlement sous 8 jours, nous serons contraints de suspendre nos prestations et d'engager une procédure de recouvrement.\n\nNous restons disponibles pour convenir d'un échéancier si besoin.\n\nBien cordialement,`;
}

export type BillingInput = {
  clientName: string; today: string;
  invoices: readonly BillingInvoice[];
  /** Somme des tarifs mensuels des services actifs (centimes) ; 0 = aucun service facturé au mois. */
  monthlyFeesCents: number;
};

export function evaluateBilling(input: BillingInput): { findings: BillingFinding[]; overdueCents: number; issuedThisMonthCents: number } {
  const findings: BillingFinding[] = [];
  const issued = input.invoices.filter((i) => (i.status === "unpaid" || i.status === "paid") && Number.isSafeInteger(i.total_cents) && i.total_cents > 0);
  let overdueCents = 0;
  for (const invoice of issued.filter((i) => i.status === "unpaid" && i.due_date && i.due_date < input.today).sort((a, b) => a.due_date!.localeCompare(b.due_date!))) {
    const daysLate = dayIndex(input.today) - dayIndex(invoice.due_date!);
    overdueCents += invoice.total_cents;
    const level = reminderLevel(daysLate);
    findings.push({
      key: `overdue:${invoice.qonto_id}`, code: "overdue", severity: level === 3 ? "high" : "medium",
      title: `Facture ${invoice.number ?? "sans numéro"} impayée depuis ${daysLate} jour${daysLate > 1 ? "s" : ""}`,
      detail: `${input.clientName} : ${euros(invoice.total_cents)}, échéance le ${frDate(invoice.due_date!)}.`,
      fix: level === 1 ? "Envoyer le rappel courtois proposé." : level === 2 ? "Envoyer la relance proposée et appeler le client." : "Envoyer la dernière relance proposée et décider d'une suspension des prestations.",
      draft: reminderDraft({ clientName: input.clientName, number: invoice.number, amountCents: invoice.total_cents, dueDate: invoice.due_date!, daysLate }),
    });
  }
  const month = input.today.slice(0, 7);
  const issuedThisMonthCents = issued.filter((i) => i.issue_date?.startsWith(month)).reduce((s, i) => s + i.total_cents, 0);
  if (input.monthlyFeesCents > 0 && Number(input.today.slice(8, 10)) >= INVOICE_MISSING_FROM_DAY && issuedThisMonthCents === 0)
    findings.push({ key: `missing:${month}`, code: "invoice_missing", severity: "medium", title: `Facture de ${month.split("-").reverse().join("/")} non émise`,
      detail: `${input.clientName} a des services actifs à ${euros(input.monthlyFeesCents)} par mois, et aucune facture de ce mois n'apparaît dans Qonto.`,
      fix: "Émettre la facture du mois dans Qonto (ou corriger le tarif mensuel des services s'il a changé).", draft: null });
  return { findings, overdueCents, issuedThisMonthCents };
}

export const billingFingerprint = (clientId: string, key: string) => `billing:${clientId}:${key}`.slice(0, 200);
