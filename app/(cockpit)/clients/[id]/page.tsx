import { Suspense, type ReactNode } from "react";
import { RecurringReportsPanel } from "@/components/reports/recurring-panel";
import type { Metadata } from "next";
import Link from "next/link";
import { ProjectActivity } from "@/components/projects/project-activity";
import { PageHeading, Panel } from "@/components/ui/primitives";
import { ClientInformation } from "@/components/clients/client-information";
import { ClientAgentAssignments } from "@/components/agents/client-agent-assignments";
import { ClientAgenticActivity } from "@/components/clients/client-agentic-activity";
import { ClientServicesPanel } from "@/components/clients/client-services-panel";
import { ServicesAgentsSection } from "@/components/clients/services-agents-section";
import { loadServiceLines } from "@/lib/agency/service-lines-service";
import { loadClientOverview } from "@/lib/clients/overview";
import { ClientOverviewView } from "@/components/clients/client-overview";
import { loadClientCompetition } from "@/lib/clients/competition";
import { ClientCompetitionView } from "@/components/clients/client-competition";
import type { ServiceId } from "@/lib/services/catalog";
import { GoogleAdsPanel } from "@/components/clients/google-ads-panel";
import { CampaignDashboard } from "@/components/google-ads/campaign-dashboard";
import { parseFilters } from "@/lib/integrations/google-ads/dashboard";
import { ANALYSIS_ENGINE_NOTE, loadCampaignDashboard } from "@/lib/integrations/google-ads/service";
import { loadGoogleAdsDashboardAction, prepareGoogleAdsReportAction, runGoogleAdsScopeAnalysisAction, runGoogleAdsScopeAIAnalysisAction } from "@/app/(cockpit)/clients/[id]/google-ads-actions";
import { ClientSourcesPanel } from "@/components/clients/client-sources-panel";
import { ClientHealthPanel } from "@/components/clients/client-health-panel";
import { getClientHealthOverview } from "@/lib/client-health/data";
import { listClientSources } from "@/lib/connections/service";
import { readSearchConsoleConnection } from "@/lib/integrations/search-console/connection";
import { readGoogleAnalyticsConnection } from "@/lib/integrations/google-analytics/connection";
import { safeRead } from "@/lib/core/safe-read";
import { VisualAgentPanel } from "@/components/clients/visual-agent-panel";
import { getVisualAgent } from "@/lib/visual-agent/service";
import { getVideoAgent } from "@/lib/video-agent/service";
import { VideoAgentPanel } from "@/components/clients/video-agent-panel";
import { BlogAgentPanel } from "@/components/clients/blog-agent-panel";
import { ClientTeamPanel } from "@/components/agents/client-team-panel";
import { loadClientPlan } from "@/lib/harness/client-plan-service";
import { clientAiBudget } from "@/lib/ai/metered";
import { ClientAiBudgetPanel } from "@/components/agents/client-ai-budget-panel";
import { readClientClaude } from "@/lib/ai/client-routing";
import { clientMemoryView } from "@/lib/client-memory/service";
import { ClientMemoryPanel } from "@/components/clients/client-memory-panel";
import { readRegister } from "@/lib/editorial-register/service";
import { EditorialRegisterPanel } from "@/components/clients/editorial-register-panel";
import { getBlogAgent } from "@/lib/blog-agent/service";
import { ProjectCard, TaskCard } from "@/components/work/work-cards";
import { ConfirmDeleteForm } from "@/components/ui/confirm-delete-form";
import { Action } from "@/components/ui/button";
import { ActivityItem, SectionHeader } from "@/components/ui/layout";
import { EmptyState } from "@/components/ui/states";
import { Tabs } from "@/components/ui/tabs";
import { groupOfTab, isClientTabId, visibleTabGroups, type ClientTabId } from "@/lib/clients/tab-groups";
import { SimClient } from "@/components/simulation/views/sim-client";
import { TrySimulationButton } from "@/components/simulation/simulation-banner";
import { getClientOrNotFound } from "@/lib/clients/data";
import { listProjectsByClient } from "@/lib/projects/data";
import { listTasksByClient } from "@/lib/tasks/data";
import { listAgents, listAgentsForClient } from "@/lib/agents/data";
import { listAgentProjectAssignments } from "@/lib/agents/project-assignments";
import { buildClientServicesView } from "@/lib/services/client-view";
import { listRecommendationsByClient } from "@/lib/recommendations/data";
import { listRunsByClient } from "@/lib/agent-runs/data";
import { listActions } from "@/lib/actions/data";
import { listClientServices } from "@/lib/client-services/data";
import { listAuditLogsByResource } from "@/lib/audit-logs";
import { formatDate } from "@/lib/format-date";
import { actionStatusLabel, actionTypeLabel, recommendationStatusLabel, runStatusLabel } from "@/lib/presentation/labels";
import { requireAdmin } from "@/lib/require-admin";
import { getActiveScenario } from "@/lib/simulation/server";
import { deleteClientAction } from "@/app/(cockpit)/clients/[id]/actions";
import { MediaTab } from "@/components/clients/media-tab";
import { parseLibraryFilters } from "@/lib/whatsapp/library-filters";
import { getClientPublicationsSetup } from "@/lib/publications/client-setup";
import { oauthBanner } from "@/lib/publications/oauth/model";
import { ChannelConfiguration } from "@/components/publications/channel-configuration";
import { loadPaymentsOverview } from "@/lib/finance/qonto";
import { paymentDetail, paymentStateLabel } from "@/lib/finance/qonto-payments";
import { AgentConfigurationForm } from "@/components/publications/agent-forms";
import { ClientPublicationSettingsForm, ClientPublicationsProjectPicker, ClientPublicationsSetupStart, ClientPublishNowForm } from "@/components/clients/client-publications-panel";

