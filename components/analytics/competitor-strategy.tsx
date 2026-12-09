import { Panel } from "@/components/ui/primitives";
import { statusLabels, type CommuneStatus, type StrategyReport } from "@/lib/competitor-strategy/model";

// Agent Stratège concurrence : plan d'attaque de la semaine (communes à conquérir, écarts avec le top 3) et classement
// des communes de chaque carte. Lecture seule ; rien n'est affiché tant que le premier plan n'est pas calculé.
const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(new Date(iso));
const chip: Record<CommuneStatus, string> = {
  won: "bg-success text-accent-foreground", reachable: "bg-warning text-accent-foreground", lost: "bg-danger text-accent-foreground", unknown: "bg-surface-sunken text-muted",
};

export function CompetitorStrategySection({ report, clientName }: { report: StrategyReport | null; clientName?: string }) {
  if (!report) return null;
  const who = clientName?.trim() || "le client";
  return (
    <section id="plan-attaque" className="scroll-mt-24">
      <h2 className="mb-1 text-lg font-semibold">Plan d&apos;attaque de la semaine</h2>
      <p className="mb-3 text-sm text-muted">
        Calculé le {day(report.checkedAt)} à partir des cartes Google Maps. Les communes à conquérir sont citées automatiquement dans les prochains posts Google de {who} ; les communes déjà gagnées ne sont jamais ciblées.
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel className="p-5">
          <h3 className="text-sm font-semibold">Communes à conquérir</h3>
          {report.targets.length ? (
            <ol className="mt-3 space-y-3 text-sm">
              {report.targets.map((target, index) => (
                <li key={`${target.code ?? target.commune}-${target.keyword}`}>
                  <p className="font-medium">
                    {index + 1}. {target.commune} <span className={`ml-1 rounded-full px-2 py-0.5 text-xs ${chip[target.status]}`}>{statusLabels[target.status]}</span>
                  </p>
                  <p className="mt-0.5 text-muted">{target.reason}</p>
                  {!target.place && <p className="mt-0.5 text-xs text-muted">Commune non identifiée : ce secteur n&apos;est jamais cité dans un post.</p>}
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-3 text-sm text-muted">{who} est dans le top 3 partout où la carte a été relevée : rien à conquérir cette semaine.</p>
          )}
        </Panel>
        <Panel className="p-5">
          <h3 className="text-sm font-semibold">Écarts avec les 3 premiers</h3>
          {report.gaps.length ? (
            <ul className="mt-3 space-y-2 text-sm">{report.gaps.map((gap) => <li key={gap.code}>{gap.detail}</li>)}</ul>
          ) : (
            <p className="mt-3 text-sm text-muted">Aucun écart mesuré sur les avis, la note ou l&apos;emplacement de la fiche.</p>
          )}
        </Panel>
      </div>
      {report.keywords.length > 0 && (
        <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {report.keywords.map((keyword) => (
            <Panel key={keyword.keyword} className="p-5">
              <h3 className="text-sm font-semibold">« {keyword.keyword} »</h3>
              <p className="mt-1 text-xs text-muted">Carte du {day(keyword.checkedAt)} · {keyword.communes.length} commune{keyword.communes.length > 1 ? "s" : ""} ou secteur{keyword.communes.length > 1 ? "s" : ""}</p>
              <ul className="mt-3 space-y-1 text-sm">
                {keyword.communes.map((zone) => (
                  <li key={`${zone.code ?? zone.name}`} className="flex items-center justify-between gap-3">
                    <span className="truncate">{zone.name}</span>
                    <span className="flex shrink-0 items-center gap-2 text-xs text-muted">
                      {zone.bestRank !== null ? `au mieux ${zone.bestRank}ᵉ` : zone.measured ? "absent" : ""}
                      <span className={`rounded-full px-2 py-0.5 ${chip[zone.status]}`}>{statusLabels[zone.status]}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          ))}
        </div>
      )}
      <p className="mt-2 text-xs text-muted">Gagnée = {who} dans les 3 premiers sur la majorité des points de la commune. À portée = visible mais hors du top 3. À conquérir = absent des 20 premiers. Communes : API Géo de l&apos;État.</p>
    </section>
  );
}
