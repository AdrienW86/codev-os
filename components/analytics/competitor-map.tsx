import Link from "next/link";
import { Panel } from "@/components/ui/primitives";
import { advertiserStats, rivalStats, type GeogridSnapshot } from "@/lib/local-geogrid/model";
import { GeogridSummaryText } from "./geogrid-summary";
import { StreetMap } from "./street-map";

// Carte des concurrents du pack local : pour chaque point de la grille Google Maps, la fiche classée 1re (couleur de la
// case) et la position du client (chiffre dans la case) ; les épingles placent les concurrents à leur adresse. Tout vient
// du relevé de la grille, rien n'est estimé : un point non relevé reste « ? ».

/** 6 couleurs pour les concurrents les plus souvent 1ers ; les suivants partagent la teinte neutre. */
const SWATCH = ["bg-chart-1", "bg-chart-2", "bg-chart-3", "bg-chart-4", "bg-chart-5", "bg-chart-6"] as const;
const swatchOf = (i: number) => SWATCH[i] ?? "bg-chart-muted";
const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(new Date(iso));
const fr = (value: number, digits = 1) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: digits }).format(value);

export function CompetitorMap({ grid, clientName }: { grid: GeogridSnapshot; clientName?: string }) {
  if (!grid.rivals || !grid.podium) return null;
    const failed = new Set(grid.failed), measured = grid.cells.length - grid.failed.length;
  const stats = rivalStats(grid), ads = advertiserStats(grid);
  const clientFirst = grid.cells.filter((rank) => rank === 1).length;
  return (
    <Panel className="p-5">
      <h3 className="text-sm font-semibold">« {grid.keyword} »</h3>
      <GeogridSummaryText grid={grid} clientName={clientName} />
      <p className="mt-1 text-xs text-muted">
        {grid.size} × {grid.size} points sur {fr((grid.size - 1) * grid.spacingKm)} km{grid.center.origin === "competitors" ? " · centré sur les concurrents (fiche du client non localisée)" : " · centré sur la fiche du client"}
      </p>
      <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="w-full max-w-md">
          <StreetMap grid={grid} ariaLabel={`Fiche classée 1re sur chacun des ${measured} points relevés ; le client est 1er sur ${clientFirst} point(s).`}
            pins={grid.rivals.flatMap((rival, i) => (rival.lat === null || rival.lng === null ? [] : [{ lat: rival.lat, lng: rival.lng, label: String(i + 1), title: `Adresse de ${rival.name}` }]))}
            dot={(i) => {
              const leader = grid.podium![i]?.[0];
              if (failed.has(i)) return { className: "bg-surface-sunken text-muted", label: "?", title: "Point non relevé" };
              if (grid.cells[i] === 1) return { className: "bg-foreground text-background", label: "★", title: "Le client est 1er depuis ce point" };
              if (leader === undefined) return { small: true, className: "bg-foreground/50", label: "", title: "Aucun concurrent suivi en tête" };
              return { className: `${swatchOf(leader)} text-accent-foreground`, label: leader + 1, title: `${grid.rivals![leader]?.name ?? "Concurrent"} est 1er depuis ce point` };
            }} />
        </div>
        <div className="min-w-0">
          <ol className="space-y-2 text-sm">
            {stats.map((rival, i) => (
              <li key={`${i}-${rival.name}`} className="flex items-start gap-2">
                <span className={`mt-1 inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-[10px] font-bold text-accent-foreground ${swatchOf(i)}`}>{i + 1}</span>
                <span className="min-w-0">
                  <span className="font-medium">{rival.name}</span>
                  <span className="block text-xs text-muted">
                    {rival.first ? `1er sur ${rival.first} point${rival.first > 1 ? "s" : ""}` : "jamais 1er"} · top 3 sur {rival.top3}/{measured}
                    {rival.rating !== null ? ` · ${fr(rival.rating)}/5` : ""}{rival.reviews !== null ? ` · ${rival.reviews} avis` : ""}
                    {rival.distanceKm !== null ? ` · à ${fr(rival.distanceKm)} km du centre` : ""}{rival.domain ? ` · ${rival.domain}` : ""}
                  </span>
                </span>
              </li>
            ))}
          </ol>
          {!stats.length && <p className="text-sm text-muted">Aucun concurrent relevé dans le top 3 sur cette grille.</p>}
        </div>
      </div>
      <div className="mt-4 border-t border-border pt-4">
        <h4 className="text-sm font-semibold">Annonces Google Maps</h4>
        {ads.length ? (
          <ul className="mt-2 space-y-1 text-sm">
            {ads.map((ad) => <li key={`${ad.name}-${ad.domain}`} className="flex justify-between gap-3"><span className="truncate">{ad.name}{ad.domain ? <span className="text-muted"> · {ad.domain}</span> : null}</span><span className="shrink-0 text-muted">vue sur {ad.points}/{measured} points</span></li>)}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-muted">Aucune annonce Google Maps vue sur les {measured} points relevés.</p>
        )}
      </div>
      <p className="mt-4 text-xs text-muted">
        Chaque rond = une recherche faite depuis cet endroit ; sa couleur et son numéro donnent le concurrent classé 1er à cet endroit (gris = un autre concurrent), ★ = le client est 1er. Les étiquettes noires placent les concurrents à l’adresse de leur fiche{grid.center.origin === "listing" ? ", le cercle bleu marque la fiche du client" : ""}.
      </p>
    </Panel>
  );
}

export function CompetitorMapSection({ grids, located, clientHref, pdfHref, clientName }: { clientName?: string; grids: GeogridSnapshot[]; located: { query: string; checkedAt: string; found: { name: string } | null } | null; clientHref: string; pdfHref?: string }) {
  const mapped = grids.filter((grid) => grid.rivals && grid.podium);
  return (
    <section id="carte-concurrents" className="scroll-mt-24">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Carte des concurrents · pack local Google Maps</h2>
        {pdfHref && mapped.length > 0 && <a href={pdfHref} className="rounded-md border border-border px-3 py-1.5 text-sm text-accent hover:bg-surface-raised">Télécharger le PDF</a>}
      </div>
      <p className="mb-3 text-xs text-muted">
        Qui occupe le top 3 de Google Maps autour du client, point par point. Les annonces sur la recherche Google (hors Maps) sont dans{" "}
        <Link href={clientHref} className="text-accent hover:underline">Concurrence → Positions Google et annonces</Link>.
      </p>
      {located && !located.found && (
        <p className="mb-3 rounded-md border border-border bg-surface-sunken p-3 text-sm">
          Fiche Google du client introuvable sur Google Maps en cherchant « {located.query} » (le {day(located.checkedAt)}) : la grille reste centrée sur les concurrents. Vérifiez le nom et le site de la fiche ; nouvel essai automatique dans 30 jours.
        </p>
      )}
      {mapped.length ? (
        <div className="space-y-4">{mapped.map((grid) => <CompetitorMap key={grid.keyword} grid={grid} clientName={clientName} />)}</div>
      ) : (
        <p className="rounded-md border border-border p-4 text-sm text-muted">
          {grids.length ? "Les cartes actuelles ont été relevées avant le suivi des concurrents : la carte apparaîtra au prochain relevé hebdomadaire (ou via « Lancer » → Carte de positions Google Maps)." : "Aucune carte relevée pour ce client."}
        </p>
      )}
    </section>
  );
}
