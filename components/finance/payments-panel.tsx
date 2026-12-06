// Paiements clients lus dans Qonto (lecture seule) : qui est à jour, combien est dû et depuis combien de jours.
import Link from "next/link";
import { Badge, Panel } from "@/components/ui/primitives";
import { syncQontoNow, linkQontoClient } from "@/app/(cockpit)/finance/actions";
import { paymentDetail, paymentStateLabel, parisDay, daysBetween, type ClientPaymentSummary } from "@/lib/finance/qonto-payments";
import { qontoErrorLabel, type PaymentsOverview } from "@/lib/finance/qonto";
import { euro } from "@/lib/finance/data";

const input = "min-h-10 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground";
const statusLabels: Record<string, string> = { unpaid: "Non payée", paid: "Payée", canceled: "Annulée", draft: "Brouillon" };
const tone = (s: ClientPaymentSummary["state"]) => s === "ok" ? "green" as const : s === "late" ? "amber" as const : "neutral" as const;
const frDay = (d: string | null) => d ? d.split("-").reverse().join("/") : "—";
const frTime = (d: string | null) => d ? new Date(d).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" }) : "jamais";

export function PaymentsPanel({ overview, clients, clientId }: { overview: PaymentsOverview; clients: { id: string; name: string }[]; clientId: string }) {
  const today = parisDay(new Date());
  const names = new Map(clients.map((c) => [c.id, c.name]));
  const rows = [...overview.byClient].map(([id, summary]) => ({ id, name: names.get(id) ?? "Client supprimé", summary }))
    .sort((a, b) => b.summary.overdueCents - a.summary.overdueCents || b.summary.dueCents - a.summary.dueCents || a.name.localeCompare(b.name, "fr"));
  const late = rows.filter((r) => r.summary.state === "late");
  const unlinked = overview.links.filter((l) => !l.client_id && l.source === "auto");
  const selected = clientId ? overview.invoicesByClient.get(clientId) ?? [] : [];
  const error = qontoErrorLabel(overview.sync?.last_error ?? null);

  return <Panel className="mb-6 p-5">
    <div id="paiements" className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">Paiements clients (Qonto)</h2>
      {overview.configured && overview.available && <form action={syncQontoNow}><button className="min-h-10 rounded-lg border border-border px-4 text-sm">Synchroniser maintenant</button></form>}
    </div>
    <p className="mt-1 text-sm text-muted">Lecture seule des factures émises dans Qonto : l’application ne crée, ne modifie ni ne paie rien sur le compte. Synchro automatique toutes les 2 h et avant l’audit de midi.</p>
    {!overview.available ? <p role="alert" className="mt-4 text-sm text-warning">Suivi indisponible : appliquer d’abord la migration finance_qonto_payments sur Supabase.</p>
    : !overview.configured ? <p role="alert" className="mt-4 text-sm text-warning">Qonto n’est pas encore relié : ajouter QONTO_API_LOGIN et QONTO_API_SECRET_KEY dans les variables d’environnement Vercel (Qonto → Intégrations et partenariats → Clé API).</p>
    : <>
      <p className="mt-3 text-xs text-muted">Dernière synchro réussie : {frTime(overview.sync?.last_success_at ?? null)} · {overview.sync?.invoices_count ?? 0} factures lues{error ? "" : "."}</p>
      {error && <p role="alert" className="mt-2 text-sm text-warning">Dernier essai en échec : {error}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Badge tone={late.length ? "amber" : "green"}>{late.length ? `${late.length} client${late.length > 1 ? "s" : ""} en retard` : "Aucun retard"}</Badge>
        <Badge>{euro(rows.reduce((t, r) => t + r.summary.dueCents, 0))} à encaisser</Badge>
        {late.length > 0 && <Badge tone="amber">{euro(late.reduce((t, r) => t + r.summary.overdueCents, 0))} échus</Badge>}
      </div>
      {rows.length ? <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[560px] text-sm">
        <thead><tr className="text-left text-xs text-muted"><th className="py-2 pr-3 font-normal">Client</th><th className="py-2 pr-3 font-normal">État</th><th className="py-2 pr-3 font-normal">Reste dû</th><th className="py-2 pr-3 font-normal">Retard</th><th className="py-2 font-normal">Dernier paiement</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className="border-t border-border">
          <td className="py-2 pr-3"><Link className="text-accent underline" href={`/finance?client=${r.id}#paiements`}>{r.name}</Link></td>
          <td className="py-2 pr-3"><Badge tone={tone(r.summary.state)}>{paymentStateLabel[r.summary.state]}</Badge></td>
          <td className="py-2 pr-3 tabular-nums">{euro(r.summary.dueCents)}</td>
          <td className="py-2 pr-3 tabular-nums">{r.summary.state === "late" ? `${r.summary.maxDaysLate} j (${euro(r.summary.overdueCents)})` : "—"}</td>
          <td className="py-2 tabular-nums">{r.summary.lastPaidAt ? frTime(r.summary.lastPaidAt).split(" ")[0] : "—"}</td>
        </tr>)}</tbody></table></div>
      : <p className="mt-4 text-sm text-muted">Aucune facture Qonto rattachée à un client pour l’instant.</p>}

      {clientId && <div className="mt-6">
        <h3 className="font-semibold">Factures Qonto de {names.get(clientId) ?? "ce client"}</h3>
        {overview.byClient.get(clientId) && <p className="mt-1 text-sm">{paymentDetail(overview.byClient.get(clientId) as ClientPaymentSummary)}</p>}
        {selected.length ? <ul className="mt-3 space-y-2">{[...selected].reverse().map((inv) => {
          const lateDays = inv.status === "unpaid" && inv.due_date && inv.due_date < today ? daysBetween(inv.due_date, today) : 0;
          return <li key={inv.qonto_id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border p-3 text-sm">
            <span>{inv.number ?? "Sans numéro"} · émise le {frDay(inv.issue_date)} · échéance {frDay(inv.due_date)}</span>
            <span className="flex items-center gap-2 tabular-nums">{euro(inv.total_cents)} <Badge tone={inv.status === "paid" ? "green" : lateDays ? "amber" : "neutral"}>{lateDays ? `En retard de ${lateDays} j` : statusLabels[inv.status]}</Badge></span>
          </li>;
        })}</ul> : <p className="mt-2 text-sm text-muted">Aucune facture Qonto rattachée. Vérifiez le rapprochement ci-dessous.</p>}
      </div>}

      <details className="mt-6 rounded-xl border border-border p-4" open={unlinked.length > 0}>
        <summary className="cursor-pointer font-semibold text-accent">Rapprochement clients Qonto ↔ CODE-V OS{unlinked.length ? ` (${unlinked.length} à relier)` : ""}</summary>
        <p className="mt-2 text-xs text-muted">Relié automatiquement quand un seul client porte le même nom ou le même e-mail. Un choix manuel n’est jamais écrasé.</p>
        <div className="mt-3 space-y-2">{overview.links.map((l) => <form key={l.qonto_client_id} action={linkQontoClient} className="flex flex-wrap items-center gap-2 text-sm">
          <input type="hidden" name="qonto_client_id" value={l.qonto_client_id} />
          <span className="min-w-[180px] flex-1">{l.qonto_client_name ?? "Client Qonto sans nom"} <span className="text-xs text-muted">({l.source === "manual" ? "manuel" : "auto"})</span></span>
          <select name="client_id" defaultValue={l.client_id ?? (l.source === "manual" ? "none" : "")} className={input} aria-label={`Client CODE-V OS pour ${l.qonto_client_name ?? "ce client Qonto"}`}>
            <option value="" disabled>Non relié</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            <option value="none">Pas un client suivi</option>
            <option value="auto">Rapprochement automatique</option>
          </select>
          <button className="min-h-10 rounded-lg border border-border px-3 text-sm">Enregistrer</button>
        </form>)}</div>
        {!overview.links.length && <p className="mt-2 text-sm text-muted">Aucun client Qonto lu pour l’instant.</p>}
      </details>
    </>}
  </Panel>;
}