const isSimulatedId = (id: string) => id.startsWith("sim-");
// Étapes de l'import d'export WhatsApp (lots de photos vers Drive) : durée bornée par appel, au-delà du défaut.
export const maxDuration = 120;

type TabId = ClientTabId;

// Aucun generateStaticParams : les UUID réels sont résolus à chaque requête.
export async function generateMetadata({ params }: PageProps<"/clients/[id]">): Promise<Metadata> {
  const { id } = await params;
  if (isSimulatedId(id)) return { title: "Client (simulation)" };
  const client = await getClientOrNotFound(id);
  return { title: client.name };
}

export default async function ClientDetailPage({ params, searchParams }: PageProps<"/clients/[id]">) {
  await requireAdmin();
  const { id } = await params;

  // Fiche simulée : jamais de lecture en base.
  if (isSimulatedId(id)) {
    if (await getActiveScenario()) return <SimClient id={id} />;
    return <EmptyState icon="clients" title="Ce client appartient à la simulation." description="La simulation n’est pas active. Activez-la pour ouvrir cette fiche fictive, ou revenez à vos clients réels."
      action={<><TrySimulationButton href={`/clients/${id}`} /><Action href="/clients">Clients réels</Action></>} />;
  }

  const client = await getClientOrNotFound(id);
  const search = await searchParams;
  const tab: TabId = isClientTabId(search.tab) ? search.tab : "overview";
  const teamPlan = tab === "agents" ? await loadClientPlan(client.id).catch(() => null) : null;
  const aiBudget = tab === "agents" ? await clientAiBudget(client.id).catch(() => "unavailable" as const) : null;
  const memoryFacts = tab === "agents" ? await clientMemoryView(client.id).catch(() => "unavailable" as const) : null;
  const register = tab === "agents" ? await readRegister(client.id).catch(() => "unavailable" as const) : null;
  const claudeRouting = tab === "agents" ? await readClientClaude(client.id).catch(() => "unavailable" as const) : null;
  const sources = tab === "agents" ? await safeRead("sources", () => listClientSources(client.id), []) : { data: [], unavailable: false };
  // Propriétés du compte Google connecté : choix proposés pour associer la propriété Search Console du client.
  const searchConsoleProperties = tab === "agents" ? (await safeRead("search-console-properties", async () => {
    const connection = await readSearchConsoleConnection();
    return connection?.status === "active" ? connection.properties : null;
  }, null)).data : null;
  const analyticsProperties = tab === "agents" ? (await safeRead("google-analytics-properties", async () => {
    const connection = await readGoogleAnalyticsConnection();
    return connection?.status === "active" ? connection.properties : null;
  }, null)).data : null;
  const health = tab === "health"
    ? await safeRead("client-health", () => getClientHealthOverview(client.id), {
        searchConsole: null, pageSpeed: null, siteCheck: null, incidents: [], runs: [], opportunities: null, vercelAnalytics: null, github: null, sources: [],
      })
    : { data: { searchConsole: null, pageSpeed: null, siteCheck: null, incidents: [], runs: [], opportunities: null, vercelAnalytics: null, github: null, sources: [] }, unavailable: false };
  // Campagnes Google Ads : filtres lus dans l'URL, données chargées côté serveur pour le premier rendu ;
  // les changements de filtres sont ensuite rechargés sur place par le composant (aucune navigation).
  const adsFilters = tab === "ads" ? parseFilters(search) : null;
  const adsInitial = adsFilters ? await loadCampaignDashboard(client.id, adsFilters) : null;
  const [projects, tasks, assignments, agents, recommendations, runs, actions, services, projectAssignments] = await Promise.all([
    listProjectsByClient(client.id),
    listTasksByClient(client.id),
    listAgentsForClient(client.id),
    listAgents(),
    listRecommendationsByClient(client.id, 10),
    listRunsByClient(client.id, 5),
    listActions({ clientId: client.id, limit: 10 }),
    listClientServices(client.id),
    // Facultatif : sans périmètres projet, la vue services reste affichée.
    listAgentProjectAssignments({ clientId: client.id }).catch(() => []),
  ]);
  const openTasks = tasks.filter((task) => task.status !== "Terminé");
  const pendingRecommendations = recommendations.filter((item) => item.status === "pending");
  const pendingActions = actions.filter((item) => item.status === "pending_approval");
  const toHandle = openTasks.length + pendingRecommendations.length + pendingActions.length;
  const allServices = buildClientServicesView({
    services, agents,
    assignedAgentIds: new Set([...assignments, ...projectAssignments].filter((item) => item.enabled).map((item) => item.agent_id)),
  });
  const overviewServices = tab === "overview" ? allServices : null;
  // Onglets : seulement ceux des services du client (l'onglet ouvert reste toujours visible).
  const subscribedIds = new Set(allServices.services.filter((service) => service.status !== "not-subscribed").map((service) => service.id as string));
  const shown = (id: TabId, needed: boolean) => needed || tab === id;
  const serviceLines = overviewServices
    ? await loadServiceLines(client.id, new Set(overviewServices.services.filter((service) => service.status !== "not-subscribed").map((service) => service.id as ServiceId))).catch(() => [])
    : [];
  // Vue d'ensemble : relevés déjà enregistrés uniquement (aucun appel externe), lecture facultative.
  const overview = overviewServices ? await loadClientOverview(client.id).catch(() => null) : null;
  // Paiements Qonto (lecture locale, aucun appel Qonto) : affichés seulement quand le client a des factures rattachées.
  const payment = tab === "overview" ? (await loadPaymentsOverview().catch(() => null))?.byClient.get(client.id) ?? null : null;
  const href = (tabId: TabId) => tabId === "overview" ? `/clients/${client.id}` : `/clients/${client.id}?tab=${tabId}`;

  return (
    <>
      <Link href="/clients" className="mb-6 inline-block text-xs text-accent hover:underline">← Tous les clients</Link>
      <PageHeading eyebrow="Dossier client" title={client.name} description={[client.activity, client.geographic_area].filter(Boolean).join(" · ") || "Informations enregistrées dans votre portefeuille."} action={<><Action href={`/acquisition?client=${client.id}#prescriber-title`}>Prescripteurs</Action><Action href={`/clients/${client.id}/edit`}>Modifier</Action></>} />
      {payment && <p className={`mb-4 text-sm ${payment.state === "late" ? "text-warning" : "text-muted"}`} data-client-payment={payment.state}>Paiements Qonto : <Link href={`/finance?client=${client.id}#paiements`} className="font-medium underline">{paymentStateLabel[payment.state]}</Link>. {paymentDetail(payment)}</p>}
      {(() => {
        // 5 onglets principaux ; les vues d'un même groupe (et les pages globales filtrées sur le client) en sous-onglets.
        const visible = (id: TabId) => id === "overview" || id === "competition" || id === "health" || id === "activity" || id === "agents" || id === "information"
          || (id === "publications" && shown("publications", subscribedIds.has("social")))
          || (id === "media" && shown("media", subscribedIds.has("social") || subscribedIds.has("website")))
          || (id === "ads" && shown("ads", subscribedIds.has("google-ads")))
          || (id === "projects" && shown("projects", projects.length > 0));
        const groups = visibleTabGroups(visible);
        const current = groupOfTab(tab);
        const sub = groups.find((g) => g.group.id === current.id);
        const subItems = sub ? [...sub.views.map((view) => ({ key: view.id, label: view.label, href: href(view.id), active: view.id === tab, external: false })),
          ...(sub.group.links ?? []).map((link) => ({ key: link.id, label: link.label, href: link.href(client.id), active: false, external: true }))] : [];
        return <>
          <Tabs label="Sections du dossier client" current={current.id} items={groups.map(({ group, first }) => ({ id: group.id, label: group.label, href: href(first) }))} />
          {subItems.length > 1 && (
            <nav aria-label={`Sous-sections : ${current.label}`} className="-mt-4 mb-6 flex flex-wrap gap-2" data-client-subtabs={current.id}>
              {subItems.map((item) => (
                <Link key={item.key} href={item.href} aria-current={item.active ? "page" : undefined}
                  className={`rounded-full border px-3 py-1.5 text-xs transition-colors ${item.active ? "border-accent/50 bg-accent/12 font-medium text-foreground" : "border-border text-muted hover:border-accent/40 hover:text-foreground"}`}>
                  {item.label}{item.external && " →"}
                </Link>
              ))}
            </nav>
          )}
        </>;
      })()}

      {tab === "overview" && overviewServices && (() => {
        const servicesView = overviewServices;
        return (
          <>
            {overview ? <ClientOverviewView clientId={client.id} clientName={client.name} overview={overview} show={{
              site: subscribedIds.has("website") || Boolean(overview.site),
              ads: subscribedIds.has("google-ads") || overview.ads.weeks.length > 0,
              publications: subscribedIds.has("social") || overview.publications.length > 0 || overview.upcoming.length > 0,
              map: subscribedIds.has("seo") || overview.grids.length > 0,
            }} /> : <Panel className="p-5"><p role="alert" className="text-sm">Vue d’ensemble indisponible pour le moment. Rechargez la page.</p></Panel>}
            <ServicesAgentsSection clientId={client.id} services={servicesView.services} otherServices={servicesView.otherServices} lines={serviceLines} />
            {toHandle > 0 && (
              <section aria-labelledby="client-work" className="mt-10">
                <SectionHeader id="client-work" title="Travail à traiter" count={toHandle} action={<Link href="/work" className="text-sm text-accent hover:underline">Ouvrir Travail</Link>} />
                <Panel className="px-5"><ul className="divide-y divide-border">
                  {pendingActions.map((item) => <ActivityItem key={item.id} title={actionTypeLabel(item.action_type)} href="/actions?status=pending_approval" meta={`Action · ${item.agent?.name ?? "Agent"}`} status={actionStatusLabel(item.status)} />)}
                  {pendingRecommendations.map((item) => <ActivityItem key={item.id} title={item.title} href={`/recommendations/${item.id}`} meta={`Recommandation · ${item.agent?.name ?? "Agent"}`} status={recommendationStatusLabel(item.status)} />)}
                  {openTasks.map((task) => <ActivityItem key={task.id} title={task.title} href={`/tasks/${task.id}/edit`} meta={`Tâche${task.project ? ` · ${task.project.name}` : ""}`} status={{ label: task.status, tone: task.priority === "Haute" ? "amber" : "neutral" }} time={task.due_date ? { iso: task.due_date, label: formatDate(task.due_date) } : undefined} />)}
                </ul></Panel>
              </section>
            )}
            {projects.length > 0 && (
              <section aria-labelledby="client-projects-summary" className="mt-10">
                <SectionHeader id="client-projects-summary" title="Projets" count={projects.length} action={<Link href={href("projects")} className="text-sm text-accent hover:underline">Projets & tâches</Link>} />
                <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{projects.map((project) => (
                  <li key={project.id}><Link href={`/projects/${project.id}`} className="block rounded-xl border border-border bg-surface p-4 hover:border-accent/40"><span className="block font-medium">{project.name}</span><span className="mt-1 block text-xs text-muted">{project.type ?? "Projet"} · {project.status} · {project.progress} %</span></Link></li>
                ))}</ul>
              </section>
            )}
            <section aria-labelledby="client-links" className="mt-10">
              <SectionHeader id="client-links" title="Publications & rapports" />
              <div className="grid gap-3 md:grid-cols-2">
                <Link href={`/publications?client=${client.id}`} className="block rounded-xl border border-border bg-surface p-4 hover:border-accent/40"><span className="block font-medium">Publications du client</span><span className="mt-1 block text-sm text-muted">Tableau des publications filtré sur {client.name}.</span></Link>
                <Link href={`/clients/${client.id}/summary`} className="block rounded-xl border border-border bg-surface p-4 hover:border-accent/40"><span className="block font-medium">Synthèse mensuelle</span><span className="mt-1 block text-sm text-muted">Activité du mois, organisée par projet. Les rapports automatiques arrivent bientôt.</span></Link>
              </div>
            </section>
            {runs.length > 0 && (
              <Panel className="mt-10 p-5">
                <h2 className="font-semibold">Activité récente</h2>
                <ul className="mt-2 divide-y divide-border">{runs.map((run) => <ActivityItem key={run.id} title={run.agent?.name ?? "Agent"} href={`/agents/${run.agent_id}`} meta={run.project?.name} status={runStatusLabel(run.status)} time={{ iso: run.started_at, label: formatDate(run.started_at) }} />)}</ul>
              </Panel>
            )}
          </>
        );
      })()}

      {tab === "competition" && <Suspense fallback={<Panel className="p-6"><p className="text-sm text-muted" aria-busy="true">Lecture des relevés et des appels Google Ads…</p></Panel>}><CompetitionTab client={client} /></Suspense>}

      {tab === "projects" && (
        <div className="space-y-10">
          <section aria-labelledby="client-projects">
            <SectionHeader id="client-projects" title="Projets" count={projects.length} action={<Action href="/projects/new">+ Nouveau projet</Action>} />
            {projects.length ? <div className="grid gap-5 md:grid-cols-2">{projects.map((project) => <ProjectCard key={project.id} project={project} />)}</div>
              : <EmptyState compact icon="projects" title="Aucun projet pour ce client." action={<Action href="/projects/new" variant="primary">+ Nouveau projet</Action>} />}
          </section>
          <section aria-labelledby="client-tasks">
            <SectionHeader id="client-tasks" title="Tâches" count={tasks.length} action={<Action href="/tasks/new">+ Nouvelle tâche</Action>} />
            {tasks.length ? <div className="grid gap-5 md:grid-cols-2">{tasks.map((task) => <TaskCard key={task.id} task={task} agents={agents} />)}</div>
              : <EmptyState compact icon="tasks" title="Aucune tâche pour ce client." action={<Action href="/tasks/new" variant="primary">+ Nouvelle tâche</Action>} />}
          </section>
          {projects.length > 0 && <section aria-label="Activité par projet" className="space-y-4"><h2 className="font-semibold">Activité des spécialistes par projet</h2>{projects.map((project) => <Panel key={project.id} className="p-5"><details><summary className="min-h-10 cursor-pointer font-medium">{project.name} · {project.type ?? "Type non défini"} · {project.status}</summary><Link href={`/projects/${project.id}`} className="mt-3 inline-block text-sm text-accent">Ouvrir le projet</Link><ProjectActivity project={project} /></details></Panel>)}</section>}
        </div>
      )}

      {tab === "agents" && (() => {
        const assignmentAgents = agents.map(({ id, name, status, enabled, autonomy_level, agent_scope, scope_review_required }) => ({ id, name, status, enabled, autonomy_level, agent_scope, scope_review_required }));
        const assignmentSummaries = assignments.map(({ agent_id, client_id, enabled, client_instructions, agent }) => ({
          agent_id, client_id, enabled, client_instructions,
          agent: agent ? { id: agent.id, name: agent.name, status: agent.status, enabled: agent.enabled, autonomy_level: agent.autonomy_level, agent_scope: agent.agent_scope, scope_review_required: agent.scope_review_required } : null,
        }));
        return (
          <>
            <p className="mb-4 text-sm"><Link href={`/lancer?client=${client.id}`} className="font-medium text-accent hover:underline" data-launch-client="true">Lancer une action pour ce client →</Link></p>
            {teamPlan && <ClientTeamPanel plan={teamPlan} />}
            <ClientMemoryPanel clientId={client.id} facts={memoryFacts} />
            {register && <EditorialRegisterPanel entries={register} />}
            <ClientAiBudgetPanel clientId={client.id} budget={aiBudget} claude={claudeRouting} anthropicConfigured={Boolean(process.env.ANTHROPIC_API_KEY?.trim())} />
            <ClientAgentAssignments clientId={client.id} agents={assignmentAgents} assignments={assignmentSummaries} />
            <GoogleAdsPanel clientId={client.id} />
            <div className="mt-8"><ClientSourcesPanel clientId={client.id} sources={sources.data} unavailable={sources.unavailable} searchConsoleProperties={searchConsoleProperties} analyticsProperties={analyticsProperties} /></div>
          </>
        );
      })()}

      {tab === "publications" && <PublicationsTab clientId={client.id} project={search.project} oauth={{ oauth: search.oauth, provider: search.provider }} />}

      {tab === "media" && <MediaTab clientId={client.id} projects={projects} filters={parseLibraryFilters(search)} />}

      {tab === "ads" && adsFilters && adsInitial && (
        <CampaignDashboard clientId={client.id} initial={adsInitial} initialFilters={adsFilters} load={loadGoogleAdsDashboardAction}
          prepareReport={prepareGoogleAdsReportAction} runAnalysis={runGoogleAdsScopeAnalysisAction} runAIAnalysis={runGoogleAdsScopeAIAnalysisAction} analysisNote={ANALYSIS_ENGINE_NOTE} />
      )}

      {tab === "ads" && <RecurringReportsPanel clientId={client.id} campaigns={adsInitial?.ok ? adsInitial.data.campaigns : []} />}

      {tab === "health" && <ClientHealthPanel clientId={client.id} website={client.website} overview={health.data} unavailable={health.unavailable} />}

      {tab === "activity" && <ActivityTab clientId={client.id} recommendations={recommendations} runs={runs} actions={actions} />}

      {tab === "information" && (
        <>
          <Panel className="p-6"><h2 className="mb-5 font-semibold">Informations entreprise</h2><ClientInformation client={client} includeNotes /></Panel>
          <ClientServicesPanel clientId={client.id} services={services} />
          <section aria-labelledby="client-danger" className="mt-10 rounded-xl border border-danger/20 p-5">
            <h2 id="client-danger" className="font-semibold">Supprimer le client</h2>
            <p className="mt-1 mb-4 text-sm text-muted">Action définitive. Les projets, tâches ou assignations liés peuvent aussi être supprimés.</p>
            <ConfirmDeleteForm action={deleteClientAction} fields={{ id: client.id }} confirmationMessage="Supprimer définitivement ce client ? Les projets, tâches ou assignations liées peuvent aussi être supprimés selon les clés étrangères configurées dans Supabase." />
          </section>
        </>
      )}
    </>
  );
}

