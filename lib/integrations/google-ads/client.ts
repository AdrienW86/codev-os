import "server-only";
import { requireAdmin } from "@/lib/require-admin";
import { accountSummaryQuery, campaignsQuery, campaignPerformanceQuery, accountPerformanceQuery, campaignInventoryQuery, campaignMetricsQuery, localServicesLeadsQuery, conversionActionsQuery, accountDailyQuery, searchTermsQuery, impressionShareQuery, keywordQualityQuery, deviceQuery, keywordRecommendationsQuery, adCallsQuery, conversionsByActionQuery } from "./queries";
import { readAdCalls, readLsaLeads, readSiteCalls } from "./calls";
import { normalizeCustomerId } from "./validation";
import type { AdsAccount, AdsCampaign, AdsMetrics, AdsPeriod, CampaignDashboardRaw, GoogleAdsReadClient, ConversionActionDiagnostic, AdsExpertSignals, AdsKeywordIdea, AdsRecommendedKeyword, KeywordIdeaRequest, AdsCallSignals } from "./types";

export class GoogleAdsError extends Error {
  constructor(public readonly kind: "configuration" | "authentication" | "access" | "quota" | "unavailable" | "response", public readonly requestId: string | null = null) {
    super("Google Ads est indisponible. Vérifiez la configuration et les droits du compte, puis réessayez.");
  }
}
type Row = Record<string, Record<string, unknown> | undefined>;
function safeRequestId(value: string | null) { return value && /^[\w-]{1,128}$/.test(value) ? value : null; }
function failure(response: Response) {
  return new GoogleAdsError(response.status === 401 ? "authentication" : response.status === 403 ? "access" : response.status === 429 ? "quota" : "unavailable", safeRequestId(response.headers.get("request-id")));
}
// Lectures idempotentes uniquement : un refus passager de Google (surcharge, panne, coupure réseau) est
// réessayé deux fois avec un délai croissant (Retry-After respecté, plafonné) avant d'être signalé.
const RETRY_DELAYS_MS = [1000, 3000];
const RETRYABLE_STATUS = new Set([500, 502, 503, 504]);
function wait(ms: number) { return typeof setTimeout === "function" ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve(); }
export function retryDelayMs(retryAfter: string | null, attempt: number): number {
  const seconds = Number(retryAfter);
  const base = retryAfter !== null && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
  return Math.min(base, 5000);
}

