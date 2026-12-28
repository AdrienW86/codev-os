// Devis et factures Qonto depuis CODE-V OS : brouillon créé dans Qonto, relu puis validé et envoyé d'un clic.
import { Badge, Panel } from "@/components/ui/primitives";
import { createBillingDraft, deleteBillingDoc, retryBillingDoc, saveBillingSettings, validateBillingDoc } from "@/app/(cockpit)/finance/actions";
import { euro, contractTotalCents } from "@/lib/finance/data";
import type { QontoBillingSettings } from "@/lib/finance/qonto-billing-model";
import type { FinanceContractRow, FinanceQontoDocumentRow } from "@/lib/supabase/finance.types";

const input = "mt-1.5 block min-h-10 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground";
const label = "block text-xs text-muted";
const primary = "min-h-10 rounded-lg bg-accent-strong px-4 text-sm font-medium text-accent-foreground";
const secondary = "min-h-10 rounded-lg border border-border px-3 text-sm";
const frDay = (d: string | null) => d ? d.split("-").reverse().join("/") : "—";
const statusLabel: Record<FinanceQontoDocumentRow["status"], string> = { pending: "Création en cours", draft: "Brouillon à valider", sent: "Validé et envoyé", failed: "Refusé par Qonto", deleted: "Supprimé" };
const percent = (rate: string) => String(Math.round(Number(rate) * 10000) / 100).replace(".", ",");

export function BillingSettingsPanel({ settings, configured }: { settings: QontoBillingSettings | null; configured: boolean }) {
  if (!settings) return <Panel className="mb-6 p-5"><p role="alert" className="text-sm text-warning">Facturation Qonto indisponible : appliquer d’abord la migration finance_qonto_documents sur Supabase.</p></Panel>;
  return <Panel className="mb-6 p-5">
    <details open={!settings.writes_enabled}>
      <summary className="cursor-pointer text-lg font-semibold">Réglages des devis et factures Qonto <Badge tone={settings.writes_enabled ? "green" : "neutral"}>{settings.writes_enabled ? "Écritures actives" : "Écritures coupées"}</Badge></summary>
      <p className="mt-2 text-sm text-muted">CODE-V OS crée uniquement des brouillons dans Qonto. Rien ne part chez un client sans ton clic « Valider et envoyer ». Aucun virement, jamais.{!configured && " Qonto n’est pas encore relié (variables Vercel manquantes)."}</p>
      <form action={saveBillingSettings} className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="writes_enabled" defaultChecked={settings.writes_enabled} /> Autoriser CODE-V OS à créer des brouillons et à envoyer ce que je valide</label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="monthly_drafts" defaultChecked={settings.monthly_drafts} /> Préparer chaque 1er du mois la facture brouillon de chaque client (contrats mensuels actifs)</label>
        <label className={label}>TVA (%)<input name="vat_percent" required inputMode="decimal" defaultValue={percent(settings.vat_rate)} className={input} /></label>
        <label className={label}>Mention si TVA à 0 % (ex. TVA non applicable, art. 293 B du CGI)<input name="vat_exemption_reason" maxLength={300} defaultValue={settings.vat_exemption_reason ?? ""} className={input} /></label>
        <label className={label}>Délai de paiement (jours)<input name="payment_days" required inputMode="numeric" defaultValue={settings.payment_days} className={input} /></label>
        <label className={label}>Validité des devis (jours)<input name="quote_validity_days" required inputMode="numeric" defaultValue={settings.quote_validity_days} className={input} /></label>
        <label className={label + " sm:col-span-2"}>Conditions de paiement (sur chaque document)<textarea name="terms_and_conditions" required rows={2} maxLength={3000} defaultValue={settings.terms_and_conditions} className={input} /></label>
        <div><button className={primary}>Enregistrer les réglages</button></div>
      </form>
    </details>
  </Panel>;
}

