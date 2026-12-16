import Link from "next/link";
import { Panel } from "@/components/ui/primitives";
import type { AuditProblem } from "@/lib/agency/daily-audit";
import type { TodoSplit } from "@/lib/dashboard/overview";
import { AuditFixControl, ClientAuditCard } from "./audit-card";

// Page « À faire » en trois niveaux (2026-12-16) : urgent, à brancher une fois, entretien replié.

type Split = TodoSplit<AuditProblem>;

/** Clients qui attendent maintenant : devis sans réponse, paiement en retard. Rien affiché s'il n'y en a pas. */
export function UrgentClientsBlock({ urgent }: { urgent: Split["urgent"] }) {
  if (!urgent.length) return null;
  return (
    <section aria-labelledby="home-urgent" data-home-block="urgent">
      <h2 id="home-urgent" className="mb-3 text-lg font-semibold">Clients qui attendent</h2>
      <div className="space-y-3">{urgent.map((audit) => <ClientAuditCard key={audit.clientId} audit={audit} />)}</div>
    </section>
  );
}

/** Branchements à faire une seule fois, regroupés par type : un titre, puis une ligne par client concerné. */
export function SetupBlock({ setup, count }: { setup: Split["setup"]; count: number }) {
  if (!setup.length) return null;
  return (
    <section aria-labelledby="home-setup" data-home-block="setup">
      <div className="mb-3">
        <h2 id="home-setup" className="text-lg font-semibold">À brancher une fois pour toutes</h2>
        <p className="mt-0.5 text-xs text-muted">{count} réglage{count > 1 ? "s" : ""} : une fois fait, le service tourne seul.</p>
      </div>
      <div className="space-y-3">
        {setup.map((group) => (
          <Panel key={group.id} className="p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-semibold">{group.label}</h3>
              <p className="text-xs text-muted">{group.clients.length} client{group.clients.length > 1 ? "s" : ""}</p>
            </div>
            <ul className="mt-2 divide-y divide-border">
              {group.clients.map(({ clientId, name, problem }) => (
                <li key={clientId} className="flex flex-wrap items-center justify-between gap-3 py-2.5" data-setup-client={clientId}>
                  <div className="min-w-0 flex-1">
                    <Link href={`/clients/${clientId}`} className="text-sm font-medium hover:text-accent">{name}</Link>
                    <p className="text-xs text-muted">{problem.detail}</p>
                  </div>
                  <AuditFixControl fix={problem.fix} clientId={clientId} />
                </li>
              ))}
            </ul>
          </Panel>
        ))}
      </div>
    </section>
  );
}

/** Entretien courant (relevés en retard, à relancer) : replié, une ligne de résumé. */
export function UpkeepBlock({ upkeep, count }: { upkeep: Split["upkeep"]; count: number }) {
  if (!upkeep.length) return null;
  return (
    <details className="group" data-home-block="upkeep">
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-2 rounded-2xl border border-border bg-surface p-5 shadow-card hover:border-accent/40">
        <span>
          <span className="block font-semibold">Entretien : {count} relevé{count > 1 ? "s" : ""} à relancer</span>
          <span className="mt-0.5 block text-xs text-muted">Données en retard chez {upkeep.length} client{upkeep.length > 1 ? "s" : ""}. Rien d’urgent, une relance en un clic si besoin.</span>
        </span>
        <span className="text-sm text-accent"><span className="group-open:hidden">Afficher</span><span className="hidden group-open:inline">Masquer</span></span>
      </summary>
      <div className="mt-3 space-y-3" data-daily-audit>{upkeep.map((audit) => <ClientAuditCard key={audit.clientId} audit={audit} />)}</div>
    </details>
  );
}
