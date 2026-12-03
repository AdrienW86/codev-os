import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/require-admin";
import { PageHeading, Panel } from "@/components/ui/primitives";
import { actionClass } from "@/components/ui/button";
import { LaunchButton } from "@/components/launch/launch-button";
import { getActiveScenario } from "@/lib/simulation/server";
import { loadDailyAudit } from "@/lib/agency/daily-audit-service";
import { auditTotals, type ClientAudit } from "@/lib/agency/daily-audit";

export const metadata: Metadata = { title: "Audit du jour" };
export const dynamic = "force-dynamic";

// Audit du jour (notification de 12 h) : chaque client suivi, ses points à traiter et la solution en un clic.
export default async function AuditPage() {
  await requireAdmin();
  if (await getActiveScenario()) return <p className="text-sm text-muted">Simulation active : l’audit du jour ne lit pas les données réelles.</p>;
  const audits = await loadDailyAudit().catch(() => null);
  if (!audits) return <p className="text-sm text-danger">Audit indisponible pour le moment : rien n’est affirmé sur l’état des clients.</p>;
  const totals = auditTotals(audits);
  return (
    <>
      <PageHeading eyebrow="Pilotage" title="Audit du jour"
        description={totals.problems ? `${totals.problems} point${totals.problems > 1 ? "s" : ""} à traiter chez ${totals.clients} client${totals.clients > 1 ? "s" : ""}. Chaque point a sa solution : un clic relance l’agent ou ouvre le réglage à faire.` : "Tous les services de tous les clients tournent seuls."} />
      <div className="space-y-4" data-daily-audit>
        {audits.map((audit) => <ClientAuditCard key={audit.clientId} audit={audit} />)}
      </div>
    </>
  );
}

function ClientAuditCard({ audit }: { audit: ClientAudit }) {
  return (
    <Panel className="p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold"><Link href={`/clients/${audit.clientId}`} className="hover:text-accent">{audit.name}</Link></h2>
        <p className="text-xs text-muted">{audit.running} service{audit.running > 1 ? "s" : ""} autonome{audit.running > 1 ? "s" : ""}{audit.problems.length ? ` · ${audit.problems.length} à traiter` : " · rien à traiter"}</p>
      </div>
      {audit.problems.length > 0 && (
        <ul className="mt-3 divide-y divide-border" data-audit-problems>
          {audit.problems.map((problem) => (
            <li key={problem.id} className="flex flex-wrap items-start justify-between gap-3 py-3" data-audit-problem={problem.id} data-severity={problem.severity}>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{problem.label}</p>
                <p className={`mt-0.5 text-xs ${problem.severity === "blocked" ? "text-danger" : "text-muted"}`}>{problem.detail}</p>
              </div>
              {problem.fix?.kind === "launch" && <LaunchButton task={problem.fix.task} clientId={audit.clientId} label={problem.fix.label} compact />}
              {problem.fix?.kind === "link" && <Link href={problem.fix.href} className={actionClass("secondary")}>{problem.fix.label}</Link>}
              {!problem.fix && <span className="text-xs text-muted">Étape manuelle hors de l’application</span>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
