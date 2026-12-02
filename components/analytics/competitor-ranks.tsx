import { Panel } from "@/components/ui/primitives";
import { InlineNotice } from "@/components/ui/states";
import type { CompetitorWatchDashboard } from "@/lib/competitor-watch/dashboard";
import { MAX_RANK_KEYWORDS, rankLabel, shareLabel, type RankKeywordRow } from "@/lib/competitor-ranks/model";

const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }).format(new Date(iso));
const money = (value: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "USD" }).format(value);

function Move({ rank, before }: { rank: number | null; before: number | null }) {
  if (before === null && rank === null) return <>{rankLabel(null)}</>;
  const delta = before !== null && rank !== null ? before - rank : null;
  return (
    <>
      {rankLabel(rank)}
      {delta !== null && delta !== 0 && <span className={`ml-1 text-xs ${delta > 0 ? "text-success" : "text-danger"}`}>{delta > 0 ? `▲ ${delta}` : `▼ ${-delta}`}</span>}
      {before !== null && rank === null && <span className="ml-1 text-xs text-danger">(était {rankLabel(before)})</span>}
      {before === null && rank !== null && <span className="ml-1 text-xs text-success">(nouveau)</span>}
    </>
  );
}

function KeywordRow({ row, domains }: { row: RankKeywordRow; domains: string[] }) {
  return (
    <tr className="border-t border-border align-top">
      <td className="py-2 pr-3 font-medium">{row.keyword}</td>
      <td className="py-2 pr-3">{!row.measured ? "non relevé" : row.client ? <Move rank={row.client.rank} before={row.client.before} /> : "site inconnu"}</td>
      {domains.map((domain) => { const c = row.competitors.find((item) => item.domain === domain); return <td key={domain} className="py-2 pr-3">{!row.measured ? "—" : c ? <Move rank={c.rank} before={c.before} /> : "—"}</td>; })}
      <td className="py-2 pr-3 text-xs text-muted">{row.top3.map((item) => `${item.rank}. ${item.domain}`).join(" · ") || "—"}</td>
      <td className="py-2 text-xs">{!row.measured ? "—" : row.ads.length ? row.ads.map((ad) => ad.domain).join(", ") : "aucune"}</td>
    </tr>
  );
}

