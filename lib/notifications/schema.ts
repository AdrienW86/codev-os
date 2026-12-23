import { z } from "zod";
export const categories = ["report_ready", "analysis_completed", "analysis_failed", "incident", "delivery_failed", "media_received", "media_missing", "publication_review", "blog_scheduled", "negative_review", "ads_alert", "site_performance", "local_rank", "daily_audit", "keyword_rank"] as const;
export const notificationLabels: Record<(typeof categories)[number], string> = { report_ready: "Rapport prêt à relire", analysis_completed: "Analyse terminée", analysis_failed: "Analyse en échec", incident: "Incident important", delivery_failed: "Publication ou envoi en échec", media_received: "Nouveaux médias WhatsApp", media_missing: "Photo manquante pour une publication", publication_review: "Publications du mois à valider", blog_scheduled: "Article de blog prévu demain", negative_review: "Avis Google négatif à traiter", ads_alert: "Campagne Google Ads en difficulté", site_performance: "Test de performance du site mauvais", local_rank: "Fiche Google : place gagnée ou perdue", daily_audit: "Audit du jour de tous les clients", keyword_rank: "Classement Google du jour par mot clé" };
// Règle de l'utilisateur (2026-11-20) : on ne notifie (cloche, liste, push) que deux choses.
// 1. Une publication (ou un envoi à un client) en échec, ou un créneau qui n'a pas pu être préparé.
// 2. L'avis mensuel « publications du mois à valider par lot » (clé monthly-review:<AAAA-MM>).
// 3. (2026-11-28, Agent Avis Google validé par l'administrateur) Un avis Google de 3 étoiles ou moins, tout de suite.
// 4. (2026-12-03, demande de l'administrateur) Une défaillance par service : campagne Google Ads en difficulté (peu de clics
//    pour son budget, CPC en forte hausse, dépense sans conversion…), test Lighthouse mauvais, fiche Google qui gagne ou
//    perd une place dans le classement local.
// 5. (2026-12-03, demande de l'administrateur) L'audit du jour à 12 h : une notification, tous les clients, une solution par problème.
// 6. (2026-12-16, demande de l'administrateur) Le classement Google du jour par mot clé Google Ads : une notification par
//    client et par jour, avec le nombre de changements (client qui monte ou recule, annonce disparue, nouveau concurrent).
// Tout le reste (publication à valider au fil de l'eau, photo manquante, médias reçus, article prévu, rapport prêt,
// analyse terminée ou en échec, incidents) reste visible dans l'application, sans notification.
export const alertCategories = ["delivery_failed", "publication_review", "negative_review", "ads_alert", "site_performance", "local_rank", "daily_audit", "keyword_rank"] as const satisfies readonly (typeof categories)[number][];
export const isAlertCategory = (value: unknown): value is (typeof alertCategories)[number] => (alertCategories as readonly unknown[]).includes(value);
export const MONTHLY_REVIEW_PREFIX = "monthly-review:";
/**
 * Règle de l'administrateur (2026-12-17) : une alerte non traitée sous 3 jours ne réclame plus son attention (l'audit
 * du jour reprend ce qui reste à régler). Elle reste dans la liste, comptée comme lue.
 */
export const ALERT_STALE_MS = 3 * 86_400_000;
export const isStaleAlert = (createdAt: string | null | undefined, now = Date.now()) => {
  const at = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(at) && now - at > ALERT_STALE_MS;
};
/** Une ligne admin_notifications mérite-t-elle une notification ? « À valider » : seulement l'avis mensuel. */
export function isNotifiable(row: { category?: string | null; event_key?: string | null }) {
  if (row.category === "delivery_failed" || row.category === "negative_review" || row.category === "ads_alert" || row.category === "site_performance" || row.category === "local_rank" || row.category === "daily_audit" || row.category === "keyword_rank") return true;
  return row.category === "publication_review" && typeof row.event_key === "string" && row.event_key.startsWith(MONTHLY_REVIEW_PREFIX);
}
export const preferencesSchema = z.object({ categories: z.array(z.enum(alertCategories)).max(alertCategories.length), push_enabled: z.boolean(), push_categories: z.array(z.enum(alertCategories)).max(alertCategories.length) }).strict();
export const subscriptionSchema = z.object({ deviceId: z.uuid(), endpoint: z.url().max(2048).refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.port && ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
}), keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{87,88}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/) }).strict() }).strict();
export function safeNotificationHref(href: string) { return /^\/(reports|advertising\/analyses|agents|publications|blog)\/[0-9a-f-]{36}$/.test(href) || /^\/clients\/[0-9a-f-]{36}\?tab=(media|ads|health|overview)$/.test(href) || href === "/work?kind=incident" || href === "/audit" || /^\/analytics\?source=competition&client=[0-9a-f-]{36}$/.test(href) || href === "/publications/review" || href === "/settings/whatsapp" || /^\/avis\?client=[0-9a-f-]{36}$/.test(href) ? href : "/notifications"; }
