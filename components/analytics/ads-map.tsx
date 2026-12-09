import { Panel } from "@/components/ui/primitives";
import { InlineNotice } from "@/components/ui/states";
import { LaunchButton } from "@/components/launch/launch-button";
import type { CompetitorWatchDashboard } from "@/lib/competitor-watch/dashboard";
import { ADS_MAP_SIZE, ADS_MAP_SPACING_KM, adsMapGrid, adsMapSentence, type AdsMapKeyword, type AdsMapReport } from "@/lib/ads-map/model";
import { geogridCenterLabel } from "@/lib/local-geogrid/model";
import { StreetMap } from "./street-map";

const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }).format(new Date(iso));
const shortDay = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(new Date(`${iso}T12:00:00Z`));
const eur = (value: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(value);
const pct = (part: number, total: number) => (total ? `${Math.round((part / total) * 100)} %` : "—");

function KeywordMap({ row, report, clientName }: { row: AdsMapKeyword; report: AdsMapReport; clientName: string }) {
  return (
    <Panel className="space-y-3 p-4">
      <h4 className="text-sm font-semibold">« {row.keyword} »</h4>
      <StreetMap grid={adsMapGrid(report)} ariaLabel={`Annonces Google sur « ${row.keyword} » depuis ${row.measured} points`}
        dot={(i) => {
          const cell = row.cells[i];
          if (!cell) return { className: "bg-surface-sunken text-muted", label: "?", title: "Point non relevé", small: true };
          const total = cell.ads.length + (cell.client !== null ? 1 : 0);
          const names = cell.ads.map((a) => report.advertisers[a]?.domain).filter(Boolean).join(", ");
          if (!total) return { className: "bg-muted", label: "", title: "Aucune annonce vue depuis ce point", small: true };
          if (cell.client !== null) return { className: "bg-success text-white", label: String(total), title: `Annonce de ${clientName} en ${cell.client}${cell.client === 1 ? "re" : "e"} position${names ? ` · concurrents : ${names}` : " · aucun concurrent"}` };
          return { className: "bg-danger text-white", label: String(total), title: `Seuls des concurrents : ${names}` };
        }} />
      <p className="text-sm">{adsMapSentence(row, report, clientName)}</p>
    </Panel>
  );
}

export function AdsMapPanel({ state, clientId, clientName }: { state: CompetitorWatchDashboard; clientId: string; clientName: string }) {
  const { report, pendingSince, lastFailure, campaign } = state.adsMap;
  const failureRecent = lastFailure && (!report || lastFailure.at > report.collectedAt);
  const total = report?.totals.measured ?? 0;
  return (
    <section id="carte-annonces" className="scroll-mt-24 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Carte des annonces Google</h2>
          <p className="text-xs text-muted">Qui affiche une annonce Google Ads sur les recherches du client, et où dans sa zone.</p>
        </div>
        {!state.ineligible && state.dataforseo && <LaunchButton task="ads-map" clientId={clientId} label="Relever la carte des annonces" compact
          confirm={`Relever la carte des annonces maintenant ? 3 recherches × ${ADS_MAP_SIZE * ADS_MAP_SIZE} points = ${3 * ADS_MAP_SIZE * ADS_MAP_SIZE} recherches DataForSEO, environ 0,09 $, dans le plafond du mois. Résultats d’ici une heure.`} />}
      </div>
      {pendingSince && <InlineNotice tone="info" title="Relevé en cours">Recherches déposées le {day(pendingSince)} : la carte s’affiche dès que Google a répondu (en général moins d’une heure).</InlineNotice>}
      {failureRecent && <InlineNotice tone="amber" title="Dernier relevé non abouti">{lastFailure!.kind === "no_credit" ? "Crédit DataForSEO épuisé." : lastFailure!.kind === "capped" ? "Plafond DataForSEO du mois atteint." : lastFailure!.kind === "no_zone" ? "Zone du client inconnue : la carte de positions Google Maps doit être relevée d’abord." : "Relevé refusé ou illisible."} ({day(lastFailure!.at)})</InlineNotice>}
      {campaign && (
        <Panel className="p-4 text-sm">
          <span className="font-medium">Campagne Google Ads de {clientName}</span>, semaine du {shortDay(campaign.periodStart)} au {shortDay(campaign.periodEnd)} : {eur(campaign.cost)} dépensés, {campaign.impressions} affichages, {campaign.clicks} clics, {campaign.conversions} conversion{campaign.conversions > 1 ? "s" : ""} ({campaign.campaigns} campagne{campaign.campaigns > 1 ? "s" : ""}).
        </Panel>
      )}
      {!report ? (
        !pendingSince && <p className="text-sm text-muted">Aucune carte des annonces pour ce client. Elle se relève tous les 28 jours pour les clients reliés à Google Ads, ou maintenant avec le bouton ci-dessus ({ADS_MAP_SIZE} × {ADS_MAP_SIZE} points tous les {ADS_MAP_SPACING_KM} km autour de la zone de la carte Google Maps).</p>
      ) : (
        <>
          <p className="text-xs text-muted">Relevé du {day(report.postedAt)} · {report.size} × {report.size} points espacés de {report.spacingKm} km, zone de {(report.size - 1) * report.spacingKm} × {(report.size - 1) * report.spacingKm} km {geogridCenterLabel({ ...report.center }, `la fiche de ${clientName}`)} · recherche sur ordinateur.</p>
          <div className="grid gap-4 lg:grid-cols-3">
            {report.keywords.map((row) => <KeywordMap key={row.keyword} row={row} report={report} clientName={clientName} />)}
          </div>
          <p className="text-xs text-muted">Chiffre = nombre d’annonces Google Ads vues depuis ce point. <span className="font-medium text-success">Vert</span> : l’annonce de {clientName} est affichée. <span className="font-medium text-danger">Rouge</span> : seuls des concurrents s’affichent. Petit point gris : aucune annonce à ce moment-là. « ? » : point non relevé.</p>
          <Panel className="p-5">
            <h3 className="mb-3 text-sm font-semibold">Annonceurs vus</h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-sm">
                <thead className="text-xs text-muted"><tr><th className="py-2 pr-3 font-medium">Annonceur</th><th className="py-2 pr-3 font-medium">Présence</th><th className="py-2 pr-3 font-medium">Recherches</th><th className="py-2 font-medium">Exemple d’annonce</th></tr></thead>
                <tbody>
                  <tr className="border-t border-border font-semibold">
                    <td className="py-2 pr-3">{clientName} (client){report.clientDomain ? <span className="block text-xs font-normal text-muted">{report.clientDomain}</span> : null}</td>
                    <td className="py-2 pr-3">{pct(report.totals.client, total)} <span className="text-xs font-normal text-muted">({report.totals.client}/{total})</span></td>
                    <td className="py-2 pr-3 text-xs font-normal">{report.keywords.filter((r) => r.client).map((r) => r.keyword).join(", ") || "aucune"}</td>
                    <td className="py-2 text-xs font-normal text-muted">—</td>
                  </tr>
                  {report.advertisers.map((ad) => (
                    <tr key={ad.domain} className="border-t border-border align-top">
                      <td className="py-2 pr-3 font-medium">{ad.domain}</td>
                      <td className="py-2 pr-3">{pct(ad.points, total)} <span className="text-xs text-muted">({ad.points}/{total})</span></td>
                      <td className="py-2 pr-3 text-xs">{ad.keywords.join(", ")}</td>
                      <td className="py-2 text-xs text-muted">{ad.title ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!report.advertisers.length && <p className="mt-2 text-sm text-muted">Aucun concurrent n’affichait d’annonce sur ces recherches au moment du relevé.</p>}
            <p className="mt-3 text-xs text-muted">Présence = part des points relevés (toutes recherches) où l’annonce s’affiche. Ce sont de vraies pages Google, relevées à un moment précis : l’affichage d’une annonce dépend du budget restant, de l’heure et des enchères, donc une tendance fiable mais pas une photo exacte de chaque recherche.</p>
          </Panel>
        </>
      )}
    </section>
  );
}
