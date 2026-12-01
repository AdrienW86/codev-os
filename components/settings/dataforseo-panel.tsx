import { Panel } from "@/components/ui/primitives";
import { StatusBadge } from "@/components/ui/status-badge";
import { InlineNotice } from "@/components/ui/states";
import { MutationForm } from "@/components/ui/mutation-form";
import { saveDataForSeoCapAction } from "@/app/(cockpit)/settings/dataforseo-actions";
import type { DataForSeoBudget } from "@/lib/dataforseo/budget";

const usd = (value: number) => value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " $";
const agentLabels: Record<string, string> = { seo: "Agent SEO (concurrence locale, carte de positions)", "competitor-watch": "Agent Veille concurrence" };

/**
 * DataForSEO (Paramètres → Connexions) : dépense du mois par agent et par client, plafond mensuel commun.
 * budget : null = migration non appliquée, "unavailable" = illisible. Aucune valeur secrète n'est lue ni affichée.
 */
export function DataForSeoPanel({ configured, budget, clientNames }: { configured: boolean; budget: DataForSeoBudget | null | "unavailable"; clientNames: Record<string, string> }) {
  const reached = budget && budget !== "unavailable" && budget.spent >= budget.cap;
  return (
    <Panel className="p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold">DataForSEO</h2>
          <p className="mt-1 text-sm text-muted">Positions Google Maps et Google des clients et de leurs concurrents. Chaque lot d’appels vérifie d’abord qu’il tient dans le plafond du mois ; au-delà, rien n’est lancé jusqu’au mois suivant.</p>
        </div>
        <StatusBadge label={!configured ? "Non configuré" : reached ? "Plafond atteint" : "Actif"} tone={!configured ? "neutral" : reached ? "amber" : "green"} />
      </div>
      {!configured && <div className="mt-4"><InlineNotice tone="amber">Variables DATAFORSEO_LOGIN et DATAFORSEO_PASSWORD absentes (Vercel → Settings → Environment Variables).</InlineNotice></div>}
      {budget === null ? (
        <p className="mt-4 text-sm text-warning">Suivi des dépenses non installé : appliquez la migration 20261231000000_dataforseo_budget. En attendant, aucun plafond n’est appliqué.</p>
      ) : budget === "unavailable" ? (
        <p className="mt-4 text-sm text-warning">Dépense illisible pour le moment : les appels DataForSEO sont suspendus tant qu’elle n’est pas lisible.</p>
      ) : (
        <>
          <p className="mt-4 text-sm">
            <span className="font-semibold">{usd(budget.spent)}</span> dépensés ce mois ({budget.tasks.toLocaleString("fr-FR")} recherches) sur un plafond de <span className="font-semibold">{usd(budget.cap)}</span>{budget.capIsDefault ? " (plafond par défaut)" : ""}.
          </p>
          {reached && <div className="mt-3"><InlineNotice tone="amber">Plafond atteint : les relevés DataForSEO reprendront le 1er du mois, ou dès que le plafond est relevé.</InlineNotice></div>}
          {budget.spent > 0 && (
            <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
              <div><h3 className="text-xs font-semibold uppercase text-muted">Par agent</h3>
                <ul className="mt-1 space-y-1">{Object.entries(budget.byAgent).sort((a, b) => b[1] - a[1]).map(([agent, value]) => <li key={agent} className="flex justify-between gap-3"><span>{agentLabels[agent] ?? agent}</span><span className="tabular-nums">{usd(value)}</span></li>)}</ul>
              </div>
              <div><h3 className="text-xs font-semibold uppercase text-muted">Par client</h3>
                <ul className="mt-1 space-y-1">{Object.entries(budget.byClient).sort((a, b) => b[1] - a[1]).map(([client, value]) => <li key={client} className="flex justify-between gap-3"><span>{client === "none" ? "Sans client" : clientNames[client] ?? "Client supprimé"}</span><span className="tabular-nums">{usd(value)}</span></li>)}</ul>
              </div>
            </div>
          )}
          <MutationForm action={saveDataForSeoCapAction} label="Enregistrer le plafond" className="mt-4 flex flex-wrap items-end gap-3">
            <label className="text-sm">Plafond mensuel ($)
              <input name="monthly_cap_usd" inputMode="decimal" defaultValue={String(budget.cap)} className="ml-2 w-24 rounded-md border border-border bg-background px-2 py-1" />
            </label>
          </MutationForm>
        </>
      )}
    </Panel>
  );
}
