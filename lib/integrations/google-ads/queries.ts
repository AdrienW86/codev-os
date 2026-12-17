import type { AdsPeriod } from "./types";
import { validatePeriod } from "./validation";

export const accountSummaryQuery = "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer LIMIT 1";
export const campaignsQuery = "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros, campaign.start_date_time, campaign.end_date_time FROM campaign WHERE campaign.status != 'REMOVED'";
const metrics = "metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value, metrics.ctr, metrics.average_cpc";
function dateClause(period: AdsPeriod) {
  validatePeriod(period);
  return `segments.date BETWEEN '${period.start}' AND '${period.end}'`;
}
export function campaignPerformanceQuery(period: AdsPeriod) {
  return `SELECT campaign.id, ${metrics} FROM campaign WHERE campaign.status != 'REMOVED' AND ${dateClause(period)}`;
}
/** Série quotidienne du compte (rapports clients) : une ligne par jour ayant de l'activité. */
export function accountDailyQuery(period: AdsPeriod) {
  return `SELECT segments.date, ${metrics} FROM customer WHERE ${dateClause(period)}`;
}
export function accountPerformanceQuery(period: AdsPeriod) {
  return `SELECT ${metrics} FROM customer WHERE ${dateClause(period)}`;
}

// --- Tableau de bord des campagnes (lecture seule) ---------------------------------------------
// Inventaire complet, y compris les campagnes supprimées : une campagne retirée peut porter des dépenses
// sur la période ; elle n'est affichée qu'avec le filtre « tous statuts ».
export const campaignInventoryQuery = "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign.advertising_channel_sub_type, campaign_budget.amount_micros, campaign_budget.explicitly_shared, campaign_budget.period FROM campaign";
/** Métriques agrégées par campagne sur la période (une ligne par campagne ayant de l'activité). */
export function campaignMetricsQuery(period: AdsPeriod) {
  return `SELECT campaign.id, ${metrics} FROM campaign WHERE ${dateClause(period)}`;
}
/**
 * Leads Local Services (ressource local_services_lead, lecture seule). Seuls le type, le statut, la
 * facturation et la date sont lus : jamais les coordonnées (contact_details) ni les conversations.
 */
export function localServicesLeadsQuery(period: AdsPeriod) {
  validatePeriod(period);
  return `SELECT local_services_lead.lead_type, local_services_lead.lead_status, local_services_lead.lead_charged, local_services_lead.creation_date_time FROM local_services_lead WHERE local_services_lead.creation_date_time >= '${period.start} 00:00:00' AND local_services_lead.creation_date_time <= '${period.end} 23:59:59'`;
}

/** Appels depuis les annonces (bouton « Appeler » des éléments d'appel), sur tout le compte. */
export function adCallsQuery(period: AdsPeriod) {
  return `SELECT metrics.phone_calls, metrics.phone_impressions FROM customer WHERE ${dateClause(period)}`;
}
/** Conversions par action sur la période (type et catégorie) : clics sur le numéro du site après une annonce. */
export function conversionsByActionQuery(period: AdsPeriod) {
  return `SELECT conversion_action.id, conversion_action.name, conversion_action.type, conversion_action.category, metrics.all_conversions FROM conversion_action WHERE conversion_action.status != 'REMOVED' AND ${dateClause(period)}`;
}

/** Inventaire read-only des objectifs de conversion du compte. */
export const conversionActionsQuery = "SELECT conversion_action.id, conversion_action.name, conversion_action.category, conversion_action.type, conversion_action.status, conversion_action.primary_for_goal, conversion_action.counting_type, metrics.all_conversions, metrics.conversion_last_conversion_date, metrics.conversion_last_received_request_date_time FROM conversion_action WHERE conversion_action.status != 'REMOVED'";

// --- Signaux experts (lecture seule) ----------------------------------------------------------
// Bornés au périmètre (identifiants numériques validés) et triés par coût : jamais de lecture illimitée.
function campaignFilter(campaignIds: string[]) {
  const ids = [...new Set(campaignIds)].filter((id) => /^\d{1,20}$/.test(id)).slice(0, 50);
  if (!ids.length) throw new Error("Périmètre vide.");
  return `campaign.id IN (${ids.join(", ")})`;
}
/** Termes de recherche réellement tapés (Search) : base des mots-clés négatifs et des nouveaux mots-clés. */
export function searchTermsQuery(period: AdsPeriod, campaignIds: string[]) {
  return `SELECT campaign.id, search_term_view.search_term, search_term_view.status, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions FROM search_term_view WHERE ${dateClause(period)} AND ${campaignFilter(campaignIds)} AND metrics.impressions > 0 ORDER BY metrics.cost_micros DESC LIMIT 500`;
}
/** Part d'impressions Search et pertes (budget / classement) : distingue « manque de budget » et « manque de qualité ». */
export function impressionShareQuery(period: AdsPeriod, campaignIds: string[]) {
  return `SELECT campaign.id, metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share, metrics.search_top_impression_share FROM campaign WHERE ${dateClause(period)} AND ${campaignFilter(campaignIds)} AND campaign.advertising_channel_type = 'SEARCH'`;
}
/** Quality Score et ses trois composantes pour les mots-clés qui dépensent. */
export function keywordQualityQuery(period: AdsPeriod, campaignIds: string[]) {
  return `SELECT campaign.id, ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.quality_info.quality_score, ad_group_criterion.quality_info.creative_quality_score, ad_group_criterion.quality_info.post_click_quality_score, ad_group_criterion.quality_info.search_predicted_ctr, metrics.cost_micros, metrics.clicks, metrics.conversions FROM keyword_view WHERE ${dateClause(period)} AND ${campaignFilter(campaignIds)} AND ad_group_criterion.status != 'REMOVED' ORDER BY metrics.cost_micros DESC LIMIT 300`;
}
/** Répartition par appareil (mobile, ordinateur, tablette). */
export function deviceQuery(period: AdsPeriod, campaignIds: string[]) {
  return `SELECT campaign.id, segments.device, metrics.cost_micros, metrics.clicks, metrics.conversions FROM campaign WHERE ${dateClause(period)} AND ${campaignFilter(campaignIds)}`;
}
/** Recommandations « mot-clé » que Google propose lui-même pour le compte (lecture seule, jamais appliquées d'ici). */
export function keywordRecommendationsQuery() {
  return "SELECT recommendation.type, recommendation.campaign, recommendation.keyword_recommendation.keyword.text, recommendation.keyword_recommendation.keyword.match_type FROM recommendation WHERE recommendation.type = 'KEYWORD' AND recommendation.dismissed = FALSE LIMIT 200";
}