export function CompetitorRanksPanel({ state }: { state: CompetitorWatchDashboard }) {
  const { report, pendingSince, lastFailure, balance } = state.ranks;
  const domains = report ? [...new Set(report.keywords.flatMap((row) => row.competitors.map((item) => item.domain)))].slice(0, 5) : [];
  const ads = report ? report.keywords.flatMap((row) => row.ads.map((ad) => ({ ...ad, keyword: row.keyword }))).filter((ad, i, all) => all.findIndex((o) => o.domain === ad.domain && o.title === ad.title) === i).slice(0, 12) : [];
  const failureRecent = lastFailure && (!report || lastFailure.at > report.checkedAt);
  return (
    <section id="positions" className="scroll-mt-24 space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Positions Google et annonces, chaque semaine</h2>
        <p className="text-xs text-muted">
          {report ? `Relevé du ${day(report.checkedAt)} · ${report.searches} recherche(s) suivie(s) (${MAX_RANK_KEYWORDS} au plus) ${report.localized === true ? " · recherches faites depuis la zone du client" : report.localized === false ? " · recherches faites depuis la France (annonces locales invisibles)" : ""}` : "Aucun relevé hebdomadaire pour ce client."}
          {pendingSince ? ` · relevé en cours depuis le ${day(pendingSince)}` : ""}
          {state.dataforseo ? ` · solde DataForSEO : ${balance === null ? "non lu" : money(balance)}` : ""}
        </p>
      </div>
      {failureRecent && lastFailure.kind === "no_credit" && <InlineNotice tone="amber" title="Crédit DataForSEO épuisé">Le dernier relevé n’a pas pu être fait le {day(lastFailure.at)} : rechargez le compte DataForSEO. Aucune position n’est estimée en attendant.</InlineNotice>}
      {failureRecent && lastFailure.kind === "auth" && <InlineNotice tone="amber" title="Identifiants DataForSEO refusés">Vérifiez DATAFORSEO_LOGIN et DATAFORSEO_PASSWORD dans Vercel (relevé du {day(lastFailure.at)} refusé).</InlineNotice>}
 {failureRecent && lastFailure.kind === "capped" && <InlineNotice tone="amber" title="Plafond DataForSEO du mois atteint">Relevé reporté le {day(lastFailure.at)} : le plafond mensuel réglé dans Paramètres → Connexions est atteint. Nouvel essai sous 24 h.</InlineNotice>}
      {failureRecent && (lastFailure.kind === "failed" || lastFailure.kind === "other") && <p className="text-xs text-muted">Dernier relevé en échec le {day(lastFailure.at)} : nouvel essai automatique sous 24 h.</p>}
      {report && (
        <>
          <Panel className="p-5">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Recherche</th>
                    <th className="py-2 pr-3 font-medium">Client{report.clientDomain ? ` (${report.clientDomain})` : ""}</th>
                    {domains.map((domain) => <th key={domain} className="py-2 pr-3 font-medium">{domain}</th>)}
                    <th className="py-2 pr-3 font-medium">Top 3 Google</th>
                    <th className="py-2 font-medium">Annonceurs</th>
                  </tr>
                </thead>
                <tbody>{report.keywords.map((row) => <KeywordRow key={row.keyword} row={row} domains={domains} />)}</tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-muted">Position dans les 20 premiers résultats naturels Google (France, ordinateur), évolution par rapport au relevé précédent. Annonceurs : annonces Google Ads affichées au moment du relevé.</p>
          </Panel>
          {ads.length > 0 && (
            <Panel className="p-5">
              <h3 className="mb-3 text-sm font-semibold">Annonces des concurrents vues cette semaine</h3>
              <ul className="space-y-3 text-sm">
                {ads.map((ad) => (
                  <li key={`${ad.domain}-${ad.title}`}>
                    <p className="font-medium">{ad.title ?? "Annonce sans titre lisible"} <span className="text-xs font-normal text-muted">· {ad.domain} · « {ad.keyword} »</span></p>
                    {ad.description && <p className="text-muted">{ad.description}</p>}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {report.auction.status === "ok" && (
            <Panel className="p-5">
              <h3 className="mb-1 text-sm font-semibold">Auction Insights Google Ads</h3>
              <p className="mb-3 text-xs text-muted">Du {report.auction.periodStart} au {report.auction.periodEnd}, d’après le compte Google Ads du client.</p>
              {report.auction.rows.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-left text-sm">
                    <thead className="text-xs text-muted"><tr><th className="py-2 pr-3 font-medium">Annonceur</th><th className="py-2 pr-3 font-medium">Part d’impressions</th><th className="py-2 pr-3 font-medium">Chevauchement</th><th className="py-2 pr-3 font-medium">Au-dessus du client</th><th className="py-2 font-medium">En haut de page</th></tr></thead>
                    <tbody>{report.auction.rows.map((row) => (
                      <tr key={row.domain} className={`border-t border-border ${row.domain === "vous" ? "font-semibold" : ""}`}>
                        <td className="py-2 pr-3">{row.domain === "vous" ? "Le client" : row.domain}</td><td className="py-2 pr-3">{shareLabel(row.impressionShare)}</td><td className="py-2 pr-3">{row.domain === "vous" ? "—" : shareLabel(row.overlapRate)}</td><td className="py-2 pr-3">{row.domain === "vous" ? "—" : shareLabel(row.positionAboveRate)}</td><td className="py-2">{shareLabel(row.topRate)}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              ) : <p className="text-sm text-muted">Aucune enchère partagée mesurée sur la période.</p>}
            </Panel>
          )}
          {report.gaps.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs text-muted">{report.gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul>}
        </>
      )}
    </section>
  );
}