// Planificateur de mots-clés : quota Google très bas (accès de base). Les idées changent peu, elles sont gardées
// 24 h par instance ; après un refus pour quota, la source est mise en pause une heure au lieu d'insister.
const KEYWORD_IDEAS_TTL_MS = 24 * 60 * 60 * 1000, GEO_TTL_MS = 7 * 24 * 60 * 60 * 1000, KEYWORD_QUOTA_PAUSE_MS = 60 * 60 * 1000, CACHE_MAX = 200;
const keywordIdeasCache = new Map<string, { at: number; ideas: AdsKeywordIdea[] }>();
const geoCache = new Map<string, { at: number; geo: string }>();
let keywordQuotaPausedUntil = 0;
function remember<T>(cache: Map<string, T>, key: string, value: T) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
}
function numeric(value: unknown): number | null {
  if ((typeof value !== "number" && typeof value !== "string") || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
export function normalizeMetrics(input: Record<string, unknown> = {}): AdsMetrics {
  const micros = numeric(input.costMicros), cpc = numeric(input.averageCpc), conversions = numeric(input.conversions);
  const cost = micros === null ? null : micros / 1_000_000;
  return { impressions: numeric(input.impressions), clicks: numeric(input.clicks), cost, conversions, conversionValue: numeric(input.conversionsValue), ctr: numeric(input.ctr), averageCpc: cpc === null ? null : cpc / 1_000_000, costPerConversion: cost !== null && conversions !== null && conversions > 0 ? cost / conversions : null };
}
function text(value: unknown): string | null { return typeof value === "string" && value.length <= 1000 ? value : null; }
/** Google Ads returns Unix epoch for "never received". Never present it as a real event. */
export function actualConversionTimestamp(value: unknown): string | null {
  const date = text(value);
  if (!date) return null;
  const parsed = Date.parse(date.replace(" ", "T"));
  if (!Number.isFinite(parsed) || parsed < Date.UTC(2000, 0, 1)) return null;
  return date;
}


// Only these three read operations are public. OAuth credentials and raw transport stay private.
class RestGoogleAdsReadClient implements GoogleAdsReadClient {
  constructor(private readonly authorize: () => Promise<unknown> = requireAdmin) {}
  async #accessToken(): Promise<string> {
    const clientId = process.env.GOOGLE_ADS_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_ADS_CLIENT_SECRET;
    const refreshToken = process.env.GOOGLE_ADS_REFRESH_TOKEN;
    if (!clientId || !clientSecret || !refreshToken) throw new GoogleAdsError("configuration");
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    });
    if (!response.ok) throw failure(response);
    const data = await response.json();
    if (typeof data.access_token !== "string" || !data.access_token || /[\r\n]/.test(data.access_token)) throw new GoogleAdsError("response");
    return data.access_token;
  }

  /** Une requête de lecture, garde vérifiée avant chaque tentative ; 5xx et coupures réseau réessayés, 429 seulement si demandé. */
  async #request(url: string, init: () => RequestInit, retryQuota: boolean): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      await this.authorize();
      const last = attempt >= RETRY_DELAYS_MS.length;
      let response: Response | null = null;
      try { response = await fetch(url, init()); } catch (error) {
        // Délai de 20 s dépassé : pas de nouvelle tentative (elle risquerait de dépasser la durée de la fonction).
        if (last || error instanceof Error && error.name === "TimeoutError") throw error;
      }
      if (response && (response.ok || last || !(RETRYABLE_STATUS.has(response.status) || retryQuota && response.status === 429))) return response;
      await wait(retryDelayMs(response?.headers.get("retry-after") ?? null, attempt));
    }
  }

  async #search(customerId: string, query: string, managerId?: string): Promise<Row[]> {
    await this.authorize();
    if (normalizeCustomerId(customerId) !== customerId || managerId && normalizeCustomerId(managerId) !== managerId) throw new GoogleAdsError("configuration");
    try {
      const token = await this.#accessToken();
      const rows: Row[] = [];
      let pageToken: string | undefined;
      const seen = new Set<string>();
      do {
        // OAuth/pagination can outlive the lease; #request rechecks before each actual Ads request (retries included).
        const page = pageToken;
        const response = await this.#request(`https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`, () => ({
          method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000),
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(managerId ? { "login-customer-id": managerId } : {}) },
          body: JSON.stringify({ query, ...(page ? { pageToken: page } : {}) }),
        }), true);
        if (!response.ok) throw failure(response);
        const body = await response.json();
        if (body.results !== undefined && !Array.isArray(body.results)) throw new GoogleAdsError("response");
        for (const row of body.results ?? []) {
          if (!row || typeof row !== "object" || Array.isArray(row)) throw new GoogleAdsError("response");
          rows.push(row);
        }
        if (rows.length > 50000) throw new GoogleAdsError("response");
        pageToken = body.nextPageToken || undefined;
        if (pageToken && (typeof pageToken !== "string" || seen.has(pageToken) || seen.size >= 100)) throw new GoogleAdsError("response");
        if (pageToken) seen.add(pageToken);
      } while (pageToken);
      return rows;
    } catch (error) {
      const mapped = error instanceof GoogleAdsError ? error : new GoogleAdsError("unavailable");
      console.error("[google-ads]", { type: mapped.kind, requestId: mapped.requestId, customerId, operation: "search" });
      throw mapped;
    }
  }

  /** Appel de service en lecture seule (Planificateur de mots-clés, suggestion de zones) : même transport et même bail. */
  async #post(endpoint: "keywordIdeas" | "geoSuggest", body: unknown, customerId: string, managerId?: string): Promise<Record<string, unknown>> {
    await this.authorize();
    if (normalizeCustomerId(customerId) !== customerId || managerId && normalizeCustomerId(managerId) !== managerId) throw new GoogleAdsError("configuration");
    try {
      const token = await this.#accessToken();
      // Deux services de lecture seule, et eux seuls : idées de mots-clés et suggestion de zones géographiques.
      const url = endpoint === "keywordIdeas" ? `https://googleads.googleapis.com/v25/customers/${customerId}:generateKeywordIdeas` : `https://googleads.googleapis.com/v25/geoTargetConstants:suggest`;
      // Quota du Planificateur (429) : jamais réessayé immédiatement, la pause est gérée par getKeywordIdeas.
      const response = await this.#request(url, () => ({
        method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(managerId ? { "login-customer-id": managerId } : {}) },
        body: JSON.stringify(body),
      }), false);
      if (!response.ok) throw failure(response);
      const data = await response.json();
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new GoogleAdsError("response");
      return data as Record<string, unknown>;
    } catch (error) {
      const mapped = error instanceof GoogleAdsError ? error : new GoogleAdsError("unavailable");
      console.error("[google-ads]", { type: mapped.kind, requestId: mapped.requestId, customerId, operation: endpoint });
      throw mapped;
    }
  }

  async getConversionActionDiagnostics(customerId: string, managerId?: string): Promise<ConversionActionDiagnostic[]> {
    const rows = await this.#search(customerId, conversionActionsQuery, managerId);
    return rows.flatMap((row) => {
      const action = row.conversionAction;
      if (!action || !/^\d+$/.test(String(action.id))) return [];
      return [{
        id: String(action.id), name: text(action.name) ?? "Action sans nom",
        type: text(action.type) ?? "UNKNOWN", category: text(action.category) ?? "UNKNOWN",
        status: text(action.status) ?? "UNKNOWN",
        primary: typeof action.primaryForGoal === "boolean" ? action.primaryForGoal : null,
        countingType: text(action.countingType) ?? "UNKNOWN", tagSnippets: null,
        allConversions: numeric(row.metrics?.allConversions),
        lastConversionDate: text(row.metrics?.conversionLastConversionDate),
        lastTagReceivedAt: actualConversionTimestamp(row.metrics?.conversionLastReceivedRequestDateTime),
      }];
    });
  }

  async getAccountSummary(customerId: string, managerId?: string): Promise<AdsAccount> {
    const row = (await this.#search(customerId, accountSummaryQuery, managerId))[0]?.customer;
    const currency = text(row?.currencyCode), timezone = text(row?.timeZone);
    if (!row || String(row.id) !== customerId || !currency || !/^[A-Z]{3}$/.test(currency) || !timezone) throw new GoogleAdsError("response");
    try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { throw new GoogleAdsError("response"); }
    return { id: customerId, name: text(row.descriptiveName), currency, timezone };
  }

  async getCampaignPerformance(account: AdsAccount, period: AdsPeriod, managerId?: string) {
    const inventory = await this.#search(account.id, campaignsQuery, managerId);
    const performance = await this.#search(account.id, campaignPerformanceQuery(period), managerId);
    const totals = await this.#search(account.id, accountPerformanceQuery(period), managerId);
    const byId = new Map(performance.map((row) => [String(row.campaign?.id), normalizeMetrics(row.metrics)]));
    const campaigns: AdsCampaign[] = inventory.map((row) => {
      const campaign = row.campaign;
      if (!campaign || !/^\d+$/.test(String(campaign.id))) throw new GoogleAdsError("response");
      const budget = numeric(row.campaignBudget?.amountMicros);
      return { id: String(campaign.id), name: text(campaign.name) ?? "Campagne", status: text(campaign.status) ?? "UNKNOWN", channel: text(campaign.advertisingChannelType) ?? "UNKNOWN", budget: budget === null ? null : budget / 1_000_000, startDate: text(campaign.startDateTime), endDate: text(campaign.endDateTime), metrics: byId.get(String(campaign.id)) ?? normalizeMetrics() };
    });
    return { campaigns, totals: normalizeMetrics(totals[0]?.metrics) };
  }

  // Tableau de bord : même transport privé (mêmes credentials, pagination, requireAdmin à chaque recherche).
  // Requêtes bornées : 3, +2 en comparaison, +1 si une campagne Local Services existe.
  async getCampaignDashboard(account: AdsAccount, period: AdsPeriod, previous: AdsPeriod | null, managerId?: string): Promise<CampaignDashboardRaw> {
    const search = (query: string) => this.#search(account.id, query, managerId);
    const inventoryRows = await search(campaignInventoryQuery);
    const metricsById = async (range: AdsPeriod) => new Map((await search(campaignMetricsQuery(range))).map((row) => {
      if (!/^\d+$/.test(String(row.campaign?.id))) throw new GoogleAdsError("response");
      return [String(row.campaign?.id), normalizeMetrics(row.metrics)] as const;
    }));
    const current = await metricsById(period);
    const accountNow = normalizeMetrics((await search(accountPerformanceQuery(period)))[0]?.metrics);
    const before = previous ? await metricsById(previous) : null;
    const accountBefore = previous ? normalizeMetrics((await search(accountPerformanceQuery(previous)))[0]?.metrics) : null;
    const inventory = inventoryRows.map((row) => {
      const campaign = row.campaign, budget = row.campaignBudget;
      if (!campaign || !/^\d+$/.test(String(campaign.id))) throw new GoogleAdsError("response");
      const amount = numeric(budget?.amountMicros);
      return {
        id: String(campaign.id), name: text(campaign.name) ?? "Campagne", status: text(campaign.status) ?? "UNKNOWN",
        type: text(campaign.advertisingChannelType) ?? "UNKNOWN", subType: text(campaign.advertisingChannelSubType),
        budget: { amount: amount === null ? null : amount / 1_000_000, shared: typeof budget?.explicitlyShared === "boolean" ? budget.explicitlyShared : null, period: text(budget?.period) },
      };
    });
    // Leads Local Services : intégration distincte ; un échec la rend « indisponible » sans bloquer le tableau.
    let leads: CampaignDashboardRaw["leads"] = null;
    if (inventory.some((campaign) => campaign.type === "LOCAL_SERVICES")) {
      try {
        const rows = await search(localServicesLeadsQuery(period));
        const byType: Record<string, number> = {};
        let charged = 0, chargedKnown = 0;
        for (const row of rows) {
          const lead = row.localServicesLead;
          const type = text(lead?.leadType) ?? "UNKNOWN";
          byType[type] = (byType[type] ?? 0) + 1;
          if (typeof lead?.leadCharged === "boolean") { chargedKnown++; if (lead.leadCharged) charged++; }
        }
        // Facturation inconnue si le champ n'est renvoyé pour aucun lead : « indisponible », pas zéro.
        leads = { available: true, total: rows.length, byType, charged: rows.length && !chargedKnown ? null : charged };
      } catch (error) {
        leads = { available: false, reason: error instanceof GoogleAdsError && error.kind === "access" ? "Accès refusé à la ressource des leads Local Services." : "Leads Local Services indisponibles via l’API pour ce compte." };
      }
    }
    return { inventory, current: Object.fromEntries(current), previous: before ? Object.fromEntries(before) : null, accountTotals: accountNow, accountPrevious: accountBefore, leads };
  }

  // Trois lectures indépendantes : un refus rend la source « indisponible » (null) sans bloquer les autres.
  async getCallSignals(account: AdsAccount, period: AdsPeriod, managerId?: string): Promise<AdsCallSignals> {
    const search = (query: string) => this.#search(account.id, query, managerId);
    const [ads, site, inventory] = await Promise.all([
      search(adCallsQuery(period)).then(readAdCalls).catch(() => null),
      search(conversionsByActionQuery(period)).then(readSiteCalls).catch(() => null),
      search(campaignsQuery).catch(() => null),
    ]);
    let lsa: AdsCallSignals["lsa"] = null;
    if (inventory === null) lsa = { available: false, reason: "Campagnes du compte illisibles." };
    else if (inventory.some((row) => row.campaign?.advertisingChannelType === "LOCAL_SERVICES")) {
      try { lsa = readLsaLeads(await search(localServicesLeadsQuery(period))); }
      catch (error) { lsa = { available: false, reason: error instanceof GoogleAdsError && error.kind === "access" ? "Accès refusé aux leads Local Services." : "Leads Local Services indisponibles via l’API pour ce compte." }; }
    }
    return { adCalls: ads, siteCalls: site, lsa };
  }

  async getDailyMetrics(account: AdsAccount, period: AdsPeriod, managerId?: string) {
    const rows = await this.#search(account.id, accountDailyQuery(period), managerId);
    return rows.flatMap((row) => {
      const date = text(row.segments?.date);
      return date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? [{ date, ...normalizeMetrics(row.metrics) }] : [];
    });
  }

  // Quatre lectures indépendantes et bornées : un refus (type de campagne, droits, quota) rend le signal
  // « indisponible » (null) sans bloquer l'analyse ni inventer de valeur.
  async getExpertSignals(account: AdsAccount, period: AdsPeriod, campaignIds: string[], managerId?: string): Promise<AdsExpertSignals> {
    const read = async <K extends "searchTerms" | "impressionShare" | "keywords" | "devices">(kind: K, query: string): Promise<AdsExpertSignals[K]> => {
      try { return parseExpertRows(kind, await this.#search(account.id, query, managerId)) as AdsExpertSignals[K]; } catch { return null; }
    };
    if (!campaignIds.length) return { searchTerms: null, impressionShare: null, keywords: null, devices: null };
    let recommendedKeywords: AdsRecommendedKeyword[] | null;
    try { recommendedKeywords = parseRecommendedKeywords(await this.#search(account.id, keywordRecommendationsQuery(), managerId), campaignIds); } catch { recommendedKeywords = null; }
    return {
      searchTerms: await read("searchTerms", searchTermsQuery(period, campaignIds)),
      impressionShare: await read("impressionShare", impressionShareQuery(period, campaignIds)),
      keywords: await read("keywords", keywordQualityQuery(period, campaignIds)),
      devices: await read("devices", deviceQuery(period, campaignIds)),
      recommendedKeywords,
    };
  }

  // Planificateur de mots-clés : zone du client (suggestion Google) sinon France, langue française, réseau de recherche.
  // Un refus (niveau d'accès du jeton développeur, quota) rend la source « indisponible » (null), jamais vide.
  async getKeywordIdeas(account: AdsAccount, request: KeywordIdeaRequest, managerId?: string): Promise<AdsKeywordIdea[] | null> {
    const seeds = [...new Set(request.seeds.map((seed) => seed.trim().toLowerCase()).filter((seed) => seed.length >= 3 && seed.length <= 80))].slice(0, 20);
    if (!seeds.length) return null;
    const now = Date.now();
    // Quota épuisé récemment : source « indisponible » sans nouvel appel (évite d'enchaîner les refus Google).
    if (now < keywordQuotaPausedUntil) return null;
    let geo = FRANCE_GEO;
    const place = request.zone?.split(/[,;(]|\s+et\s+|\s+-\s+/i)[0]?.trim();
    if (place && place.length >= 2 && place.length <= 80) {
      const geoKey = place.toLowerCase(), knownGeo = geoCache.get(geoKey);
      if (knownGeo && now - knownGeo.at < GEO_TTL_MS) geo = knownGeo.geo;
      else {
        try {
          const picked = pickGeoTarget(await this.#post("geoSuggest", { locale: "fr", countryCode: "FR", locationNames: { names: [place] } }, account.id, managerId));
          geo = picked ?? FRANCE_GEO;
          if (picked) remember(geoCache, geoKey, { at: now, geo: picked });
        } catch { geo = FRANCE_GEO; }
      }
    }
    const key = [account.id, geo, ...[...seeds].sort()].join("|"), cached = keywordIdeasCache.get(key);
    if (cached && now - cached.at < KEYWORD_IDEAS_TTL_MS) return cached.ideas;
    try {
      const body = await this.#post("keywordIdeas", { language: FRENCH, geoTargetConstants: [geo], keywordPlanNetwork: "GOOGLE_SEARCH", includeAdultKeywords: false, pageSize: 200, keywordSeed: { keywords: seeds } }, account.id, managerId);
      const ideas = parseKeywordIdeas(body);
      remember(keywordIdeasCache, key, { at: now, ideas });
      return ideas;
    } catch (error) {
      if (error instanceof GoogleAdsError && error.kind === "quota") keywordQuotaPausedUntil = Date.now() + KEYWORD_QUOTA_PAUSE_MS;
      return null;
    }
  }
}

const FRANCE_GEO = "geoTargetConstants/2250", FRENCH = "languageConstants/1002";
const GEO_TYPES = new Set(["City", "Municipality", "Department", "County", "Region", "Postal Code", "Arrondissement", "Canton"]);
/** Première zone française active proposée par Google pour le nom de la zone du client ; null sinon. */
export function pickGeoTarget(body: unknown): string | null {
  const list = (body as { geoTargetConstantSuggestions?: unknown } | null)?.geoTargetConstantSuggestions;
  if (!Array.isArray(list)) return null;
  for (const item of list.slice(0, 20)) {
    const geo = (item as { geoTargetConstant?: { resourceName?: unknown; status?: unknown; countryCode?: unknown; targetType?: unknown } } | null)?.geoTargetConstant;
    const name = typeof geo?.resourceName === "string" ? geo.resourceName : "";
    if (/^geoTargetConstants\/\d{1,12}$/.test(name) && geo?.status === "ENABLED" && geo?.countryCode === "FR" && GEO_TYPES.has(String(geo?.targetType))) return name;
  }
  return null;
}
const COMPETITION = new Set(["LOW", "MEDIUM", "HIGH"]);
/** Idées du Planificateur : texte, volume mensuel moyen, concurrence, enchères haut de page (micros → unités). Lignes malformées ignorées. */
export function parseKeywordIdeas(body: unknown): AdsKeywordIdea[] {
  const results = (body as { results?: unknown } | null)?.results;
  if (results !== undefined && !Array.isArray(results)) throw new GoogleAdsError("response");
  const seen = new Set<string>();
  return (results ?? []).slice(0, 500).flatMap((row: unknown) => {
    const item = row as { text?: unknown; keywordIdeaMetrics?: Record<string, unknown> } | null;
    const text = typeof item?.text === "string" ? item.text.trim().toLowerCase() : "";
    if (!text || text.length > 80 || seen.has(text)) return [];
    seen.add(text);
    const metrics = item?.keywordIdeaMetrics ?? {};
    const volume = numeric(metrics.avgMonthlySearches), low = numeric(metrics.lowTopOfPageBidMicros), high = numeric(metrics.highTopOfPageBidMicros);
    return [{ text, avgMonthlySearches: volume !== null && volume >= 0 ? volume : null, competition: COMPETITION.has(String(metrics.competition)) ? metrics.competition as "LOW" | "MEDIUM" | "HIGH" : null,
      lowBid: low !== null && low > 0 ? low / 1_000_000 : null, highBid: high !== null && high > 0 ? high / 1_000_000 : null }];
  });
}
/** Recommandations « mot-clé » de Google limitées aux campagnes du périmètre. */
export function parseRecommendedKeywords(rows: Row[], campaignIds: string[]): AdsRecommendedKeyword[] {
  const allowed = new Set(campaignIds);
  return rows.flatMap((row) => {
    const rec = row.recommendation as { campaign?: unknown; keywordRecommendation?: { keyword?: { text?: unknown; matchType?: unknown } } } | undefined;
    const text = typeof rec?.keywordRecommendation?.keyword?.text === "string" ? rec.keywordRecommendation.keyword.text.trim().toLowerCase() : "";
    const campaignId = typeof rec?.campaign === "string" ? rec.campaign.match(/campaigns\/(\d{1,20})$/)?.[1] ?? null : null;
    if (!text || text.length > 80 || (campaignId && !allowed.has(campaignId))) return [];
    return [{ campaignId, text, matchType: typeof rec?.keywordRecommendation?.keyword?.matchType === "string" ? rec.keywordRecommendation.keyword.matchType : "UNKNOWN" }];
  });
}

/** Ratio Google Ads (0..1) ; « --  » ou valeur hors bornes → inconnu (null), jamais zéro. */
function ratio(value: unknown): number | null {
  const number = numeric(value);
  return number === null || number < 0 || number > 1 ? null : number;
}
const count = (value: unknown) => numeric(value) ?? 0;
const microsToUnits = (value: unknown) => (numeric(value) ?? 0) / 1_000_000;
const campaignIdOf = (row: Row) => { const id = String(row.campaign?.id ?? ""); return /^\d{1,20}$/.test(id) ? id : null; };

/** Parse pur des signaux experts (testé sans réseau). Lignes malformées ignorées, jamais complétées. */
export function parseExpertRows(kind: "searchTerms" | "impressionShare" | "keywords" | "devices", rows: Row[]) {
  if (kind === "searchTerms") return rows.flatMap((row) => {
    const campaignId = campaignIdOf(row), term = text(row.searchTermView?.searchTerm);
    if (!campaignId || !term || term.length > 200) return [];
    return [{ campaignId, term, status: text(row.searchTermView?.status) ?? "UNKNOWN", impressions: count(row.metrics?.impressions), clicks: count(row.metrics?.clicks), cost: microsToUnits(row.metrics?.costMicros), conversions: count(row.metrics?.conversions) }];
  });
  if (kind === "impressionShare") return rows.flatMap((row) => {
    const campaignId = campaignIdOf(row);
    if (!campaignId) return [];
    return [{ campaignId, impressionShare: ratio(row.metrics?.searchImpressionShare), budgetLost: ratio(row.metrics?.searchBudgetLostImpressionShare), rankLost: ratio(row.metrics?.searchRankLostImpressionShare), topImpressionShare: ratio(row.metrics?.searchTopImpressionShare) }];
  });
  if (kind === "keywords") return rows.flatMap((row) => {
    const campaignId = campaignIdOf(row), criterion = row.adGroupCriterion as { criterionId?: unknown; keyword?: { text?: unknown; matchType?: unknown }; qualityInfo?: Record<string, unknown> } | undefined;
    const keyword = text(criterion?.keyword?.text);
    if (!campaignId || !keyword || keyword.length > 200) return [];
    const score = numeric(criterion?.qualityInfo?.qualityScore);
    return [{ campaignId, adGroupId: String(row.adGroup?.id ?? ""), criterionId: String(criterion?.criterionId ?? ""), text: keyword, matchType: text(criterion?.keyword?.matchType) ?? "UNKNOWN",
      qualityScore: score !== null && score >= 1 && score <= 10 ? score : null, adRelevance: text(criterion?.qualityInfo?.creativeQualityScore), landingPage: text(criterion?.qualityInfo?.postClickQualityScore), expectedCtr: text(criterion?.qualityInfo?.searchPredictedCtr),
      cost: microsToUnits(row.metrics?.costMicros), clicks: count(row.metrics?.clicks), conversions: count(row.metrics?.conversions) }];
  });
  return rows.flatMap((row) => {
    const campaignId = campaignIdOf(row), device = text(row.segments?.device);
    if (!campaignId || !device) return [];
    return [{ campaignId, device, cost: microsToUnits(row.metrics?.costMicros), clicks: count(row.metrics?.clicks), conversions: count(row.metrics?.conversions) }];
  });
}

// Only server services may inject a job-lease guard; browser actions always use the admin default.
export function createGoogleAdsReadClient(authorize: () => Promise<unknown> = requireAdmin): GoogleAdsReadClient { return new RestGoogleAdsReadClient(authorize); }
