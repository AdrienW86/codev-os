// Lancement manuel (pur) : chaque tâche d'agent peut être déclenchée tout de suite par l'administrateur, pour un client
// ou pour tous. Un lancement passe par le même code que le planificateur (mêmes gardes : agent actif, budget IA,
// Agent Contrôle, confirmations cruciales). Les tâches dont l'écran de lancement existe déjà renvoient vers lui.
import type { HarnessAgentId } from "@/lib/harness/charter";

export type LaunchScope = "client" | "global" | "client-or-global";
export type LaunchTask = {
  id: string;
  agent: HarnessAgentId;
  label: string;
  /** Ce que fait le lancement, en une phrase. */
  effect: string;
  scope: LaunchScope;
  /** Étape du planificateur ou type d'exécution couvert (cohérence avec la charte). */
  covers: { step?: string; runType?: string };
  /** Lancement payant (fournisseur facturé à l'appel) : confirmation explicite avant de lancer. */
  paid?: boolean;
  /** Écran existant où se fait le lancement (paramètres à choisir, aperçu) ; sinon lancement direct. */
  href?: (clientId: string | null) => string;
};

export const launchTasks: readonly LaunchTask[] = [
  { id: "harness-control", agent: "director", label: "Contrôle du chef de projet", effect: "Vérifie maintenant chaque client (semaine de publications, connexions, retards) et ouvre ou résout les alertes.", scope: "global", covers: { step: "harness_control" } },
  { id: "ai-architect", agent: "architect", label: "Revue de l’Architecte IA", effect: "Revoit maintenant la semaine de l’équipe d’agents du client (coûts IA, échecs, doublons) et dépose ses propositions dans « À valider ». Un appel IA court, rien n’est appliqué.", scope: "client", covers: { step: "ai_architect" } },
  { id: "billing-followup", agent: "billing", label: "Suivre les factures", effect: "Relit maintenant les factures Qonto déjà synchronisées : factures échues (relance proposée) et facture du mois manquante. Rien n’est envoyé.", scope: "global", covers: { step: "billing_followup" } },
  { id: "app-audit", agent: "app-audit", label: "Audit de l’application", effect: "Vérifie maintenant que toute l’application fonctionne (planificateur, agents, connexions, files, automatisations) et propose une amélioration pour chaque problème. Sans IA, rien n’est corrigé ni appliqué.", scope: "global", covers: { step: "app_audit" } },
  { id: "auto-decisions", agent: "report", label: "Décisions automatiques", effect: "Approuve les rapports internes à relire et archive les remplacés. Rien n’est envoyé.", scope: "global", covers: { step: "auto_decisions" } },
  { id: "report-generate", agent: "report", label: "Générer un rapport", effect: "Ouvre les rapports pour générer le rapport hebdomadaire ou mensuel d’un client.", scope: "client-or-global", covers: { runType: "report.generate" }, href: () => "/reports" },
  { id: "ads-report", agent: "report", label: "Rapport Google Ads", effect: "Ouvre les réglages du rapport Google Ads récurrent du client.", scope: "client", covers: { runType: "ads.report.prepare" }, href: () => "/advertising" },
  { id: "publication-preparation", agent: "publications", label: "Préparer les prochaines publications", effect: "Ouvre la préparation du client : l’agent rédige les prochaines publications, à valider ou validées automatiquement.", scope: "client", covers: { step: "publication_preparation" }, href: (id) => (id ? `/clients/${id}?tab=publications` : "/publications") },
  { id: "publication-photo", agent: "publication-photo", label: "Proposer les images manquantes", effect: "Génère une image pour les publications préparées sans photo. Chaque image attend votre validation.", scope: "global", covers: { step: "publication_photo" } },
  { id: "publication-stats", agent: "publication-check", label: "Relever les statistiques des publications", effect: "Relève maintenant les statistiques des publications diffusées.", scope: "global", covers: { step: "publication_stats" } },
  { id: "blog", agent: "blog", label: "Écrire un article de blog", effect: "Rédige un article maintenant, selon les réglages de l’Agent Blog du client.", scope: "client", covers: { step: "blog_agent" } },
  { id: "visual", agent: "visual", label: "Créer un visuel", effect: "Crée un visuel maintenant, selon les réglages de l’Agent Visuels du client.", scope: "client", covers: { step: "visual_agent" } },
  { id: "video", agent: "video", label: "Monter une vidéo", effect: "Monte une vidéo maintenant à partir des photos publiables du client.", scope: "client", covers: { step: "video_agent" } },
  { id: "media-library", agent: "media-library", label: "Synchroniser et classer la photothèque", effect: "Importe les nouvelles photos du Drive du client et les classe.", scope: "client", covers: { step: "media_intelligence" } },
  { id: "seo-analyze", agent: "seo", label: "Analyse SEO", effect: "Lance maintenant l’analyse SEO programmée du client.", scope: "client", covers: { runType: "seo.analyze" } },
  { id: "search-console", agent: "seo", label: "Synchroniser Search Console", effect: "Récupère les 28 derniers jours de Search Console du client.", scope: "client", covers: { step: "search_console" } },
  { id: "google-analytics", agent: "seo", label: "Synchroniser Google Analytics", effect: "Récupère les dernières statistiques GA4 du client.", scope: "client", covers: { step: "google_analytics" } },
  { id: "local-seo", agent: "seo", label: "Relever la fiche Google", effect: "Relève maintenant les statistiques et avis de la fiche Google du client.", scope: "client", covers: { step: "local_seo" } },
  { id: "local-competition", agent: "seo", label: "Relever la concurrence locale", effect: "Relève maintenant les concurrents locaux du client.", scope: "client", covers: { step: "local_competition" } },
  { id: "local-geogrid", agent: "seo", label: "Carte de positions Google Maps", effect: "Relève la grille 7 × 7 des positions Maps du client (appels DataForSEO facturés).", scope: "client", covers: { step: "local_geogrid" }, paid: true },
  { id: "competitor-strategy", agent: "seo", label: "Plan d’attaque concurrence", effect: "Recalcule tout de suite, à partir des dernières cartes Google Maps, les communes gagnées, à portée et à conquérir du client (gratuit : aucune recherche DataForSEO).", scope: "client", covers: { step: "competitor_strategy" } },
  { id: "google-reviews", agent: "reviews", label: "Relever les avis Google", effect: "Relève maintenant les avis de la fiche Google du client et rédige les réponses manquantes. Rien n’est publié sans votre validation (sauf règle des avis positifs choisie pour ce client).", scope: "client", covers: { step: "google_reviews" } },
  { id: "monitoring", agent: "monitoring", label: "Vérifier les sites", effect: "Lance maintenant la vérification programmée des sites du client.", scope: "client", covers: { runType: "monitoring.check_sites" } },
  { id: "lighthouse", agent: "monitoring", label: "Audit Lighthouse", effect: "Audite maintenant le site du client (mobile et ordinateur), même en journée.", scope: "client", covers: { step: "lighthouse" } },
  { id: "site-health", agent: "monitoring", label: "Santé technique du site", effect: "Vérifie maintenant certificat, domaine, DNS, robots des IA, sitemap et indexation du site du client, et relit ses pages pour les liens internes et les pages locales.", scope: "client", covers: { step: "site_health" } },
  { id: "social-comments", agent: "social-comments", label: "Relever les commentaires sans réponse", effect: "Lit maintenant les commentaires des posts Facebook et Instagram du client et signale ceux sans réponse.", scope: "client", covers: { step: "social_comments" } },
  { id: "social-replies", agent: "social-comments", label: "Préparer les réponses aux commentaires", effect: "Relève maintenant les commentaires récents des posts Facebook et Instagram du client et rédige les réponses. Seules les réponses aux compliments partent seules, après le délai choisi ; le reste attend votre validation dans Commentaires.", scope: "client", covers: { step: "social_replies" } },
  { id: "page-optimizer", agent: "page-optimizer", label: "Optimiser les pages du site", effect: "Lit maintenant les pages les plus vues du site du client et contrôle titres, descriptions et H1 ; propose des réécritures si l’IA est ouverte pour ce client. Ne modifie rien.", scope: "client", covers: { step: "page_optimization" } },
  { id: "client-onboarding", agent: "client-onboarding", label: "Vérifier la mise en route", effect: "Vérifie maintenant ce qui manque au client pour que ses services tournent seuls (connexions, fiche, formulaire). Ne règle rien.", scope: "client", covers: { step: "client_onboarding" } },
  { id: "local-citations", agent: "local-citations", label: "Vérifier les annuaires", effect: "Cherche maintenant la fiche du client sur 6 annuaires et compare le téléphone à la fiche Google (6 recherches DataForSEO facturées). Ne modifie rien.", scope: "client", covers: { step: "local_citations" }, paid: true },
  { id: "gbp-profile", agent: "gbp-profile", label: "Auditer la fiche Google", effect: "Lit maintenant la fiche Google du client et vérifie épingle, téléphone, site, horaires, description et catégories. Ne modifie rien.", scope: "client", covers: { step: "gbp_profile" } },
  { id: "conversion-tracking", agent: "conversion-tracking", label: "Vérifier la mesure des conversions", effect: "Contrôle maintenant la balise Google Ads du site, Tag Manager, les conversions comptées et les demandes reçues du client. Ne modifie rien.", scope: "client", covers: { step: "conversion_tracking" } },
  { id: "ads-monitor", agent: "google-ads", label: "Analyse Google Ads", effect: "Lance maintenant l’analyse programmée des campagnes du client. Aucune modification sans votre accord.", scope: "client", covers: { runType: "ads.monitor" } },
  { id: "signatures", agent: "signatures", label: "Relancer les documents à signer", effect: "Envoie maintenant les relances dues des documents en attente de signature (J+3, J+7, heures de bureau) et clôt les liens expirés. N’envoie aucun nouveau document.", scope: "global", covers: { step: "signatures" } },
  { id: "leads", agent: "leads", label: "Traiter les demandes de devis", effect: "Qualifie maintenant les demandes reçues non traitées et prépare les relances dues (envoyées seules pour les clients en réponse automatique).", scope: "global", covers: { step: "leads" } },
  { id: "prospection", agent: "prospection", label: "Recherche de prescripteurs", effect: "Fait avancer les recherches de prescripteurs en cours ; une nouvelle zone se lance depuis Acquisition.", scope: "global", covers: { step: "acquisition_discovery" } },
  { id: "prospection-writer", agent: "prospection-writer", label: "Rédiger les e-mails personnalisés", effect: "Réécrit maintenant quelques brouillons demandés en rédaction personnalisée (faits vérifiés). Rien n’est envoyé.", scope: "global", covers: { step: "acquisition_writer" } },
  { id: "prospection-email", agent: "prospection-email", label: "Envoyer la prospection approuvée", effect: "Envoie maintenant les e-mails approuvés dus, dans les créneaux de bureau et au rythme du préchauffage ; rien hors créneau ni au-delà du quota.", scope: "global", covers: { step: "acquisition_send" } },
  { id: "newsletter", agent: "newsletter", label: "Préparer une newsletter", effect: "Ouvre les newsletters pour en générer une. L’envoi reste à votre validation.", scope: "client-or-global", covers: {}, href: () => "/emailing" },
  { id: "ai-mode", agent: "seo", label: "Visibilité dans les IA (AI Mode, ChatGPT, Gemini, Claude)", effect: "Pose maintenant les 3 recherches suivies du client à Google AI Mode, ChatGPT, Gemini et Claude et note s'il est nommé et si son site est cité. Appels DataForSEO facturés, dans le plafond du mois.", scope: "client", covers: { step: "ai_mode" } },
  { id: "competitor-watch", agent: "competitor-watch", label: "Veille concurrence du mois", effect: "Prépare maintenant le rapport de veille des concurrents du client et dépose le relevé des positions Google de la semaine (20 recherches DataForSEO au plus, quelques centimes, si configuré).", scope: "client", covers: { step: "competitor_watch" }, paid: true },
  { id: "ads-map", agent: "competitor-watch", label: "Carte des annonces Google", effect: "Pose les 3 recherches suivies du client à Google depuis 25 points de sa zone (5 × 5, tous les 6 km) et note qui affiche une annonce Google Ads et où. 75 recherches DataForSEO, environ 0,09 $, résultats d’ici une heure.", scope: "client", covers: { step: "competitor_watch" }, paid: true },
  { id: "veille", agent: "veille", label: "Actualiser la veille", effect: "Récupère maintenant les dernières actualités tech, IA, SEO et Ads.", scope: "global", covers: { runType: "news.fetch" } },
];

export const launchTask = (id: unknown): LaunchTask | null => (typeof id === "string" ? launchTasks.find((t) => t.id === id) ?? null : null);

/** Étapes du planificateur volontairement absentes : la diffusion part à son créneau (« Publier maintenant » par publication). */
export const NOT_LAUNCHABLE_STEPS: readonly string[] = ["publication_auto_approval", "publication_delivery_prepare", "publication_delivery_send", "qonto_payments", "daily_audit", "monthly_client_reports", "push", "whatsapp", "whatsapp_exports", "automations"];