export function ClientBillingPanel({ clientId, clientName, contracts, documents, settings }: { clientId: string; clientName: string; contracts: FinanceContractRow[]; documents: FinanceQontoDocumentRow[] | null; settings: QontoBillingSettings | null }) {
  const active = contracts.filter((c) => c.status === "active");
  return <Panel className="mb-6 p-5">
    <h2 id="facturation" className="text-lg font-semibold">Devis et factures de {clientName}</h2>
    {documents === null ? <p role="alert" className="mt-3 text-sm text-warning">Appliquer d’abord la migration finance_qonto_documents.</p> : <>
      {documents.length ? <ul className="mt-4 space-y-3">{documents.map((doc) => <li key={doc.id} className="rounded-xl border border-border p-3 text-sm" data-billing-doc={doc.status}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium">{doc.kind === "quote" ? "Devis" : "Facture"} {doc.number ?? ""} · {doc.title}</span>
          <span className="flex items-center gap-2 tabular-nums">{euro(doc.total_ht_cents)} HT <Badge tone={doc.status === "sent" ? "green" : doc.status === "failed" ? "amber" : "neutral"}>{statusLabel[doc.status]}</Badge></span>
        </div>
        <p className="mt-1 text-xs text-muted">Créé le {frDay(doc.issue_date)}{doc.due_date ? ` · ${doc.kind === "quote" ? "valable jusqu’au" : "échéance"} ${frDay(doc.due_date)}` : ""}{doc.source === "monthly" ? " · facture du mois préparée automatiquement" : ""} · {doc.lines.length} ligne{doc.lines.length > 1 ? "s" : ""}</p>
        {doc.error && <p role="alert" className="mt-1 text-xs text-warning">{doc.error}</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          {doc.status === "draft" && <form action={validateBillingDoc}><input type="hidden" name="id" value={doc.id} /><input type="hidden" name="client_id" value={clientId} /><button className={primary}>{doc.kind === "invoice" ? "Valider et envoyer la facture" : "Envoyer le devis"}</button></form>}
          {(doc.status === "failed" || doc.status === "pending") && <form action={retryBillingDoc}><input type="hidden" name="id" value={doc.id} /><input type="hidden" name="client_id" value={clientId} /><button className={secondary}>Réessayer</button></form>}
          {doc.status !== "sent" && <form action={deleteBillingDoc}><input type="hidden" name="id" value={doc.id} /><input type="hidden" name="client_id" value={clientId} /><button className="min-h-10 px-2 text-xs text-muted underline">Supprimer le brouillon</button></form>}
        </div>
        {doc.status === "draft" && <p className="mt-1 text-xs text-muted">Relis le brouillon dans Qonto si besoin. Une facture validée reçoit son numéro définitif et ne se supprime plus (seulement annulable dans Qonto).</p>}
      </li>)}</ul> : <p className="mt-3 text-sm text-muted">Aucun devis ni facture créé depuis CODE-V OS pour ce client.</p>}

      {settings?.writes_enabled ? <details className="mt-5 rounded-xl border border-border p-4">
        <summary className="cursor-pointer font-semibold text-accent">+ Préparer un devis ou une facture</summary>
        <form action={createBillingDraft} className="mt-4 grid gap-3 sm:grid-cols-2">
          <input type="hidden" name="client_id" value={clientId} />
          <label className={label}>Document<select name="kind" defaultValue="invoice" className={input}><option value="invoice">Facture</option><option value="quote">Devis</option></select></label>
          <label className={label}>Intitulé (en tête du document)<input name="title" maxLength={200} placeholder="Prestations de décembre 2026" className={input} /></label>
          {active.length > 0 && <fieldset className="sm:col-span-2"><legend className={label}>Prestations du contrat à reprendre</legend>
            {active.map((c) => <label key={c.id} className="mt-1 flex items-center gap-2 text-sm"><input type="checkbox" name="contract_id" value={c.id} /> {c.name} · {euro(contractTotalCents(c.unit_price_cents, c.quantity))} HT</label>)}
          </fieldset>}
          <label className={label}>Ligne libre : intitulé<input name="line_title" maxLength={120} className={input} /></label>
          <label className={label}>Prix unitaire HT (€)<input name="line_price" inputMode="decimal" placeholder="300,00" className={input} /></label>
          <label className={label}>Quantité<input name="line_quantity" inputMode="decimal" defaultValue="1" className={input} /></label>
          <label className={label}>Description<input name="line_description" maxLength={2000} className={input} /></label>
          <p className="text-xs text-muted sm:col-span-2">Le document est créé en brouillon dans Qonto (TVA {settings ? percent(settings.vat_rate) : "—"} %). Il n’est envoyé au client qu’après ta validation.</p>
          <div><button className={primary}>Créer le brouillon dans Qonto</button></div>
        </form>
      </details> : <p className="mt-4 text-sm text-muted">Pour préparer des devis et factures d’ici, active les écritures Qonto dans les réglages ci-dessus.</p>}
    </>}
  </Panel>;
}
