import "server-only";
// Lancement manuel d'une tâche d'agent (catalogue lib/launch/catalog.ts) : même code que le planificateur, pour un client
// ou pour tous. Un lancement identique (même tâche, même client) déjà parti il y a moins de 2 minutes est refusé.
// Aucune confirmation cruciale n'est contournée : ce qui part chez un tiers ou coûte attend toujours l'administrateur.
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { launchTask, type LaunchTask } from "./catalog";
import { countSummary, lighthouseDetails, resultHref, siteHealthDetails } from "./outcome";
import { competitionSignals, geogridSignals, localSignals } from "@/lib/harness/briefing";
import { runHarnessControl } from "@/lib/harness/control-service";
import { runAutoDecisions } from "@/lib/review/auto-decisions";
import { runPhotoAgentTick } from "@/lib/publications/photo-agent/service";
import { collectPublicationStats } from "@/lib/publications/stats/service";
import { generateBlogArticle } from "@/lib/blog-agent/service";
import { generateVisual } from "@/lib/visual-agent/service";
import { generateAgentVideo } from "@/lib/video-agent/service";
import { classifyClientMedia, syncDriveLibrary } from "@/lib/media-intelligence/service";
import { syncSearchConsole } from "@/lib/integrations/search-console/sync";
import { syncGoogleAnalytics } from "@/lib/integrations/google-analytics/sync";
import { runLocalSeoTick, productionLocalSeoDeps } from "@/lib/local-seo/service";
import { runLocalCompetitionTick, productionLocalCompetitionDeps } from "@/lib/local-competition/service";
import { runLocalGeogridTick, productionLocalGeogridDeps } from "@/lib/local-geogrid/service";
import { runCompetitorStrategyTick, productionCompetitorStrategyDeps } from "@/lib/competitor-strategy/service";
import { runAiModeTick, productionAiModeDeps } from "@/lib/ai-mode/service";
import { readAiModeSnapshot } from "@/lib/ai-mode/model";
import { runCompetitorWatchTick, productionCompetitorWatchDeps, launchAdsMap } from "@/lib/competitor-watch/service";
import { readWatchReport } from "@/lib/competitor-watch/model";
import { loadLatestAppAudit, productionAppAuditDeps, runAppAuditTick } from "@/lib/app-audit/service";
import { appAuditSummary } from "@/lib/app-audit/model";
import { runArchitectTick, productionArchitectDeps } from "@/lib/architect/service";
import { ARCHITECT_PROVIDER, eur as architectEur, readArchitectReport } from "@/lib/architect/model";
import { runLighthouseTick } from "@/lib/performance/weekly";
import { runSiteHealthTick } from "@/lib/site-health/service";
import { runConversionTrackingTick } from "@/lib/conversion-tracking/service";
import { runGbpProfileTick } from "@/lib/gbp-profile/service";
import { runBillingFollowupTick } from "@/lib/billing-followup/service";
import { runSocialCommentsTick } from "@/lib/social-comments/service";
import { runSocialRepliesTick } from "@/lib/social-replies/service";
import { runLocalCitationsTick } from "@/lib/local-citations/service";
import { runPageOptimizerTick } from "@/lib/page-optimizer/service";
import { runClientOnboardingTick } from "@/lib/client-onboarding/service";
import { runAcquisitionDiscoveryTick } from "@/lib/acquisition/background";
import { runProspectingSendTick } from "@/lib/acquisition/send-service";
import { runProspectingWriterTick } from "@/lib/acquisition/writer-service";
import { productionReviewsDeps, runGoogleReviewsTick } from "@/lib/reviews/service";
import { runNow } from "@/lib/automations/service";
import { runLeadsTick } from "@/lib/leads/service";
import { runSignaturesTick } from "@/lib/signatures/service";
import type { RunType } from "@/lib/agents/registry";

