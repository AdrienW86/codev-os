import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/require-admin";
import { PageHeading, Panel } from "@/components/ui/primitives";
import { actionClass } from "@/components/ui/button";
import { LaunchButton } from "@/components/launch/launch-button";
import { getActiveScenario } from "@/lib/simulation/server";
import { loadDailyAudit } from "@/lib/agency/daily-audit-service";
import { auditTotals, type ClientAudit } from "@/lib/agency/daily-audit";
import { loadLatestAppAudit } from "@/lib/app-audit/service";
import { appAuditFresh, appAuditSummary, auditProposalLabels, auditSeverityLabels, type AppAuditReport } from "@/lib/app-audit/model";

export const metadata: Metadata = { title: "Audit du jour" };
export const dynamic = "force-dynamic";

// Audit du jour (notification de 12 h) : chaque client suivi, ses points à traiter et la solution en un clic.
export default async function AuditPage() {
  await requireAdmin();
  if (await getActiveScenario()) return <p className="text-sm text-muted">Simulation active : l’audit du jour ne lit pas les données réelles.</p>;
  const [audits, appAudit] = await Promise.all([loadDailyAudit().catch(() => null), loadLatestAppAudit().catch(() => "unavailable" as const)]);
  if (!audits) return <p className="text-sm text-danger">Audit indisponible pour le moment : rien n’est affirmé sur l’état des clients.</p>;
  const totals = auditTotals(audits);
  return (
    <>
      <PageHeading eyebrow="Pilotage" title="Audit du jour"
        description={totals.problems ? `${totals.problems} point${totals.problems > 1 ? "s" : ""} à traiter chez ${totals.clients} client${totals.clients > 1 ? "s" : ""}. Chaque point a sa solution : un clic relance l’agent ou ouvre le réglage à faire.` : "Tous les services de tous les clients tournent seuls."} />
      <AppAuditPanel latest={appAudit} />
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

// Agent Audit application : rapport hebdomadaire (lundi dès 7 h) sur l'application elle-même, chaque constat avec
// l'amélioration proposée. Rien n'est appliqué : l'administrateur décide.
function AppAuditPanel({ latest }: { latest: { report: AppAuditReport; fetchedAt: string } | null | "unavailable" }) {
  const report = latest && latest !== "unavailable" ? latest.report : null;
  const stale = report ? !appAuditFresh(report.generatedAt, new Date()) : false;
  return (
    <div id="application" className="mb-6 scroll-mt-24" data-app-audit><Panel className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">Application CODE-V OS : audit de la semaine</h2>
          <p className="mt-1 text-xs text-muted">
            {latest === "unavailable" ? "Rapport illisible pour le moment : rien n’est affirmé sur l’état de l’application."
              : !report ? "Aucun audit enregistré : le premier tourne lundi à partir de 7 h, ou maintenant avec le bouton."
              : `${appAuditSummary(report)}${stale ? " Rapport de plus de 8 jours : relancez l’audit pour l’état actuel." : ""}`}
          </p>
          {report && <p className="mt-1 text-xs text-muted">{report.health.operational} mécanisme{report.health.operational > 1 ? "s" : ""} prouvé{report.health.operational > 1 ? "s" : ""} en marche, {report.health.error} en erreur, {report.health.disabled} désactivé{report.health.disabled > 1 ? "s" : ""} · {report.checked.steps} étapes du planificateur relues · {report.checked.failures} échec{report.checked.failures > 1 ? "s" : ""} journalisé{report.checked.failures > 1 ? "s" : ""} sur 7 jours.</p>}
        </div>
        <LaunchButton task="app-audit" clientId={null} label="Relancer l’audit" compact />
      </div>
      {report && report.findings.length > 0 && (
        <ul className="mt-3 divide-y divide-border" data-app-audit-findings>
          {report.findings.map((finding) => (
            <li key={finding.id} className="flex flex-wrap items-start justify-between gap-3 py-3" data-severity={finding.severity}>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{finding.title} <span className={`ml-1 text-xs ${finding.severity === "high" ? "text-danger" : "text-muted"}`}>{auditSeverityLabels[finding.severity]}{finding.weeks > 1 ? ` · ${finding.weeks} semaines` : " · nouveau"}</span></p>
                <p className="mt-0.5 text-xs text-muted">{finding.detail}</p>
                <p className="mt-1 text-xs"><span className="text-muted">Amélioration proposée ({auditProposalLabels[finding.proposal.kind] ?? "proposition"}) : </span>{finding.proposal.change}</p>
              </div>
              <Link href={finding.href} className={actionClass("secondary")}>Voir</Link>
            </li>
          ))}
        </ul>
      )}
      {report && report.resolved.length > 0 && <p className="mt-3 text-xs text-muted">Résolu depuis la semaine précédente : {report.resolved.join(" · ")}.</p>}
    </Panel></div>
  );
}
