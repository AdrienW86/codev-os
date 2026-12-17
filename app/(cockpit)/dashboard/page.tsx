import { requireAdmin } from "@/lib/require-admin";
import { currentUser } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import Link from "next/link";
import { getActiveScenario } from "@/lib/simulation/server";
import { SimDashboard } from "@/components/simulation/views/sim-dashboard";
import { loadInbox } from "@/lib/review/inbox-service";
import { loadTeam } from "@/lib/harness/team-service";
import { loadActivity } from "@/lib/dashboard/activity-service";
import { loadDailyAudit } from "@/lib/agency/daily-audit-service";
import { listNotifications } from "@/lib/notifications/service";
import { activityLines, decisionCards, splitTodo, teamStatuses, todoAudits, todoTotal } from "@/lib/dashboard/overview";
import { DecisionsBlock, ActivityBlock, TeamBlock } from "@/components/dashboard/overview-blocks";
import { AlertsBlock } from "@/components/dashboard/alerts-block";
import { SetupBlock, UpkeepBlock, UrgentClientsBlock } from "@/components/dashboard/todo-blocks";

export const metadata: Metadata = { title: "À faire" };
export const dynamic = "force-dynamic";

async function firstName() {
  try { return (await currentUser())?.firstName || "Adrien"; } catch { return "Adrien"; }
}

// Accueil = page unique « À faire » (2026-12-10, en trois niveaux depuis le 2026-12-16) : d'abord ce qui presse
// (décisions cruciales, clients qui attendent, alertes non lues), puis les branchements à faire une fois (regroupés par
// type), puis l'entretien courant replié. Ce que l'agence a fait et l'état des agents restent repliés en bas. Chaque
// source en panne est signalée sans bloquer la page.
export default async function DashboardPage() {
  await requireAdmin();
  if (await getActiveScenario()) return <SimDashboard name={await firstName()} />;
  const [name, inbox, audits, notifications, activity, team] = await Promise.all([
    firstName(),
    loadInbox().catch(() => null),
    loadDailyAudit().catch(() => null),
    listNotifications().catch(() => null),
    loadActivity().catch(() => null),
    loadTeam().catch(() => null),
  ]);
  const decisions = decisionCards(inbox);
  const toFix = todoAudits(audits);
  // L'audit du jour est déjà affiché en entier ci-dessous : sa notification n'est pas répétée dans les alertes.
  const alerts = notifications ? notifications.filter((n) => !n.read && n.category !== "daily_audit") : null;
  const total = todoTotal(decisions, toFix, alerts?.length ?? null);
  const split = toFix ? splitTodo(toFix) : null;
  const urgentTotal = decisions && alerts && split ? decisions.reduce((n, d) => n + d.manual, 0) + split.counts.urgent + alerts.length : null;
  const done = activity ? activityLines(activity) : null;
  const teams = team ? teamStatuses(team.teams.map((t) => ({ id: t.id, name: t.name, members: t.members.map((m) => ({ name: m.charter.name, state: m.health.state })) }))) : null;

  return (
    <div className="mx-auto max-w-3xl space-y-10">
      <header className="pt-2 sm:pt-6">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Bonjour {name}</h1>
        <p className="mt-2 text-base text-muted" data-todo-total={total ?? "unknown"}>
          {total === null || urgentTotal === null || !split ? "Une source est illisible : la liste ci-dessous peut être incomplète."
            : total === 0 ? "Rien à faire : l’agence tourne seule."
            : [urgentTotal ? `${urgentTotal} à traiter maintenant` : "Rien d’urgent", split.counts.setup ? `${split.counts.setup} branchement${split.counts.setup > 1 ? "s" : ""} à faire une fois` : null, split.counts.upkeep ? `${split.counts.upkeep} relevé${split.counts.upkeep > 1 ? "s" : ""} à relancer` : null].filter(Boolean).join(" · ") + "."}
        </p>
      </header>
      {/* Blocs vides masqués : l'en-tête dit déjà « Rien d'urgent ». */}
      {decisions?.length !== 0 && <DecisionsBlock cards={decisions} />}
      {split && <UrgentClientsBlock urgent={split.urgent} />}
      {alerts?.length !== 0 && <AlertsBlock alerts={alerts} />}
      {toFix === null ? <p className="rounded-2xl border border-border bg-surface p-5 text-sm text-warning shadow-card">Audit du jour illisible pour le moment : rien n’est affirmé sur l’état des clients.</p>
        : split && <>
          <SetupBlock setup={split.setup} count={split.counts.setup} />
          <UpkeepBlock upkeep={split.upkeep} count={split.counts.upkeep} />
        </>}
      <details className="group space-y-10" data-home-more>
        <summary className="cursor-pointer list-none text-sm text-accent hover:underline">
          <span className="group-open:hidden">Voir ce que l’agence a fait et l’état des agents</span>
          <span className="hidden group-open:inline">Masquer l’activité et l’état des agents</span>
        </summary>
        <div className="mt-6 space-y-10">
          <ActivityBlock activity={done} />
          <TeamBlock teams={teams} />
        </div>
      </details>
      <p className="text-center text-xs text-muted" data-home-history>
        Historiques : <Link href="/validation" className="text-accent hover:underline">décisions</Link>{" · "}
        <Link href="/work" className="text-accent hover:underline">travail des agents</Link>{" · "}
        <Link href="/notifications" className="text-accent hover:underline">alertes</Link>{" · "}
        <Link href="/news" className="text-accent hover:underline">veille IA et SEO</Link>{" · "}
        <Link href="/audit" className="text-accent hover:underline">audit complet</Link>
      </p>
    </div>
  );
}
