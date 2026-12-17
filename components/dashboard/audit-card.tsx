import Link from "next/link";
import { Panel } from "@/components/ui/primitives";
import { actionClass } from "@/components/ui/button";
import { LaunchButton } from "@/components/launch/launch-button";
import type { AuditFix, ClientAudit } from "@/lib/agency/daily-audit";

/** Solution d'un point : relance en un clic, lien vers le réglage, ou étape faite hors de l'application. */
export function AuditFixControl({ fix, clientId }: { fix: AuditFix | null; clientId: string }) {
  if (fix?.kind === "launch") return <LaunchButton task={fix.task} clientId={clientId} label={fix.label} compact />;
  if (fix?.kind === "link") return <Link href={fix.href} className={actionClass("secondary")}>{fix.label}</Link>;
  return <span className="text-xs text-muted">Étape manuelle hors de l’application</span>;
}

/** Un client de l'audit du jour : ses points à régler, chacun avec sa solution (relance en un clic ou réglage direct). */
export function ClientAuditCard({ audit }: { audit: Pick<ClientAudit, "clientId" | "name" | "problems"> & { running?: number } }) {
  return (
    <Panel className="p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold"><Link href={`/clients/${audit.clientId}`} className="hover:text-accent">{audit.name}</Link></h3>
        <p className="text-xs text-muted">{audit.running ? `${audit.running} service${audit.running > 1 ? "s" : ""} autonome${audit.running > 1 ? "s" : ""} · ` : ""}{audit.problems.length ? `${audit.problems.length} à régler` : "rien à régler"}</p>
      </div>
      {audit.problems.length > 0 && (
        <ul className="mt-3 divide-y divide-border" data-audit-problems>
          {audit.problems.map((problem) => (
            <li key={problem.id} className="flex flex-wrap items-start justify-between gap-3 py-3" data-audit-problem={problem.id} data-severity={problem.severity}>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{problem.label}</p>
                <p className={`mt-0.5 text-xs ${problem.severity === "blocked" ? "text-danger" : "text-muted"}`}>{problem.detail}</p>
              </div>
              <AuditFixControl fix={problem.fix} clientId={audit.clientId} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
