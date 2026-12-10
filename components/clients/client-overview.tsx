import Link from "next/link";
import type { ReactNode } from "react";
import { TrafficChart } from "@/components/analytics/charts";
import { GeogridCard } from "@/components/analytics/local-dashboard";
import { Panel } from "@/components/ui/primitives";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { formatDate } from "@/lib/format-date";
import { publicationStatusLabel } from "@/lib/presentation/labels";
import { platformLabels } from "@/lib/publications/editor";
import { changePercent } from "@/lib/clients/overview-model";
import type { ClientOverview } from "@/lib/clients/overview";

// Vue d'ensemble d'une fiche client : l'essentiel en un coup d'œil (abonnement, courbes du site et des campagnes,
// publications, carte concurrentielle), chaque bloc menant à son écran détaillé. Données lues dans les relevés
// enregistrés ; une source absente est dite comme telle, jamais remplacée par un chiffre.

const nf = new Intl.NumberFormat("fr-FR");
const euro = (value: number | null, digits = 0) => value === null ? "—" : value.toLocaleString("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: digits, minimumFractionDigits: digits });
const count = (value: number | null) => value === null ? "—" : nf.format(Math.round(value));
const platformName = (platform: string) => (platformLabels as Record<string, string>)[platform] ?? platform;
const toneOf = { neutral: "neutral", green: "green", amber: "amber" } as const;
const deliveryLabels: Record<string, { label: string; tone: StatusTone }> = {
  published: { label: "Publiée", tone: "green" },
  failed: { label: "Échec", tone: "red" },
  blocked: { label: "Bloquée", tone: "amber" },
  uncertain: { label: "À vérifier", tone: "amber" },
};

function Change({ current, previous, suffix = "vs période préc." }: { current: number | null; previous: number | null; suffix?: string }) {
  const change = changePercent(current, previous);
  if (change === null) return null;
  const tone = change > 0 ? "text-success" : change < 0 ? "text-danger" : "text-muted";
  return <span className={`text-xs ${tone}`}>{change > 0 ? "+" : ""}{change} % <span className="text-muted">{suffix}</span></span>;
}

function Kpi({ label, value, detail, href }: { label: string; value: string; detail?: ReactNode; href: string }) {
  return (
    <Link href={href} className="block min-w-0 rounded-2xl border border-border bg-surface p-4 shadow-card hover:border-accent/40" data-overview-kpi={label}>
      <span className="block text-xs text-muted">{label}</span>
      <span className="mt-1 block truncate text-2xl font-semibold tabular-nums">{value}</span>
      <span className="mt-1 block min-h-4 text-xs text-muted">{detail}</span>
    </Link>
  );
}

function Block({ id, title, subtitle, href, linkLabel, children }: { id: string; title: string; subtitle?: string; href: string; linkLabel: string; children: ReactNode }) {
  return (
    <Panel className="flex flex-col p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={id} className="font-semibold">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
        </div>
        <Link href={href} className="text-sm text-accent hover:underline">{linkLabel} →</Link>
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </Panel>
  );
}

function Missing({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted">{children}</p>;
}

export function ClientOverviewView({ clientId, clientName, overview, show }: { clientId: string; clientName?: string; overview: ClientOverview; show: { site: boolean; ads: boolean; publications: boolean; map: boolean } }) {
  const { subscription, site, search, ads, publications, upcoming, grids } = overview;
  const latestAds = ads.latest, previousAds = ads.previous;
  const adsPoints = ads.weeks.flatMap((week) => week.cost === null ? [] : [{ key: week.start, label: week.label, value: Math.round(week.cost) }]);
  const costPerConversion = latestAds && latestAds.cost !== null && latestAds.conversions ? latestAds.cost / latestAds.conversions : null;
  const mainGrid = grids[0] ?? null;
  const subscriptionDetail = subscription.source === null ? "Aucun tarif renseigné"
    : subscription.lines.length === 1 ? subscription.lines[0].name
    : `${subscription.lines.length} prestations récurrentes`;

  return (
    <div className="space-y-6" data-client-overview="true">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Abonnement" value={subscription.monthlyCents === null ? "—" : `${euro(subscription.monthlyCents / 100)}/mois`} detail={subscriptionDetail} href={`/finance?client=${clientId}`} />
        <Kpi label="Visiteurs du site" value={count(site?.visitors ?? null)} detail={site ? <Change current={site.visitors} previous={site.previousVisitors} /> : "Source non connectée"} href={`/analytics?client=${clientId}`} />
        <Kpi label="Clics Google (naturel)" value={count(search?.clicks ?? null)} detail={search ? (search.position !== null ? `Position moy. ${search.position.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}` : "") : "Search Console non connectée"} href={`/analytics?source=seo&client=${clientId}`} />
        <Kpi label="Google Ads (7 j)" value={euro(latestAds?.cost ?? null)} detail={latestAds ? `${count(latestAds.clicks)} clics · ${count(latestAds.conversions)} conversion${(latestAds.conversions ?? 0) > 1 ? "s" : ""}` : "Aucune campagne suivie"} href={`/clients/${clientId}?tab=ads`} />
      </div>

      {(show.site || show.ads) && (
        <div className={`grid gap-6 ${show.site && show.ads ? "xl:grid-cols-2" : ""}`}>
          {show.site && (
            <Block id="overview-site" title="Fréquentation du site" subtitle={site ? `Visiteurs par jour · ${formatDate(site.periodStart)} – ${formatDate(site.periodEnd)}` : undefined} href={`/analytics?client=${clientId}`} linkLabel="Détail">
              {site && site.points.length > 1 ? (
                <>
                  <TrafficChart points={site.points} label="Visiteurs du site par jour" metricLabel="visiteurs" />
                  <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm"><span><span className="font-semibold">{count(site.visitors)}</span> <span className="text-muted">visiteurs</span></span><span><span className="font-semibold">{count(site.pageviews)}</span> <span className="text-muted">pages vues</span></span><Change current={site.visitors} previous={site.previousVisitors} /></p>
                </>
              ) : <Missing>Aucune courbe de fréquentation relevée. Associez le projet Vercel du client dans « Agents et réglages ».</Missing>}
            </Block>
          )}
          {show.ads && (
            <Block id="overview-ads" title="Campagnes Google Ads" subtitle={ads.weeks.length ? `Dépense par semaine · ${ads.weeks.length} semaine${ads.weeks.length > 1 ? "s" : ""}${latestAds?.campaigns ? ` · ${latestAds.campaigns} campagne${latestAds.campaigns > 1 ? "s" : ""} active${latestAds.campaigns > 1 ? "s" : ""}` : ""}` : undefined} href={`/clients/${clientId}?tab=ads`} linkLabel="Campagnes">
              {adsPoints.length > 1 ? <TrafficChart points={adsPoints} label="Dépense Google Ads par semaine" metricLabel="€" /> : adsPoints.length === 0 && <Missing>Aucun résumé hebdomadaire des campagnes. Vérifiez la connexion Google Ads du client.</Missing>}
              {latestAds && (
                <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                  <div><dt className="text-xs text-muted">Dépense (7 j)</dt><dd className="font-semibold">{euro(latestAds.cost)}</dd><dd><Change current={latestAds.cost} previous={previousAds?.cost ?? null} suffix="vs sem. préc." /></dd></div>
                  <div><dt className="text-xs text-muted">Clics</dt><dd className="font-semibold">{count(latestAds.clicks)}</dd><dd><Change current={latestAds.clicks} previous={previousAds?.clicks ?? null} suffix="vs sem. préc." /></dd></div>
                  <div><dt className="text-xs text-muted">Conversions</dt><dd className="font-semibold">{count(latestAds.conversions)}</dd></div>
                  <div><dt className="text-xs text-muted">Coût / conversion</dt><dd className="font-semibold">{euro(costPerConversion, 2)}</dd></div>
                </dl>
              )}
            </Block>
          )}
        </div>
      )}

      {(show.publications || show.map) && (
        <div className={`grid gap-6 ${show.publications && show.map ? "xl:grid-cols-2" : ""}`}>
          {show.publications && (
            <Block id="overview-publications" title="Publications" subtitle="Dernières envoyées et prochaines prévues" href={`/publications?client=${clientId}`} linkLabel="Toutes">
              {publications.length === 0 && upcoming.length === 0 ? <Missing>Aucune publication envoyée ni prévue pour ce client.</Missing> : (
                <>
                  {publications.length > 0 && (
                    <ul className="divide-y divide-border">
                      {publications.map((item) => {
                        const status = deliveryLabels[item.status] ?? { label: item.status, tone: "neutral" as const };
                        return (
                          <li key={item.publicationId}>
                            <Link href={`/publications/${item.publicationId}`} className="flex min-h-12 items-center justify-between gap-3 py-2 hover:text-accent">
                              <span className="min-w-0"><span className="block truncate text-sm font-medium">{item.subject ?? "Publication"}</span><span className="block truncate text-xs text-muted">{formatDate(item.at)} · {item.platforms.map(platformName).join(", ")}</span></span>
                              <StatusBadge label={status.label} tone={status.tone} />
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {upcoming.length > 0 && (
                    <>
                      <h3 className="mt-4 text-xs font-semibold tracking-wide text-muted uppercase">À venir</h3>
                      <ul className="mt-1 divide-y divide-border">
                        {upcoming.map((item) => {
                          const status = publicationStatusLabel(item.status);
                          return (
                            <li key={item.id}>
                              <Link href={`/publications/${item.id}`} className="flex min-h-12 items-center justify-between gap-3 py-2 hover:text-accent">
                                <span className="min-w-0"><span className="block truncate text-sm font-medium">{item.subject ?? "Publication"}</span><span className="block truncate text-xs text-muted">{formatDate(item.targetDate)}{item.platform ? ` · ${platformName(item.platform)}` : ""}</span></span>
                                <StatusBadge label={status.label} tone={toneOf[status.tone]} />
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    </>
                  )}
                </>
              )}
            </Block>
          )}
          {show.map && (
            <Block id="overview-map" title="Carte concurrentielle" subtitle={grids.length > 1 ? `Google Maps · ${grids.length} recherches suivies` : "Google Maps"} href={`/analytics?source=local&client=${clientId}#carte-concurrents`} linkLabel="Carte complète">
              {mainGrid ? <div className="mx-auto max-w-sm"><GeogridCard grid={mainGrid} plain clientName={clientName} /></div> : <Missing>Aucune carte Google Maps relevée pour ce client. Elle se lance depuis « Lancer » (carte de positions locale).</Missing>}
              {grids.length > 1 && (
                <ul className="mt-3 space-y-1 text-sm">
                  {grids.slice(1).map((grid) => <li key={grid.keyword} className="flex justify-between gap-3"><span className="truncate">« {grid.keyword} »</span><span className="shrink-0 text-muted">Top 3 : {grid.top3}/{grid.cells.length - grid.failed.length}</span></li>)}
                </ul>
              )}
            </Block>
          )}
        </div>
      )}
    </div>
  );
}
