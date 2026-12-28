import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { checkCronAuthorization } from "@/lib/scheduler/cron-auth";
import { runTick } from "@/lib/scheduler/engine";
import { claimSchedulerRun, finishSchedulerRun, stepCounts, type SchedulerStep, type SchedulerStepName } from "@/lib/scheduler/heartbeat";
import { ensureGlobalAgents } from "@/lib/services/domain";
import { flushPushNotifications } from "@/lib/notifications/push";
import { runDailyAuditNotice } from "@/lib/agency/daily-audit-service";
import { syncQontoInvoices } from "@/lib/finance/qonto";
import { runMonthlyClientReports } from "@/lib/reports/monthly-send";
import { syncDueSearchConsole } from "@/lib/integrations/search-console/sync";
import { syncDueGoogleAnalytics } from "@/lib/integrations/google-analytics/sync";
import { ingestionEnabled, processMediaBatch, purgeExpiredPersonalData } from "@/lib/whatsapp/service";
import { runVisualAgentTick } from "@/lib/visual-agent/service";
import { runVideoAgentTick } from "@/lib/video-agent/service";
import { runBlogAgentTick } from "@/lib/blog-agent/service";
import { runAcquisitionDiscoveryTick } from "@/lib/acquisition/background";
import { runProspectingSendTick } from "@/lib/acquisition/send-service";
import { runProspectingWriterTick } from "@/lib/acquisition/writer-service";
import { runMediaIntelligenceTick } from "@/lib/media-intelligence/service";
import { prepareApprovedDeliveries, runScheduledPreparation } from "@/lib/publications/automation/scheduled";
import { runAutoApproval } from "@/lib/publications/automation/auto-approval";
import { runMonthlyBatch } from "@/lib/publications/automation/monthly-batch";
import { processScheduledDuePublications } from "@/lib/publications/delivery/registry";
import { purgeExportImports } from "@/lib/whatsapp/export-import";
import { runHarnessControl } from "@/lib/harness/control-service";
import { runAutoDecisions } from "@/lib/review/auto-decisions";
import { runLighthouseTick } from "@/lib/performance/weekly";
import { runPhotoAgentTick } from "@/lib/publications/photo-agent/service";
import { fillDraftsFromLibrary } from "@/lib/publications/library-fill/service";
import { collectPublicationStats } from "@/lib/publications/stats/service";
import { runSiteHealthTick } from "@/lib/site-health/service";
import { runConversionTrackingTick } from "@/lib/conversion-tracking/service";
import { runGbpProfileTick } from "@/lib/gbp-profile/service";
import { runBillingFollowupTick } from "@/lib/billing-followup/service";
import { runSocialCommentsTick } from "@/lib/social-comments/service";
import { runSocialRepliesTick } from "@/lib/social-replies/service";
import { runLocalCitationsTick } from "@/lib/local-citations/service";
import { runPageOptimizerTick } from "@/lib/page-optimizer/service";
import { runClientOnboardingTick } from "@/lib/client-onboarding/service";
import { runSignaturesTick } from "@/lib/signatures/service";
import { runLocalSeoTick } from "@/lib/local-seo/service";
import { runLocalCompetitionTick } from "@/lib/local-competition/service";
import { runLocalGeogridTick } from "@/lib/local-geogrid/service";
import { runCompetitorStrategyTick } from "@/lib/competitor-strategy/service";
import { runAiModeTick } from "@/lib/ai-mode/service";
import { runCompetitorWatchTick } from "@/lib/competitor-watch/service";
import { runArchitectTick } from "@/lib/architect/service";
import { runGoogleReviewsTick } from "@/lib/reviews/service";
import { runLeadsTick } from "@/lib/leads/service";
import { runOfflineConversionsTick } from "@/lib/ads/offline-conversions-service";
import { runAppAuditTick } from "@/lib/app-audit/service";
import { STEP_MINIMUM_MS as minimumMs } from "@/lib/scheduler/step-budgets";

// Déclencheur serveur-à-serveur : jamais de session navigateur, uniquement CRON_SECRET.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Échéance partagée du passage (maxDuration) : chaque étape indique le temps minimal qu'il lui faut ; s'il reste
// moins, elle est sautée (« skipped ») plutôt que coupée par la plateforme. Marge pour répondre et écrire le battement.
const MARGIN_MS = 15_000;
const AUTOMATIONS_BUDGET_MS = 120_000;
const isDisabled = (value: unknown) => typeof value === "object" && value !== null && Boolean((value as { disabled?: unknown }).disabled);

