import { Panel } from "@/components/ui/primitives";
import { InlineNotice } from "@/components/ui/states";
import type { CompetitorWatchDashboard } from "@/lib/competitor-watch/dashboard";
import type { CityPlace, KeywordRanking, RankedBusiness, RankingReport } from "@/lib/keyword-ranking/model";
import { KeywordRankingSettingsForm } from "./keyword-ranking-settings";

const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
const time = (iso: string) => new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }).format(new Date(iso));
const kindLabel = { ad: "Annonce", maps: "Maps", organic: "Naturel" } as const;
const kindClass = { ad: "bg-accent/10 text-accent", maps: "bg-success/10 text-success", organic: "bg-border text-muted" } as const;

function Place({ cell, measured }: { cell: CityPlace | null; measured: boolean }) {
  if (!measured) return <span className="text-xs text-muted">non relevé</span>;
  if (!cell) return <span className="text-xs text-muted">—</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className="font-medium">{cell.place}</span>
      {cell.kinds.map((kind) => <span key={kind} className={`rounded px-1 text-[10px] ${kindClass[kind]}`}>{kindLabel[kind]}</span>)}
    </span>
  );
}

function Row({ row, report, k }: { row: RankedBusiness; report: RankingReport; k: number }) {
  return (
    <tr className={`border-t border-border align-top ${row.client ? "bg-accent/5 font-semibold" : ""}`}>
      <td className="py-2 pr-3">{row.rank}</td>
      <td className="py-2 pr-3">
        {row.name}{row.client ? " (client)" : ""}
        {row.domain && row.domain !== row.name ? <span className="block text-xs font-normal text-muted">{row.domain}</span> : null}
        {row.adText ? <span className="block text-xs font-normal italic text-muted">Annonce : « {row.adText} »</span> : null}
      </td>
      <td className="py-2 pr-3">{row.score} %</td>
      {report.cities.map((city, c) => <td key={city} className="py-2 pr-3"><Place cell={row.cities[c] ?? null} measured={report.measured[k]?.[c] ?? true} /></td>)}
      <td className="py-2 text-xs font-normal">{row.reviews !== null ? `${row.rating !== null ? String(row.rating).replace(".", ",") : "?"} ★ · ${row.reviews} avis` : "—"}</td>
    </tr>
  );
}

function KeywordTable({ row, report, k }: { row: KeywordRanking; report: RankingReport; k: number }) {
  const client = row.client && !row.top.some((b) => b.client) ? row.client : null;
  return (
    <Panel className="p-5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">« {row.keyword} »</h3>
        <p className="text-xs text-muted">
          {report.clientName} : {row.client ? `${row.client.rank}${row.client.rank === 1 ? "er" : "e"}` : "non vu en 1re page"}
          {` · annonce de ${report.clientName} vue dans ${row.clientAds} ville(s) sur ${row.measured}`}
        </p>
      </div>
      {row.measured ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="text-xs text-muted">
              <tr>
                <th className="py-2 pr-3 font-medium">#</th>
                <th className="py-2 pr-3 font-medium">Entreprise</th>
                <th className="py-2 pr-3 font-medium">Visibilité</th>
                {report.cities.map((city) => <th key={city} className="py-2 pr-3 font-medium">{city}</th>)}
                <th className="py-2 font-medium">Avis Google</th>
              </tr>
            </thead>
            <tbody>
              {row.top.map((b) => <Row key={`${b.rank}-${b.name}`} row={b} report={report} k={k} />)}
              {client && <Row row={client} report={report} k={k} />}
              {!row.client && <tr className="border-t border-border bg-accent/5"><td className="py-2 pr-3">—</td><td className="py-2 pr-3 font-semibold" colSpan={report.cities.length + 3}>{report.clientName} (client) : ni annonce, ni fiche Maps, ni site en 1re page dans les villes relevées</td></tr>}
            </tbody>
          </table>
        </div>
      ) : <p className="text-sm text-muted">Recherche non relevée aujourd’hui.</p>}
    </Panel>
  );
}

export function KeywordRankingPanel({ state, clientId }: { state: CompetitorWatchDashboard; clientId: string }) {
  const { report, pendingSince, lastFailure, keywords, cities, installed } = state.ranking;
  const failureRecent = lastFailure && (!report || lastFailure.at > report.collectedAt);
  return (
    <section id="classement" className="scroll-mt-24 space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Classement Google du jour par mot clé</h2>
        <p className="text-xs text-muted">
          {report ? `Relevé du ${day(report.day)} à ${time(report.collectedAt)} · mobile, 1re page Google, depuis ${report.cities.join(", ")}` : keywords.length && cities.length ? "Premier relevé au prochain passage (chaque jour à partir de 6 h)." : "Choisissez les mots clés de la campagne et les villes ci-dessous pour lancer le relevé quotidien."}
          {pendingSince ? " · relevé du jour en cours" : ""}
        </p>
      </div>
      {!installed && <InlineNotice tone="amber" title="Mise à jour de la base à appliquer">Migration 20261250000000_keyword_ranking : sans elle, le classement quotidien ne tourne pas.</InlineNotice>}
      {failureRecent && lastFailure.kind === "no_credit" && <InlineNotice tone="amber" title="Crédit DataForSEO épuisé">Le relevé du jour n’a pas pu être fait : rechargez le compte DataForSEO. Aucun classement n’est estimé en attendant.</InlineNotice>}
      {failureRecent && lastFailure.kind === "capped" && <InlineNotice tone="amber" title="Plafond DataForSEO du mois atteint">Relevé reporté : le plafond mensuel réglé dans Paramètres → Connexions est atteint.</InlineNotice>}
      {failureRecent && !["no_credit", "capped"].includes(lastFailure.kind) && <p className="text-xs text-muted">Dernier relevé en échec : nouvel essai automatique sous 3 h.</p>}
      {report && (
        <>
          <Panel className="p-5">
            <h3 className="mb-2 text-sm font-semibold">Alertes du jour</h3>
            {report.alerts.length ? (
              <ul className="space-y-1 text-sm">
                {report.alerts.map((alert) => <li key={`${alert.kind}-${alert.text}`} className={alert.severity === "high" ? "text-danger" : alert.severity === "low" ? "text-success" : ""}>{alert.text}</li>)}
              </ul>
            ) : <p className="text-sm text-muted">Aucun changement notable par rapport au relevé précédent{report.keywords.some((row) => row.measured) ? "" : " (aucune recherche relevée)"}.</p>}
          </Panel>
          {report.keywords.map((row, k) => <KeywordTable key={row.keyword} row={row} report={report} k={k} />)}
          <p className="text-xs text-muted">Classement des entreprises vues en 1re page Google sur mobile, dans l’ordre d’affichage : annonces Google Ads, pack Google Maps, puis résultats naturels (annuaires et réseaux sociaux écartés). Chiffre par ville = place parmi les entreprises de la page (1 = la première vue). Visibilité = 10 points par 1re place … 1 point par 10e place, sur toutes les villes. Les annonces tournent : un relevé est une photo à l’heure du passage.</p>
        </>
      )}
      <details className="rounded-lg border border-border p-4" open={!keywords.length || !cities.length}>
        <summary className="cursor-pointer text-sm font-medium">Mots clés et villes suivis ({keywords.length} × {cities.length})</summary>
        <div className="mt-4"><KeywordRankingSettingsForm clientId={clientId} keywords={keywords.join("\n")} cities={cities.map((c) => c.name).join("\n")} /></div>
      </details>
    </section>
  );
}