// Onglet « Publications » (socle lot 1) : réglages du client, connexions OAuth, plateformes cochées, créneaux,
// règles par canal et photothèque Drive, sur le projet technique Publications du client (créé à la demande).
async function PublicationsTab({ clientId, project, oauth }: { clientId: string; project: unknown; oauth: { oauth?: unknown; provider?: unknown } }) {
  const setup = await safeRead("client-publications", () => getClientPublicationsSetup(clientId, project), null);
  if (!setup.data) return <Panel className="p-6"><h2 className="font-semibold">Publications</h2><p role="alert" className="mt-3 text-sm">Configuration Publications indisponible pour le moment. Rechargez la page.</p></Panel>;
  const data = setup.data;
  if (!data.project) return <ClientPublicationsSetupStart clientId={clientId} />;
  return (
    <div className="space-y-6">
      <ClientPublicationsProjectPicker clientId={clientId} projects={data.projects} current={data.project.id} />
      <ClientPublishNowForm clientId={clientId} projectId={data.project.id} />
      <ClientPublicationSettingsForm clientId={clientId} settings={data.settings} globalStop={data.globalStop} />
      <ChannelConfiguration projectId={data.project.id} view={data.channels} connections={data.connections} oauthBanner={oauthBanner(oauth)} returnView="client" accounts={data.accounts} deliveryFlags={{ clientPublishing: data.settings.publishingEnabled, globalStop: data.globalStop }} />
      <Panel className="p-6">
        <h2 className="font-semibold">Photothèque Google Drive et prestations</h2>
        <p className="mt-2 text-sm text-muted">Dossier Drive où l’agent cherche les photos du client, prestations réellement proposées et objectif éditorial. Le dossier des photos reçues par WhatsApp et les « Prestations confirmées » du profil se gèrent dans l’onglet <Link className="text-accent" href={`/clients/${clientId}?tab=media`}>Photothèque</Link> ; l’agent utilise les deux.</p>
        {data.agentReady ? <AgentConfigurationForm projectId={data.project.id} config={data.agent} /> : <p role="alert" className="mt-3 text-sm">Configuration de l’agent indisponible.</p>}
        <p className="mt-4 text-sm"><Link className="text-accent" href={`/projects/${data.project.id}/calendar`}>Calendrier des publications →</Link> <Link className="ml-4 text-accent" href={`/publications/review`}>Publications à valider →</Link></p>
      </Panel>
      {/* Agents de contenu : une ligne chacun (état et rythme), le détail au clic ; chargés en flux pour afficher la page tout de suite. */}
      <Panel className="p-4 sm:p-6">
        <h2 className="font-semibold">Agents de contenu</h2>
        <p className="mt-1 text-sm text-muted">Touchez un agent pour le régler ou le lancer.</p>
        <div className="mt-3 divide-y divide-border" data-agents-panel="true">
          <Suspense fallback={<AgentRowPending title="Agent Visuels" />}><VisualAgentSection clientId={clientId} /></Suspense>
          <Suspense fallback={<AgentRowPending title="Agent Vidéo" />}><VideoAgentSection clientId={clientId} /></Suspense>
          <Suspense fallback={<AgentRowPending title="Agent Blog" />}><BlogAgentSection clientId={clientId} /></Suspense>
        </div>
      </Panel>
    </div>
  );
}

