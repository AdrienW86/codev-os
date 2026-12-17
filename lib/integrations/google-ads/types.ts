import type { AdsAnalyticsSignals } from "@/lib/integrations/google-analytics/model";
export type AdsPeriod = { start: string; end: string; days: number };
export type AdsAccount = { id: string; name: string | null; currency: string; timezone: string };
export type AdsMetrics = {
  impressions: number | null; clicks: number | null; cost: number | null;
  conversions: number | null; conversionValue: number | null; ctr: number | null;
  averageCpc: number | null; costPerConversion: number | null;
};
export type AdsCampaign = {
  id: string; name: string; status: string; channel: string;
  budget: number | null; startDate: string | null; endDate: string | null; metrics: AdsMetrics;
};
export type AdsSignal = { rule: "spend_without_conversions"; campaignId: string; cost: number };
export type AdsAnalysisContext = { account: AdsAccount; period: AdsPeriod; campaigns: AdsCampaign[]; totals: AdsMetrics; anomalies: AdsSignal[] };
export type CampaignInventoryItem = { id: string; name: string; status: string; type: string; subType: string | null; budget: { amount: number | null; shared: boolean | null; period: string | null } };
export type CampaignDashboardRaw = {
  inventory: CampaignInventoryItem[];
  current: Record<string, AdsMetrics>; previous: Record<string, AdsMetrics> | null;
  accountTotals: AdsMetrics; accountPrevious: AdsMetrics | null;
  leads: { available: true; total: number; byType: Record<string, number>; charged: number | null } | { available: false; reason: string } | null;
};
export type ConversionActionDiagnostic = { id: string; name: string; category: string; type: string; status: string; primary: boolean | null; countingType: string; tagSnippets: number | null; allConversions: number | null; lastConversionDate: string | null; lastTagReceivedAt: string | null };
/** Signaux experts (lecture seule) : termes de recherche, part d'impressions, Quality Score, appareils. */
export type AdsSearchTerm = { campaignId: string; term: string; status: string; impressions: number; clicks: number; cost: number; conversions: number };
export type AdsImpressionShare = { campaignId: string; impressionShare: number | null; budgetLost: number | null; rankLost: number | null; topImpressionShare: number | null };
export type AdsKeywordQuality = { campaignId: string; adGroupId: string; criterionId: string; text: string; matchType: string; qualityScore: number | null; adRelevance: string | null; landingPage: string | null; expectedCtr: string | null; cost: number; clicks: number; conversions: number };
export type AdsDeviceRow = { campaignId: string; device: string; cost: number; clicks: number; conversions: number };
export type AdsExpertSignals = {
  /** null : lecture indisponible (droits, quota, type de campagne) — jamais « aucune donnée ». */
  searchTerms: AdsSearchTerm[] | null; impressionShare: AdsImpressionShare[] | null; keywords: AdsKeywordQuality[] | null; devices: AdsDeviceRow[] | null;
  /** Requêtes Google organiques du site (dernier instantané Search Console synchronisé) ; absent = non lues. */
  organicQueries?: OrganicQuery[] | null;
  /** Idées du Planificateur de mots-clés (volumes mensuels et enchères haut de page estimés par Google) ; absent = non lues. */
  keywordIdeas?: AdsKeywordIdea[] | null;
  /** Mots-clés proposés par Google lui-même dans les recommandations du compte ; absent = non lues. */
  recommendedKeywords?: AdsRecommendedKeyword[] | null;
  /** Comportement des visiteurs Ads sur le site selon Google Analytics 4 (dernier instantané synchronisé) ; absent = non lu. */
  analytics?: AdsAnalyticsSignals | null;
};
export type AdsKeywordIdea = { text: string; avgMonthlySearches: number | null; competition: "LOW" | "MEDIUM" | "HIGH" | null; lowBid: number | null; highBid: number | null };
export type AdsRecommendedKeyword = { campaignId: string | null; text: string; matchType: string };
export type KeywordIdeaRequest = { seeds: string[]; zone: string | null; language: "fr" };
export type OrganicQuery = { query: string; clicks: number; impressions: number; ctr: number | null; position: number | null };
/**
 * Appels venus de Google Ads (lecture seule). null = lecture indisponible, jamais zéro.
 * adCalls : appels passés depuis le bouton des annonces ; siteCalls : clics sur le numéro du site comptés comme conversion
 * (actions de type appel depuis le site, ou nommées « appel / téléphone ») ; lsa : leads Local Services par type
 * (null quand le compte n'a aucune campagne Local Services).
 */
export type AdsCallSignals = {
  adCalls: number | null; siteCalls: number | null;
  lsa: { available: true; total: number; calls: number; messages: number; bookings: number; charged: number | null } | { available: false; reason: string } | null;
};
export interface GoogleAdsReadClient {
  getConversionActionDiagnostics(customerId: string, managerId?: string): Promise<ConversionActionDiagnostic[]>;
  getAccountSummary(customerId: string, managerId?: string): Promise<AdsAccount>;
  getCampaignPerformance(account: AdsAccount, period: AdsPeriod, managerId?: string): Promise<{ campaigns: AdsCampaign[]; totals: AdsMetrics }>;
  /** Lecture seule : inventaire, métriques par campagne, total du compte, leads Local Services (facultatifs). */
  getCampaignDashboard(account: AdsAccount, period: AdsPeriod, previous: AdsPeriod | null, managerId?: string): Promise<CampaignDashboardRaw>;
  /** Lecture seule : métriques du compte jour par jour (graphiques des rapports clients). */
  getDailyMetrics?(account: AdsAccount, period: AdsPeriod, managerId?: string): Promise<(AdsMetrics & { date: string })[]>;
  /** Lecture seule : signaux experts des campagnes du périmètre ; chaque lecture échoue indépendamment (null). */
  getExpertSignals?(account: AdsAccount, period: AdsPeriod, campaignIds: string[], managerId?: string): Promise<AdsExpertSignals>;
  /** Lecture seule : Planificateur de mots-clés (idées, volumes, enchères estimées) ; null si l'accès est refusé. */
  getKeywordIdeas?(account: AdsAccount, request: KeywordIdeaRequest, managerId?: string): Promise<AdsKeywordIdea[] | null>;
  /** Lecture seule : appels depuis les annonces, clics sur le numéro du site, leads Local Services. */
  getCallSignals?(account: AdsAccount, period: AdsPeriod, managerId?: string): Promise<AdsCallSignals>;
}
export type GoogleAdsConnection = {
  id: string; client_id: string; provider: string; status: string; external_account_id: string | null;
  metadata: { account_name?: string; currency_code?: string; timezone?: string; manager_customer_id?: string; auth_strategy: "single_user"; connection_version: number };
  last_checked_at: string | null; created_at: string; updated_at: string;
};
export type AdsFormState = { message?: string; ok?: boolean; recommendationId?: string; runId?: string };
