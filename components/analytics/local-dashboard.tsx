import Link from "next/link";
import type { ReactNode } from "react";
import { Panel } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import type { LocalDashboard } from "@/lib/local-geogrid/dashboard";
import { geogridCenterLabel, geogridTone, type GeogridSnapshot } from "@/lib/local-geogrid/model";
import { sourceLabels } from "@/lib/local-competition/model";
import { CompetitorMapSection } from "./competitor-map";
import { CompetitorStrategySection } from "./competitor-strategy";
import { GeogridSummaryText } from "./geogrid-summary";
import { StreetMap } from "./street-map";

const toneClass = { top: "bg-success text-accent-foreground", mid: "bg-warning text-accent-foreground", low: "bg-danger text-accent-foreground", none: "bg-border-strong text-surface", unknown: "bg-surface-sunken text-muted" } as const;
const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(new Date(iso));
const fr = (value: number, digits = 1) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: digits }).format(value);

function PlainFrame({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}

export function GeogridCard({ grid, plain = false, clientName }: { grid: GeogridSnapshot; plain?: boolean; clientName?: string }) {
  const failed = new Set(grid.failed), measured = grid.cells.length - grid.failed.length;
  const Frame = plain ? PlainFrame : Panel;
  return (
    <Frame className={plain ? "" : "p-5"}>
      <h3 className="text-sm font-semibold">« {grid.keyword} »</h3>
      <p className="mt-1 text-xs text-muted">Relevé du {day(grid.checkedAt)} · {grid.size} × {grid.size} points sur {fr((grid.size - 1) * grid.spacingKm)} km{grid.center.origin === "listing" ? "" : ` · ${geogridCenterLabel(grid.center)}`}</p>
      <GeogridSummaryText grid={grid} clientName={clientName} />
      <div className="mt-3">
        <StreetMap grid={grid} ariaLabel={`Dans le top 3 sur ${grid.top3} points sur ${measured}`} dot={(i) => {
          const rank = grid.cells[i], tone = geogridTone(rank, failed.has(i));
          return { small: tone === "none" || tone === "unknown", className: tone === "none" ? "bg-foreground/50" : tone === "unknown" ? "bg-surface/80 text-muted ring-1 ring-muted" : toneClass[tone], label: tone === "unknown" ? "?" : rank ?? "", title: tone === "unknown" ? "Google n'a affiché aucune fiche depuis ce point" : rank === null ? "Absent des 20 premiers depuis ce point" : `${rank === 1 ? "1er" : `${rank}e`} depuis ce point` };
        }} />
      </div>
      <p className="mt-2 text-xs text-muted">Chaque rond = une recherche faite depuis cet endroit. Vert = dans les 3 premiers, orange = 4e à 10e, rouge = 11e à 20e, petit point plein = absent des 20 premiers, petit « ? » = Google n&apos;a affiché aucune fiche depuis ce point. Le chiffre est la place de {clientName?.trim() || "le client"} dans les résultats.{grid.center.origin === "listing" ? " Le cercle bleu marque la fiche." : ""}</p>
      <dl className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
        <div><dt className="text-muted">Dans les 3 premiers</dt><dd className="text-base font-semibold">{grid.top3}/{measured}</dd></div>
        <div><dt className="text-muted">Visible (top 20)</dt><dd className="text-base font-semibold">{grid.found}/{measured}</dd></div>
        <div><dt className="text-muted">Place moyenne si visible</dt><dd className="text-base font-semibold">{grid.average === null ? "—" : fr(grid.average)}</dd></div>
      </dl>
    </Frame>
  );
}

export function LocalDashboardView({ state, clients, current }: { state: LocalDashboard; clients: { id: string; name: string; href: string }[]; current: string }) {
  const clientName = clients.find((client) => client.id === current)?.name;
  return (
    <div className="space-y-6">
      <nav aria-label="Client" className="flex flex-wrap gap-2">
        {clients.map((client) => <Link key={client.id} href={client.href} aria-current={client.id === current ? "page" : undefined}
          className={`rounded-full border px-3 py-1 text-sm ${client.id === current ? "border-accent bg-accent/10 text-accent" : "border-border text-muted hover:text-foreground"}`}>{client.name}</Link>)}
      </nav>
      <CompetitorStrategySection report={state.strategy} clientName={clientName} />
      {state.profile && (
        <section id="fiche-google" className="scroll-mt-24">
          <h2 className="mb-3 text-lg font-semibold">Fiche Google</h2>
          {state.profile.facts.length ? (
            <Panel className="p-5">
              <ul className="space-y-1 text-sm">{state.profile.facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>
              {state.profile.at && <p className="mt-3 text-xs text-muted">Relevé du {day(state.profile.at)}.</p>}
            </Panel>
          ) : (
            <EmptyState icon="analytics" compact title="Fiche Google pas encore relevée" description="Connectez la fiche Google du client dans Publications, puis lancez « Relever la fiche Google »." />
          )}
        </section>
      )}
      {state.grids.length ? (
        <section id="carte-positions" className="scroll-mt-24">
          <h2 className="mb-3 text-lg font-semibold">Carte de positions Google Maps</h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{state.grids.map((grid) => <GeogridCard key={grid.keyword} grid={grid} clientName={clientName} />)}</div>
        </section>
      ) : (
        <div id="carte-positions" className="scroll-mt-24"><EmptyState icon="analytics" compact title="Aucune carte de positions"
          description={state.dataforseo ? "La première carte arrive après le relevé de concurrence locale DataForSEO (une recherche par passage du planificateur)." : "Ajoutez DATAFORSEO_LOGIN et DATAFORSEO_PASSWORD dans Vercel pour activer la carte de positions Google Maps."} /></div>
      )}
      <CompetitorMapSection grids={state.grids} located={state.located} clientName={clientName} clientHref={`/analytics?source=competition&client=${current}#positions`} pdfHref={`/api/analytics/competitor-map/pdf?client=${current}`} />
      <section id="concurrence-locale" className="scroll-mt-24">
        <h2 className="mb-3 text-lg font-semibold">Concurrence locale</h2>
        {state.competition.length ? (
          <div className="grid gap-4 md:grid-cols-2">
            {state.competition.map((row) => (
              <Panel key={row.source} className="p-5">
                <h3 className="text-sm font-semibold">« {row.keyword} »</h3>
                <p className="mt-1 text-xs text-muted">{sourceLabels[row.source]} · relevé du {day(row.checkedAt)}</p>
                <p className="mt-1 text-xs text-muted">Une seule recherche, faite depuis l&apos;adresse de la fiche ce jour-là. Les cartes ci-dessus montrent la même recherche depuis 49 endroits de la zone ; la place peut changer d&apos;un relevé à l&apos;autre.</p>
                <p className="mt-3 text-2xl font-semibold">{row.rank !== null ? `${row.rank}${row.rank === 1 ? "re" : "e"} place depuis la fiche` : `Absente des ${row.depth} premiers`}</p>
                <p className="mt-1 text-sm text-muted">
                  Fiche : {row.client?.rating != null ? `${fr(row.client.rating)}/5` : "note non communiquée"}{row.client?.reviews != null ? ` · ${row.client.reviews} avis` : ""}
                  {row.medianReviews !== null || row.medianRating !== null ? ` — médiane des concurrents : ${row.medianRating !== null ? `${fr(row.medianRating)}/5` : "—"}${row.medianReviews !== null ? ` · ${fr(row.medianReviews, 0)} avis` : ""}` : ""}
                </p>
                {row.competitors.length ? (
                  <ul className="mt-3 space-y-1 text-sm">
                    {[...row.competitors.map((c) => ({ ...c, mine: false })), ...(row.rank !== null ? [{ rank: row.rank, name: clientName ?? "Le client", rating: row.client?.rating ?? null, reviews: row.client?.reviews ?? null, mine: true }] : [])]
                      .sort((a, b) => a.rank - b.rank)
                      .map((c) => <li key={`${c.rank}-${c.name}`} className={`flex justify-between gap-3 ${c.mine ? "font-semibold text-accent" : ""}`}><span className="truncate">{c.rank}<sup>{c.rank === 1 ? "er" : "e"}</sup> · {c.name}</span><span className="shrink-0 text-muted">{c.rating !== null ? `${fr(c.rating)}/5` : "—"}{c.reviews !== null ? ` · ${c.reviews} avis` : ""}</span></li>)}
                  </ul>
                ) : null}
              </Panel>
            ))}
          </div>
        ) : (
          <EmptyState icon="analytics" compact title="Concurrence locale pas encore relevée"
            description={state.places || state.dataforseo ? "Le relevé hebdomadaire « métier ville » arrive au prochain passage de l’Agent SEO (client avec métier et ville renseignés)." : "Ajoutez GOOGLE_PLACES_API_KEY (gratuit) ou les identifiants DataForSEO dans Vercel pour activer le relevé."} />
        )}
      </section>
    </div>
  );
}