// Une ligne par agent : nom, état et rythme visibles d'un coup d'œil ; réglages, lancement et historique au clic.
function AgentRow({ title, on, rhythm, children }: { title: string; on: boolean | null; rhythm: string | null; children: ReactNode }) {
  return (
    <details className="group py-1" data-agent-row={title}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-2 [&::-webkit-details-marker]:hidden">
        <span className="font-medium">{title}</span>
        <span className="flex items-center gap-2 text-xs text-muted">
          {on === null ? <span className="text-danger">Indisponible</span> : <span className={`rounded-full px-2 py-0.5 font-medium ${on ? "bg-success/10 text-success" : "bg-surface-raised"}`}>{on ? "Activé" : "Désactivé"}</span>}
          {on && rhythm && <span className="hidden sm:inline">{rhythm}</span>}
          <span aria-hidden className="transition-transform group-open:rotate-90">›</span>
        </span>
      </summary>
      <div className="pb-4 pt-1">{children}</div>
    </details>
  );
}
function AgentRowPending({ title }: { title: string }) {
  return <div className="flex min-h-12 items-center justify-between py-2" aria-busy="true"><span className="font-medium">{title}</span><span className="h-4 w-20 animate-pulse rounded-full bg-surface-raised" /></div>;
}
const perWeek = (n: number, unit: string) => `${n} ${unit}${n > 1 ? "s" : ""} par semaine`;