export type LaunchOutcome = { ok: boolean; message: string; href?: string; details?: string[] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCK_MS = 2 * 60_000;
const db = () => getSupabaseServerClient();

const count = countSummary;

/** Suivi des positions Google lancé avec la veille : ce qui vient d'être déposé ou récupéré, ou pourquoi rien. */
function rankLaunchNote(ranks: { disabled?: string; capped?: boolean; posted?: number; searches?: number; collected?: number; problem?: string; error?: true } | undefined): string {
  if (!ranks) return "";
  if ("error" in ranks && ranks.error) return " Positions Google : relevé en échec.";
  if (ranks.disabled) return " Positions Google : DataForSEO non configuré.";
  if (ranks.capped) return " Positions Google : plafond DataForSEO du mois atteint, relevé reporté.";
  if (ranks.problem === "no_credit") return " Positions Google : crédit DataForSEO épuisé, rechargez le compte.";
  const parts = [ranks.posted ? `${ranks.searches ?? 0} recherche(s) déposée(s), résultats d’ici quelques minutes` : "", ranks.collected ? `${ranks.collected} relevé(s) récupéré(s)` : ""].filter(Boolean);
  return parts.length ? ` Positions Google : ${parts.join(", ")}.` : " Positions Google : relevé déjà fait cette semaine ou plafond mensuel atteint.";
}

/** Vrai résultat d'un relevé pour un client : lu dans ce que la tâche vient d'enregistrer (jamais inventé). */
async function details(taskId: string, clientId: string | null, since: string): Promise<string[]> {
  if (!clientId) return [];
  const recent = (table: string, column: string, select: string, extra?: (q: any) => any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    let query = db().from(table).select(select).eq("client_id", clientId).gte(column, since);
    if (extra) query = extra(query);
    return query.order(column, { ascending: false }).limit(20).then(({ data, error }: { data: unknown; error: unknown }) => (error ? [] : ((data ?? []) as never[])));
  };
  switch (taskId) {
    case "local-seo": { const rows = await recent("local_seo_snapshots", "fetched_at", "location_title,metrics,reviews,fetched_at"); return rows.length ? localSignals(rows).facts.map((f) => f.statement) : ["Aucune statistique de fiche Google enregistrée par ce relevé (fiche non connectée ou Google sans réponse)."]; }
    case "local-competition": return competitionSignals(await recent("metric_snapshots", "fetched_at", "metric_key,fetched_at,data", (q) => q.eq("provider", "local-competition"))).facts.map((f) => f.statement);
    case "local-geogrid": return geogridSignals(await recent("metric_snapshots", "fetched_at", "metric_key,fetched_at,data", (q) => q.eq("provider", "local-geogrid"))).map((f) => f.statement);
    case "ai-mode": { const [row] = await recent("metric_snapshots", "fetched_at", "fetched_at,data", (q) => q.eq("provider", "ai-mode")); const snap = row ? readAiModeSnapshot((row as { data: unknown }).data) : null; return snap ? snap.rows.map((r) => `« ${r.keyword} » : ${r.cited === null ? "non relevé" : r.cited ? "site cité par AI Mode" : "site non cité par AI Mode"}${r.assistants ? Object.entries(r.assistants).map(([a, read]) => `, ${({ chat_gpt: "ChatGPT", gemini: "Gemini", claude: "Claude" } as Record<string, string>)[a] ?? a} ${!read ? "non relevé" : read.mentioned || read.cited ? "le cite" : "ne le cite pas"}`).join("") : ""}`) : ["Aucun relevé enregistré (suivi désactivé pour ce client, ou plafond DataForSEO atteint)."]; }
    case "competitor-watch": { const [row] = await recent("metric_snapshots", "fetched_at", "fetched_at,data", (q) => q.eq("provider", "competitor-watch")); const report = row ? readWatchReport((row as { data: unknown }).data) : null; return report ? [`${report.competitors.length} concurrent(s) suivi(s), ${report.findings.length} constat(s).`, ...report.findings.slice(0, 4).map((f) => `${f.title} : ${f.action}`)] : ["Aucun rapport enregistré (aucun concurrent relevé : lancez d’abord « Relever la concurrence locale »)."]; }
    case "app-audit": { const latest = await loadLatestAppAudit().catch(() => null); return latest ? [appAuditSummary(latest.report), ...latest.report.findings.slice(0, 5).map((f) => f.title)] : []; }
    case "ai-architect": { const [row] = await recent("metric_snapshots", "fetched_at", "fetched_at,data", (q) => q.eq("provider", ARCHITECT_PROVIDER)); const report = row ? readArchitectReport((row as { data: unknown }).data) : null; return report ? [`Semaine close le ${report.periodEnd} : ${architectEur(report.totals.eur)} € d’IA, ${report.totals.calls} appels.`, ...report.findings.slice(0, 5).map((f) => f.title)] : []; }
    case "lighthouse": { const rows = await recent("performance_audits", "analyzed_at", "strategy,scores,analyzed_at"); return lighthouseDetails(rows.filter((r: { strategy: string }, i, all: { strategy: string }[]) => all.findIndex((o) => o.strategy === r.strategy) === i)); }
    case "gbp-profile": { const [row] = await recent("metric_snapshots", "fetched_at", "fetched_at,data", (q) => q.eq("provider", "gbp-profile")); const data = (row as { data?: { score?: number; findings?: { title: string; fix: string }[] } } | undefined)?.data; return data ? [`Score de la fiche : ${data.score ?? "?"}/100.`, ...(data.findings?.length ? data.findings.slice(0, 6).map((f) => `${f.title} : ${f.fix}`) : ["Aucun écart sur la fiche."])] : ["Aucun audit enregistré (fiche Google non connectée, ou Google n'a pas répondu)."]; }
    case "conversion-tracking": { const [row] = await recent("metric_snapshots", "fetched_at", "fetched_at,data", (q) => q.eq("provider", "conversion-tracking")); const data = (row as { data?: { score?: number; findings?: { title: string; fix: string }[] } } | undefined)?.data; return data ? [`Score de mesure : ${data.score ?? "?"}/100.`, ...(data.findings?.length ? data.findings.slice(0, 5).map((f) => `${f.title} : ${f.fix}`) : ["Aucun écart de mesure détecté."])] : ["Aucun contrôle enregistré (site injoignable ou client sans site)."]; }
    case "site-health": { const [row] = await recent("site_health_checks", "checked_at", "url,score,findings,checked_at"); return siteHealthDetails(row ?? null); }
    default: return [];
  }
}

type LaunchActor = Extract<Actor, { userId: string }>;

async function automationFor(runType: string, clientId: string | null) {
  let query = db().from("automations").select("id,run_type,client_id,agent_id,config").eq("run_type", runType).neq("status", "archived").limit(1);
  query = clientId ? query.eq("client_id", clientId) : query.is("client_id", null);
  const { data, error } = await query;
  if (error) throw new Error("automations read");
  return (data?.[0] as { id: string; run_type: string; client_id: string | null; agent_id: string | null; config: unknown } | undefined) ?? null;
}

async function run(task: LaunchTask, clientId: string | null, actor: LaunchActor): Promise<LaunchOutcome> {
  const now = new Date();
  const need = () => { if (!clientId) throw new Error("client required"); return clientId; };
  switch (task.id) {
    case "billing-followup": return { ok: true, message: count(await runBillingFollowupTick(now, { force: true }), ["clients", "alerts", "resolved"]) };
    case "harness-control": return { ok: true, message: count(await runHarnessControl(now, { force: true }), ["findings", "opened", "resolved", "failed"]) };
    case "auto-decisions": return { ok: true, message: count(await runAutoDecisions(now), ["approved", "archived", "failed"]) };
    case "publication-photo": return { ok: true, message: count(await runPhotoAgentTick(now, undefined, { manual: true }), ["candidates", "generated", "budget", "failed"]), href: "/publications/images" };
    case "publication-stats": return { ok: true, message: count(await collectPublicationStats(), ["due", "ok", "failed"]) };
    case "blog": { const r = await generateBlogArticle(need(), { trigger: "manual", actorId: actor.userId, now }); return r.ok ? { ok: true, message: `Article rédigé : « ${r.title} ».`, href: `/blog/${r.id}` } : { ok: false, message: r.message }; }
    case "visual": { const r = await generateVisual(need(), { trigger: "manual", actorId: actor.userId }); return r.ok ? { ok: true, message: `Visuel créé : « ${r.headline} ».`, href: `/clients/${clientId}?tab=media` } : { ok: false, message: r.message }; }
    case "video": { const r = await generateAgentVideo(need(), { trigger: "manual", actorId: actor.userId }); return r.ok ? { ok: true, message: `Vidéo montée (${r.seconds} s) : « ${r.headline} ».`, href: "/studio" } : { ok: false, message: r.message }; }
    case "media-library": {
      const sync = await syncDriveLibrary(need());
      const classified = await classifyClientMedia(need(), { limit: 20 });
      return { ok: true, message: `${sync.added} photo(s) importée(s), ${classified.analyzed} classée(s)${classified.quarantined ? `, ${classified.quarantined} en quarantaine` : ""}${classified.stopped ? ` (arrêt : ${classified.stopped})` : ""}.`, href: `/clients/${clientId}?tab=media` };
    }
    case "search-console": {
      const end = new Date(now.getTime() - 2 * 86_400_000), start = new Date(end.getTime() - 27 * 86_400_000);
      const r = await syncSearchConsole(need(), { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) }, "manual");
      return r.ok ? { ok: true, message: r.warning ?? "Search Console synchronisée.", href: "/analytics" } : { ok: false, message: r.reason === "no_property" ? "Aucune propriété Search Console associée à ce client." : r.reason === "not_connected" ? "Search Console n’est pas connecté." : r.error ?? "Synchronisation indisponible." };
    }
    case "google-analytics": {
      const r = await syncGoogleAnalytics(need());
      return r.ok ? { ok: true, message: r.warning ?? "Google Analytics synchronisé.", href: "/analytics" } : { ok: false, message: r.reason === "no_property" ? "Aucune propriété GA4 associée à ce client." : r.reason === "not_connected" ? "Google Analytics n’est pas connecté." : r.error ?? "Synchronisation indisponible." };
    }
    case "local-seo": return { ok: true, message: count(await runLocalSeoTick(now, productionLocalSeoDeps(), { clientId: need() }), ["collected", "failed", "alerts"]) };
    case "local-competition": return { ok: true, message: count(await runLocalCompetitionTick(now, productionLocalCompetitionDeps(), { clientId: need() }), ["collected", "failed", "alerts"]) };
    case "local-geogrid": return { ok: true, message: count(await runLocalGeogridTick(now, productionLocalGeogridDeps(), { clientId: need() }), ["collected", "points", "failed"]) };
    case "competitor-strategy": { const r = await runCompetitorStrategyTick(now, productionCompetitorStrategyDeps(), { clientId: need() }); return r.planned ? { ok: true, message: `Plan d’attaque recalculé : ${r.targets ?? 0} commune(s) à conquérir.` } : { ok: false, message: r.disabled ? "Agent SEO en pause : plan non calculé." : r.failed ? "Plan non calculé (communes introuvables ou lecture impossible) : nouvel essai plus tard." : "Aucune carte Google Maps de moins de 14 jours pour ce client : lancez d’abord la carte de positions." }; }
    case "ai-mode": return { ok: true, message: count(await runAiModeTick(now, productionAiModeDeps(), { clientId: need() }).then((r) => ({ ...r, aiMode: r.checked })), ["aiMode", "cited", "failed"]) };
    case "google-reviews": return { ok: true, message: count(await runGoogleReviewsTick(now, productionReviewsDeps(), { clientId: need(), deadline: Date.now() + 100_000 }), ["newReviews", "negatives", "drafted", "published", "requestsSent", "failed"]), href: `/avis?client=${clientId}` };
    case "competitor-watch": { const r = await runCompetitorWatchTick(now, productionCompetitorWatchDeps(), { clientId: need() }); return { ok: true, message: count(r, ["reports", "recommendations", "failed"]) + rankLaunchNote(r.ranks) }; }
    case "ads-map": {
      const r = await launchAdsMap(need(), now);
      if (r.ineligible) return { ok: false, message: "Client sans activité, ville ou site renseignés : carte impossible." };
      if (r.problem === "limit") return { ok: false, message: "Déjà 3 cartes des annonces sur 30 jours pour ce client : nouvel essai plus tard." };
      if (r.problem === "no_zone") return { ok: false, message: "Zone du client inconnue : lancez d’abord la carte de positions Google Maps." };
      if (r.problem === "no_keyword") return { ok: false, message: "Aucune recherche suivie : renseignez les recherches de la carte dans Concurrence → Réglages." };
      if (r.problem === "no_credit") return { ok: false, message: "Crédit DataForSEO épuisé : rechargez le compte." };
      if (r.capped) return { ok: false, message: "Plafond DataForSEO du mois atteint : carte reportée." };
      if (r.posted) return { ok: true, message: `${r.searches} recherches déposées : la carte des annonces s’affiche d’ici une heure dans Concurrence.` };
      return { ok: r.failed === 0, message: r.failed ? "Dépôt refusé par DataForSEO." : "Une carte est déjà en cours de relevé pour ce client." };
    }
    case "app-audit": { const r = await runAppAuditTick(now, productionAppAuditDeps(), { force: true }); return r.failed ? { ok: false, message: "Audit impossible (lecture en échec) : nouvel essai possible dans quelques minutes." } : { ok: true, message: r.findings ? `Terminé : ${r.findings} constat(s)${r.high ? ` dont ${r.high} bloquant(s)` : ""}, chacun avec une amélioration proposée.` : "Terminé : tout fonctionne, aucune amélioration urgente.", href: "/audit#application" }; }
    case "ai-architect": { const r = await runArchitectTick(now, productionArchitectDeps(), { clientId: need() }); return { ok: r.failed === 0 && !r.disabled, message: r.disabled ? "Architecte IA en pause avec l’Agent Rapport." : r.reports ? count(r, ["findings", "recommendations"]) : r.failed ? "Revue impossible pour ce client (lecture en échec)." : "IA coupée pour ce client (plafond 0 €) : aucune revue.", href: "/validation" }; }
    case "lighthouse": return { ok: true, message: count(await runLighthouseTick(now, { clientId: need() }), ["audited", "failed", "alerts"]), href: "/performance" };
    case "site-health": return { ok: true, message: count(await runSiteHealthTick(now, { clientId: need() }), ["checked", "failed", "alerts"]) };
    case "page-optimizer": { const r = await runPageOptimizerTick(now, { clientId: need() }); return { ok: !r.disabled && r.failed === 0, message: r.disabled ? "En pause avec l’Agent SEO." : r.failed ? "Aucune page du site n’a pu être lue." : count(r, ["checked", "alerts", "resolved", "proposals"]) }; }
    case "client-onboarding": return { ok: true, message: count(await runClientOnboardingTick(now, { clientId: need() }), ["checked", "complete", "alerts", "resolved"]) };
    case "local-citations": return { ok: true, message: count(await runLocalCitationsTick(now, undefined, { clientId: need() }), ["checked", "failed", "alerts", "resolved"]) };
    case "social-comments": return { ok: true, message: count(await runSocialCommentsTick(now, undefined, { clientId: need() }), ["checked", "failed", "alerts", "resolved"]) };
    case "social-replies": {
      const clientId = need();
      const r = await runSocialRepliesTick(now, undefined, { clientId, deadline: Date.now() + 55_000 });
      if (r.disabled) return { ok: false, message: r.disabled === "migration" ? "Migration 20261248000000_social_comment_replies à appliquer." : "Connexion Meta non configurée." };
      return { ok: r.failed === 0, message: count(r, ["newComments", "drafted", "published", "failed"]), href: `/commentaires?client=${clientId}` };
    }
    case "gbp-profile": return { ok: true, message: count(await runGbpProfileTick(now, undefined, { clientId: need() }), ["checked", "failed", "alerts", "resolved"]) };
    case "conversion-tracking": return { ok: true, message: count(await runConversionTrackingTick(now, { clientId: need() }), ["checked", "failed", "alerts", "resolved"]) };
    case "prospection-writer": return { ok: true, message: count(await runProspectingWriterTick({ deadline: Date.now() + 55_000 }), ["written", "template"]), href: "/acquisition" };
    case "prospection-email": return { ok: true, message: count(await runProspectingSendTick(new Date()), ["sent", "failed", "stopped"]), href: "/acquisition" };
    case "signatures": return { ok: true, message: count(await runSignaturesTick(new Date()), ["reminded", "expired", "failed"]), href: "/signatures" };
    case "leads": return { ok: true, message: count(await runLeadsTick(new Date(), { deadline: Date.now() + 50_000 }), ["processed", "followups", "auto_sent", "closed", "failed"]), href: "/leads" };
    case "prospection": return { ok: true, message: count(await runAcquisitionDiscoveryTick({ deadline: Date.now() + 50_000 }), ["runs"]), href: "/acquisition" };
    case "seo-analyze": case "monitoring": case "ads-monitor": case "veille": {
      const runType = task.covers.runType!;
      const automation = await automationFor(runType, task.scope === "global" ? null : need());
      if (!automation) return { ok: false, message: "Aucune tâche programmée de ce type pour ce client : activez le service sur la fiche client (Agents).", href: clientId ? `/clients/${clientId}?tab=agents` : "/agents" };
      // Même exécution que « Lancer maintenant » d'une automatisation : file des jobs, dédoublonnée à la minute.
      const r = await runNow(actor, { runType: automation.run_type as RunType, clientId: automation.client_id, agentId: automation.agent_id, automationId: automation.id, payload: (automation.config ?? {}) as Record<string, unknown>, dedupeKey: `auto-${automation.id}-${new Date().toISOString().slice(0, 16)}`, trigger: actor.kind === "assistant" ? "assistant" : "manual" });
      return { ok: r.ok, message: r.message ?? (r.ok ? "Lancé." : "Échec.") };
    }
    default: return { ok: false, message: "Cette tâche se lance depuis son écran.", href: task.href?.(clientId) };
  }
}