async function handle(request: Request) {
  const auth = checkCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET);
  const headers = { "Cache-Control": "no-store" };
  if (!auth.ok) return NextResponse.json({ error: auth.status === 503 ? "scheduler_not_configured" : "unauthorized" }, { status: auth.status, headers });
  const startedAt = new Date(), deadline = startedAt.getTime() + maxDuration * 1000 - MARGIN_MS;
  const steps: Partial<Record<SchedulerStepName, SchedulerStep>> = {};
  // One atomic database lease per scheduler tick. Duplicate triggers never run the steps twice.
  const lock = await claimSchedulerRun(startedAt).catch(() => "unavailable" as const);
  if (lock === "busy") return NextResponse.json({ ok: true, skipped: "running" }, { status: 200, headers });
  if (lock === "unavailable") {
    // Retention cleanup is idempotent and remains permitted when the database lock is unavailable.
    await purgeExportImports().catch(() => console.error("[scheduler] Purge des exports WhatsApp différée."));
    return NextResponse.json({ ok: false, error: "scheduler_lock_unavailable" }, { status: 503, headers });
  }
  // Chaque étape est isolée dans son propre try : un échec (ou un saut faute de temps) n'empêche jamais les suivantes.
  async function step<T>(name: SchedulerStepName, work: () => Promise<T>, label: string): Promise<T | { unavailable: true } | { skipped: "deadline" }> {
    const begin = Date.now();
    if (deadline - begin < minimumMs[name]) { steps[name] = { status: "skipped", ms: 0 }; return { skipped: "deadline" }; }
    try {
      const result = await work();
      steps[name] = { status: isDisabled(result) ? "disabled" : "ok", ms: Date.now() - begin, counts: stepCounts(result) };
      return result;
    } catch {
      console.error(`[scheduler] ${label}`);
      steps[name] = { status: "failed", ms: Date.now() - begin };
      return { unavailable: true };
    }
  }
  // Imports d'export WhatsApp, en premier : la conservation de 24 h des archives (conversation complète) ne doit jamais
  // dépendre des autres étapes. Archives expirées ou terminées supprimées, fichiers orphelins balayés ; les photos restent.
  const whatsappExports = await step("whatsapp_exports", () => purgeExportImports(), "Purge des exports WhatsApp différée.");
  // Jobs d'automatisation bornés (#47) : 5 jobs de 60 s au pire occuperaient tout le passage et feraient sauter l'envoi des
  // publications dues ; un job ne démarre que s'il peut finir dans les AUTOMATIONS_BUDGET_MS premières secondes.
  const summary = await step("automations", () => runTick(`cron-${randomUUID().slice(0, 8)}`, new Date(), { ensureGlobal: (actor) => ensureGlobalAgents(actor), jobDeadline: Math.min(deadline, startedAt.getTime() + AUTOMATIONS_BUDGET_MS) }), "Automatisations différées.");
  // Publications (socle lot 6), avant les étapes lourdes pour tenir l'heure prévue : diffusions des publications
  // approuvées par un humain, puis un envoi dû au plus. Désactivé tant que PUBLICATIONS_SCHEDULED_DELIVERY ≠ « enabled ».
  // Validation automatique des clients qui l'ont activée (défaut d'accord N heures avant le créneau), juste avant la
  // préparation des diffusions pour qu'une publication validée ainsi parte dans le même passage si son heure est venue.
  // Cycle mensuel : avis mensuel (une notification le 1er au soir) et images IA validées avec le lot après la date limite.
  const autoApproval = await step("publication_auto_approval", async () => ({ ...await runAutoApproval(new Date()), monthly: await runMonthlyBatch(new Date()).catch(() => null) }), "Validation automatique des publications différée.");
  const delivery = await step("publication_delivery_prepare", () => prepareApprovedDeliveries(process.env), "Diffusion des publications différée.");
  // Envois dus bornés par l'échéance du passage (#47) : premier envoi libre, suivants seulement s'ils tiennent dans le temps restant.
  const due = await step("publication_delivery_send", () => processScheduledDuePublications(process.env, undefined, { deadline }), "Envoi des publications différé.");
  // Paiements clients : copie des factures Qonto (lecture seule, toutes les 2 h au plus), juste avant l'audit de midi.
  const qontoPayments = await step("qonto_payments", () => syncQontoInvoices(new Date()), "Synchro des factures Qonto différée.");
  // Agent Facturation : une fois par jour dès 9 h, factures échues (relance prête à envoyer) et facture du mois manquante.
  const billingFollowup = await step("billing_followup", () => runBillingFollowupTick(new Date()), "Suivi de facturation différé.");
  // Audit du jour : une seule notification à 12 h (Paris) avec l'état de tous les clients, avant l'envoi des push.
  const dailyAudit = await step("daily_audit", () => runDailyAuditNotice(new Date()), "Audit du jour différé.");
  const push = await step("push", () => flushPushNotifications(), "Notifications push différées.");
  // Chef d'orchestre : contrôle quotidien de chaque client (une fois par jour dès 7 h) ; ouvre ou résout des incidents internes.
  const harnessControl = await step("harness_control", () => runHarnessControl(new Date()), "Contrôle du chef de projet différé.");
  // Décisions automatiques : ce qui n'est pas crucial (rapports internes à relire) n'attend plus l'administrateur. Rien n'est envoyé.
  const autoDecisions = await step("auto_decisions", () => runAutoDecisions(new Date()), "Décisions automatiques différées.");
  // Rapport global du mois envoyé seul à chaque client (le 1er dès 9 h, rattrapage jusqu'au 5), après l'approbation automatique.
  const monthlyClientReports = await step("monthly_client_reports", () => runMonthlyClientReports(new Date()), "Envoi des rapports mensuels différé.");
  // Agent Leads, tôt dans le passage (la rapidité fait gagner le chantier) : demandes reçues non encore traitées,
  // relances dues (lundi-samedi, 9 h-19 h), clôture sans réponse et purge des demandes de plus de 3 ans.
  // Puis les demandes qualifiées et les signatures partent vers Google Ads (conversions hors ligne, verrouillé par défaut).
  const leads = await step("leads", async () => {
    const tick = await runLeadsTick(new Date(), { deadline: Math.min(deadline, Date.now() + 50_000) });
    const adsConversions = await runOfflineConversionsTick(new Date()).catch(() => ({ unavailable: true as const }));
    return { ...tick, adsConversions };
  }, "Agent Leads différé.");
  // Agent Envoi prospection : quelques e-mails approuvés par passage, en heures de bureau, au rythme du préchauffage du
  // domaine dédié ; arrêt automatique sur plainte ou rebonds. Rien ne part tant que l'espace n'est pas activé.
  const acquisitionSend = await step("acquisition_send", () => runProspectingSendTick(new Date()), "Envoi de prospection différé.");
  // Agent Rédacteur prospection : quelques brouillons personnalisés par passage (faits vérifiés), budget borné.
  const acquisitionWriter = await step("acquisition_writer", () => runProspectingWriterTick({ deadline: Math.min(deadline, Date.now() + 60_000) }), "Rédaction de prospection différée.");
  // Synchro quotidienne Search Console : une exécution par client et par jour (verrou en base), budget borné.
  const searchConsole = await step("search_console", () => syncDueSearchConsole(new Date()), "Synchro Search Console différée.");
  // Synchro quotidienne Google Analytics 4 (30 jours terminés la veille) : lue par l'Agent SEO et l'Agent Google Ads.
  const googleAnalytics = await step("google_analytics", () => syncDueGoogleAnalytics(new Date()), "Synchro Google Analytics différée.");
  // Agent SEO : référencement local hebdomadaire (statistiques et avis des fiches Google), deux fiches au plus par passage.
  const localSeo = await step("local_seo", () => runLocalSeoTick(new Date()), "Relevé des fiches Google différé.");
  // Agent SEO : concurrence locale hebdomadaire (Google Places, DataForSEO si configuré), deux clients au plus par passage.
  const localCompetition = await step("local_competition", () => runLocalCompetitionTick(new Date()), "Relevé de la concurrence locale différé.");
  // Agent SEO : carte de positions Google Maps (DataForSEO, 49 points), une recherche par passage.
  const localGeogrid = await step("local_geogrid", () => runLocalGeogridTick(new Date()), "Carte de positions différée.");
  // Agent Stratège concurrence : plan d'attaque (communes gagnées, à portée, à conquérir) dès qu'une nouvelle carte existe.
  const competitorStrategy = await step("competitor_strategy", () => runCompetitorStrategyTick(new Date()), "Plan d'attaque concurrence différé.");
  // Agent SEO : positions Google, AI Overview (hebdomadaire) et AI Mode (mensuel), un client suivi par passage.
  const aiMode = await step("ai_mode", () => runAiModeTick(new Date()), "Relevé Google AI Mode différé.");
  // Agent Avis Google : relevé des avis toutes les 2 heures (3 clients au plus), alerte immédiate sur un avis négatif,
  // brouillons de réponse, réponses validées ou positives (règle du client) publiées, demandes d'avis dues envoyées.
  const googleReviews = await step("google_reviews", () => runGoogleReviewsTick(new Date(), undefined, { deadline: Math.min(deadline, Date.now() + 110_000) }), "Agent Avis Google différé.");
  // Agent Veille concurrence : rapport mensuel d'un client local dû par passage (Maps, Google, annonces, sitemaps).
  const competitorWatch = await step("competitor_watch", () => runCompetitorWatchTick(new Date()), "Veille concurrence différée.");
  // Architecte IA : revue hebdomadaire (lundi dès 6 h) d'un client dont l'IA est active ; propositions « À valider », rien d'appliqué.
  const aiArchitect = await step("ai_architect", () => runArchitectTick(new Date()), "Revue de l'Architecte IA différée.");
  // Agent Audit application : audit hebdomadaire de CODE-V OS (lundi dès 7 h), lecture seule, sans IA ; rien d'appliqué.
  const appAudit = await step("app_audit", () => runAppAuditTick(new Date()), "Audit hebdomadaire de l'application différé.");
  // Agent Monitoring : audit Lighthouse hebdomadaire (4 catégories, mobile + ordinateur), un site dû par passage, la nuit.
  const lighthouse = await step("lighthouse", () => runLighthouseTick(new Date()), "Audit Lighthouse différé.");
  // Reprises WhatsApp → Drive : vide la file (médias disponibles 7 jours chez Meta) et applique la conservation.
  const whatsapp = await step("whatsapp", async () => ingestionEnabled() ? { ...await processMediaBatch({ kind: "system", worker: "whatsapp-scheduler" }, 20, 60000), retention: await purgeExpiredPersonalData() } : { disabled: true }, "Import WhatsApp différé.");
  // Agent Visuels : au plus un visuel par client dû (clients qui l'ont activé), déposé dans son Drive avant la synchro.
  const visualAgent = await step("visual_agent", () => runVisualAgentTick(new Date()), "Agent Visuels différé.");
  // Photothèque intelligente : classement borné des clients qui l'ont activé et purge des rejets expirés. Jamais de publication.
  const mediaIntelligence = await step("media_intelligence", () => runMediaIntelligenceTick(), "Classement de la photothèque différé.");
  // Préparation IA bornée des clients en préparation automatique : brouillons soumis « À valider », jamais approuvés.
  // Aucune préparation IA ne démarre sans le temps de son pire cas avant l'échéance du passage (#47).
  const publicationPreparation = await step("publication_preparation", () => runScheduledPreparation(new Date(), undefined, { deadline }), "Préparation des publications différée.");
  // Agent Photo : d'abord une vraie photo de la photothèque pour les brouillons restés sans photo (soumis « À valider »,
  // sans IA) ; ensuite seulement, pour ceux qui n'en ont toujours pas, au plus 2 images d'illustration générées, chacune
  // soumise à la validation de l'administrateur (Publications → Images à valider). Jamais attachée ni publiée sans son accord.
  const publicationPhoto = await step("publication_photo", async () => {
    const library = await fillDraftsFromLibrary(new Date()).catch(() => { console.error("[scheduler] Photos de la photothèque différées."); return null; });
    const photo = await runPhotoAgentTick(new Date());
    // Agent Photo IA coupé (pas de clé) : l'étape reste « ok » quand la photothèque a travaillé.
    return { ...photo, ...(library?.attached ? { disabled: undefined } : {}), library };
  }, "Agent Photo différé.");
  // Agent Contrôle et diffusion : relevé des statistiques des posts diffusés (lecture seule, 15 posts au plus par passage).
  const publicationStats = await step("publication_stats", () => collectPublicationStats(), "Relevé des statistiques des publications différé.");
  // Agent Blog : publie les articles arrivés à échéance (et lance leur relais), puis rédige au plus un article.
  const blogAgent = await step("blog_agent", () => runBlogAgentTick(new Date()), "Agent Blog différé.");
  // Agent Prospection : avance d'environ 50 s la plus ancienne recherche en tâche de fond (Sirene, OSM, BODACC, sites web).
  const acquisitionDiscovery = await step("acquisition_discovery", () => runAcquisitionDiscoveryTick({ deadline }), "Agent Prospection différé.");
  // Agent Vidéo, en dernier (rendu de 10 à 60 s) : au plus une vidéo par passage, rangée dans le Studio, jamais publiée.
  const videoAgent = await step("video_agent", () => runVideoAgentTick(new Date()), "Agent Vidéo différé.");
  // Agent Monitoring, en tout dernier et la nuit seulement : santé technique hebdomadaire (certificat, domaine, DNS, sitemap,
  // pages, indexation), un site par passage ; ne retarde jamais la préparation ni l'envoi des publications.
  const siteHealth = await step("site_health", () => runSiteHealthTick(new Date()), "Contrôle de santé technique différé.");
  // Agent Mesure des conversions : un client par passage, une fois par jour dès 6 h (site, Tag Manager, Google Ads en
  // lecture seule, demandes reçues). Ne modifie rien ; ouvre un incident par écart de mesure.
  const conversionTracking = await step("conversion_tracking", () => runConversionTrackingTick(new Date()), "Contrôle de la mesure des conversions différé.");
  // Agent Fiche Google : une fiche par passage, une fois par semaine (épingle, statut, téléphone, site, horaires,
  // description, catégories, services). Lecture seule ; ouvre un incident par écart.
  const gbpProfile = await step("gbp_profile", () => runGbpProfileTick(new Date()), "Audit des fiches Google différé.");
  // Agent Messages et commentaires : un client toutes les 6 h, commentaires Facebook / Instagram sans réponse de la Page
  // (lecture seule, aucun texte conservé). Ne répond jamais.
  const socialComments = await step("social_comments", () => runSocialCommentsTick(new Date()), "Relevé des commentaires différé.");
  // Agent Messages et commentaires, volet réponses : relevé horaire par client, réponse rédigée dans le ton du client,
  // publiée seule pour un compliment après le délai choisi ; questions, prix et critiques attendent la validation.
  const socialReplies = await step("social_replies", () => runSocialRepliesTick(new Date(), undefined, { deadline: Math.min(deadline, Date.now() + 100_000) }), "Réponses aux commentaires différées.");
  // Agent Citations locales : un client par passage, une fois par mois (6 recherches DataForSEO dans le plafond existant).
  const localCitations = await step("local_citations", () => runLocalCitationsTick(new Date()), "Contrôle des annuaires différé.");
  // Agent Documents à signer : relances (J+3, J+7, heures de bureau) et expiration des liens ; rien ne part sans document envoyé.
  const signatures = await step("signatures", () => runSignaturesTick(new Date()), "Relances des documents à signer différées.");
  // Agent Optimisation des pages : un site par passage, chaque semaine (balises des pages les plus vues ; IA seulement si le plafond du client est ouvert).
  const pageOptimization = await step("page_optimization", () => runPageOptimizerTick(new Date()), "Optimisation des pages différée.");
  // Agent Mise en route : une fois par jour dès 8 h, ce qui manque à chaque client pour que ses services tournent seuls (base seulement).
  const clientOnboarding = await step("client_onboarding", () => runClientOnboardingTick(new Date()), "Contrôle de mise en route différé.");
  await finishSchedulerRun({ startedAt, finishedAt: new Date(), steps }).catch(() => false);
  const ok = !Object.values(steps).some((s) => s?.status === "failed");
  return NextResponse.json({ ok, ...(summary && typeof summary === "object" ? summary : {}), push, dailyAudit, qontoPayments, billingFollowup, searchConsole, googleAnalytics, localSeo, localCompetition, localGeogrid, competitorStrategy, aiMode, googleReviews, competitorWatch, aiArchitect, appAudit, lighthouse, siteHealth, conversionTracking, gbpProfile, socialComments, socialReplies, localCitations, pageOptimization, clientOnboarding, signatures, whatsapp, mediaIntelligence, publications: { autoApproval, delivery, due }, visualAgent, blogAgent, acquisitionDiscovery, acquisitionSend, acquisitionWriter, videoAgent, publicationPreparation, publicationPhoto, publicationStats, whatsappExports, harnessControl, autoDecisions, monthlyClientReports, leads, steps },
    { status: steps.automations?.status === "failed" ? 500 : 200, headers });
}

export const GET = handle;
export const POST = handle;