// Agent Visuels : visuels à la charte du client, générés à la fréquence choisie et déposés dans sa photothèque Drive.
async function VisualAgentSection({ clientId }: { clientId: string }) {
  const view = await safeRead("visual-agent", () => getVisualAgent(clientId), null);
  return (
    <AgentRow title="Agent Visuels" on={view.data ? view.data.settings.enabled : null} rhythm={view.data ? perWeek(view.data.settings.perWeek, "visuel") : null}>
      {view.data ? <VisualAgentPanel clientId={clientId} settings={view.data.settings} items={view.data.items} services={view.data.services} folderReady={view.data.folderReady} logoPreview={view.data.logoPreview} />
        : <p role="alert" className="text-sm">Agent Visuels indisponible (migration à appliquer ou lecture impossible). Rechargez la page.</p>}
    </AgentRow>
  );
}

// Agent Vidéo : vidéos motion design générées à la fréquence choisie, rangées dans le Studio vidéo du client.
async function VideoAgentSection({ clientId }: { clientId: string }) {
  const view = await safeRead("video-agent", () => getVideoAgent(clientId), null);
  return (
    <AgentRow title="Agent Vidéo" on={view.data ? view.data.settings.enabled : null} rhythm={view.data ? perWeek(view.data.settings.perWeek, "vidéo") : null}>
      {view.data ? <VideoAgentPanel clientId={clientId} settings={view.data.settings} items={view.data.items} services={view.data.services} photoCount={view.data.photoCount} />
        : <p role="alert" className="text-sm">Agent Vidéo indisponible (migration à appliquer ou lecture impossible). Rechargez la page.</p>}
    </AgentRow>
  );
}

