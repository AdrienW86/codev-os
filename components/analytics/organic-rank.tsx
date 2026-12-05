import Link from "next/link";
import { Panel } from "@/components/ui/primitives";
import { EmptyState, InlineNotice } from "@/components/ui/states";
import { MutationForm } from "@/components/ui/mutation-form";
import { saveRankTrackingAction } from "@/app/(cockpit)/analytics/rank-actions";
import type { RankDashboard } from "@/lib/organic-rank/dashboard";

const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(new Date(iso));
const place = (rank: number | null) => (rank === null ? "20+" : `${rank}`);

function Trend({ rank, previous }: { rank: number | null; previous: number | null }) {
  if (previous === null) return <span className="text-muted">—</span>;
  const now = rank ?? 21, before = previous;
  if (now === before) return <span className="text-muted">=</span>;
  return now < before ? <span className="text-success">▲ {before - now}</span> : <span className="text-danger">▼ {now - before}</span>;
}

/** Onglet « Positions Google » : réglage du suivi, positions des recherches suivies, AI Overview et AI Mode. */
export function OrganicRankView({ state, clients, current }: { state: RankDashboard; clients: { id: string; name: string; href: string }[]; current: string }) {
  const latest = state.history[0] ?? null;
  // Évolution sur les relevés enregistrés (du plus ancien au plus récent), par recherche.
  const series = (keyword: string) => [...state.history].reverse().map((snap) => snap.rows.find((row) => row.keyword === keyword)).map((row) => (row && !row.failed ? place(row.rank) : "·"));
  return (
    <div className="space-y-6">
      <nav aria-label="Client" className="flex flex-wrap gap-2">
        {clients.map((client) => <Link key={client.id} href={client.href} aria-current={client.id === current ? "page" : undefined}
          className={`rounded-full border px-3 py-1 text-sm ${client.id === current ? "border-accent bg-accent/10 text-accent" : "border-border text-muted hover:text-foreground"}`}>{client.name}</Link>)}
      </nav>

      {!state.dataforseo && <InlineNotice tone="amber">Variables DATAFORSEO_LOGIN et DATAFORSEO_PASSWORD absentes (Vercel → Settings → Environment Variables) : aucun relevé possible.</InlineNotice>}

      <Panel className="p-5">
        <h2 className="text-base font-semibold">Suivi des positions de ce client</h2>
        {!state.installed ? (
          <p className="mt-2 text-sm text-warning">Module non installé : appliquez la migration 20261231100000_rank_tracking.</p>
        ) : (
          <MutationForm action={saveRankTrackingAction} fields={{ client_id: current }} label="Enregistrer" className="mt-3 space-y-3">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={state.settings.enabled} /> Suivre les positions Google de ce client (chaque semaine ; AI Mode une fois par mois)</label>
            <label className="block text-sm">Recherches suivies, une par ligne (10 au plus). Laissez vide pour les choisir automatiquement : métier et ville, puis les recherches Search Console les plus vues.
              <textarea name="keywords" rows={4} defaultValue={state.settings.keywords.join("\n")} className="mt-1 block w-full rounded-md border border-border bg-background px-2 py-1" />
            </label>
            <p className="text-xs text-muted">Coût indicatif : environ 0,04 $ par client et par semaine, plus AI Mode une fois par mois. Tout reste dans le plafond DataForSEO (Paramètres → Connexions).</p>
          </MutationForm>
        )}
      </Panel>

      <section id="positions-google" className="scroll-mt-24">
        <h2 className="mb-3 text-lg font-semibold">Positions Google</h2>
        {latest ? (
          <Panel className="overflow-x-auto p-5">
            <p className="mb-3 text-xs text-muted">Relevé du {day(latest.checkedAt)} · {latest.domain ?? "site non renseigné"} · 20 premiers résultats Google, France, ordinateur.</p>
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead className="text-xs text-muted"><tr><th className="py-2 pr-3 font-medium">Recherche</th><th className="py-2 pr-3 font-medium">Position</th><th className="py-2 pr-3 font-medium">Évolution</th><th className="py-2 pr-3 font-medium">AI Overview</th><th className="py-2 font-medium">Historique</th></tr></thead>
              <tbody>
                {latest.rows.map((row) => (
                  <tr key={row.keyword} className="border-t border-border">
                    <td className="py-2 pr-3">{row.keyword}</td>
                    <td className="py-2 pr-3 font-semibold tabular-nums">{row.failed ? <span className="text-muted">non relevé</span> : place(row.rank)}</td>
                    <td className="py-2 pr-3 tabular-nums">{row.failed ? "—" : <Trend rank={row.rank} previous={row.previous} />}</td>
                    <td className="py-2 pr-3">{!row.aiOverview ? "—" : !row.aiOverview.present ? <span className="text-muted">aucun</span> : row.aiOverview.cited ? <span className="text-success">site cité</span> : <span className="text-warning">non cité</span>}</td>
                    <td className="py-2 font-mono text-xs text-muted">{series(row.keyword).join(" → ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-xs text-muted">« 20+ » = au-delà de la 20e place. Un recul net (sortie du top 10 ou 5 places perdues) ouvre une alerte avec une action proposée.</p>
          </Panel>
        ) : (
          <EmptyState icon="analytics" compact title="Aucun relevé de positions" description={state.settings.enabled ? "Le premier relevé arrive au prochain passage de l’Agent SEO (un client par passage)." : "Activez le suivi ci-dessus pour relever les positions Google de ce client."} />
        )}
      </section>

      <section id="ai-mode" className="scroll-mt-24">
        <h2 className="mb-3 text-lg font-semibold">Google AI Mode</h2>
        {state.aiMode ? (
          <div className="grid gap-4 md:grid-cols-3">
            {state.aiMode.rows.map((row) => (
              <Panel key={row.keyword} className="p-5">
                <h3 className="text-sm font-semibold">« {row.keyword} »</h3>
                <p className="mt-2 text-sm">{row.cited === null ? <span className="text-muted">Non relevé</span> : row.cited ? <span className="text-success">Site cité dans la réponse</span> : <span className="text-warning">Site non cité</span>}</p>
                {row.sources.length > 0 && <p className="mt-2 text-xs text-muted">Sources citées : {row.sources.join(", ")}</p>}
              </Panel>
            ))}
          </div>
        ) : (
          <EmptyState icon="analytics" compact title="Pas encore de relevé AI Mode" description="Une fois par mois, les 3 premières recherches suivies sont posées à Google AI Mode pour voir si le site est cité." />
        )}
        {state.aiMode && <p className="mt-3 text-xs text-muted">Relevé du {day(state.aiMode.checkedAt)}.</p>}
      </section>
    </div>
  );
}