/** actor : l'administrateur (bouton) ou le Directeur après confirmation explicite de l'administrateur. */
export async function launch(actor: LaunchActor, taskId: unknown, clientIdInput: unknown): Promise<LaunchOutcome> {
  const task = launchTask(taskId);
  if (!task) return { ok: false, message: "Tâche inconnue." };
  const clientId = typeof clientIdInput === "string" && UUID.test(clientIdInput) ? clientIdInput : null;
  if (task.href) return { ok: true, message: "Ouverture de l’écran de lancement.", href: task.href(clientId) };
  if (task.scope === "client" && !clientId) return { ok: false, message: "Choisissez un client." };
  const scopedClient = task.scope === "global" ? null : clientId;
  // Verrou anti-doublon : même tâche, même client, moins de 2 minutes.
  const since = new Date(Date.now() - LOCK_MS).toISOString();
  const recent = await db().from("audit_logs").select("id").eq("action", "launch.started").contains("metadata", { task: task.id, client: scopedClient ?? "all" }).gte("created_at", since).limit(1);
  if (recent.error) return { ok: false, message: "Vérification du verrou impossible : rien n’a été lancé." };
  if (recent.data?.length) return { ok: false, message: "Déjà lancée il y a moins de 2 minutes pour ce client : patientez." };
  await writeAudit(actor, { action: "launch.started", resource_type: "launch", resource_id: scopedClient, metadata: { task: task.id, client: scopedClient ?? "all" } });
  try {
    const startedAt = new Date(Date.now() - 5_000).toISOString();
    const raw = await run(task, scopedClient, actor);
    const lines = raw.ok ? await details(task.id, scopedClient, startedAt).catch(() => []) : [];
    const href = raw.href ?? resultHref(task.id, scopedClient) ?? undefined;
    const outcome: LaunchOutcome = { ...raw, ...(href ? { href } : {}), ...(lines.length ? { details: lines } : {}) };
    await writeAudit(actor, { action: outcome.ok ? "launch.succeeded" : "launch.refused", resource_type: "launch", resource_id: scopedClient, metadata: { task: task.id, client: scopedClient ?? "all" } }).catch(() => undefined);
    return outcome;
  } catch {
    await writeAudit(actor, { action: "launch.failed", resource_type: "launch", resource_id: scopedClient, metadata: { task: task.id, client: scopedClient ?? "all" } }).catch(() => undefined);
    return { ok: false, message: "Échec du lancement. Réessayez dans quelques minutes ; le planificateur reprendra de toute façon au prochain passage." };
  }
}