// Agent Blog : articles sur le site du client, annoncés 24 h avant, publiés puis relayés sur les réseaux si demandé.
async function BlogAgentSection({ clientId }: { clientId: string }) {
  const view = await safeRead("blog-agent", () => getBlogAgent(clientId), null);
  return (
    <AgentRow title="Agent Blog" on={view.data ? view.data.settings.enabled : null} rhythm={view.data ? perWeek(view.data.settings.perWeek, "article") : null}>
      {view.data ? <BlogAgentPanel clientId={clientId} settings={view.data.settings} defaultSite={view.data.defaultSite} services={view.data.services} photoCount={view.data.photoCount}
        articles={view.data.articles.map((a) => ({ id: a.id, title: a.title, status: a.status, publish_at: a.publish_at, published_at: a.published_at, social_status: a.social_status }))} apiBase="https://os.code-v.fr" />
        : <p role="alert" className="text-sm">Agent Blog indisponible (migration à appliquer ou lecture impossible). Rechargez la page.</p>}
    </AgentRow>
  );
}

// Onglet « Concurrence » : chargé en flux (lecture Google Ads en direct pour les appels), la page s'affiche tout de suite.
async function CompetitionTab({ client }: { client: { id: string; name: string; website: string | null } }) {
  const data = await safeRead("client-competition", () => loadClientCompetition(client), null);
  if (!data.data) return <Panel className="p-6"><p role="alert" className="text-sm">Concurrence indisponible pour le moment. Rechargez la page.</p></Panel>;
  return <ClientCompetitionView clientId={client.id} clientName={client.name} data={data.data} />;
}

async function ActivityTab({ clientId, recommendations, runs, actions }: { clientId: string } & Pick<Parameters<typeof ClientAgenticActivity>[0], "recommendations" | "runs" | "actions">) {
  const auditEntries = await listAuditLogsByResource("client", clientId, 10);
  return (
    <>
      <ClientAgenticActivity recommendations={recommendations} runs={runs} actions={actions} />
      <Panel className="mt-8 p-5">
        <details>
          <summary className="min-h-10 cursor-pointer font-semibold">Journal technique de la fiche <span className="text-sm font-normal text-muted">({auditEntries.length})</span></summary>
          {auditEntries.length ? <ol className="mt-4 space-y-3">{auditEntries.map((entry) => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3"><span className="font-mono text-xs">{entry.action} · {entry.actor_type}</span><time className="text-xs text-muted" dateTime={entry.created_at}>{formatDate(entry.created_at)}</time></li>)}</ol> : <p className="mt-3 text-sm text-muted">Aucun événement enregistré pour cette fiche.</p>}
        </details>
      </Panel>
    </>
  );
}
