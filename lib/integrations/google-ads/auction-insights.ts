import "server-only";
// Google Ads — LECTURE SEULE : « Auction Insights » (concurrents vus sur les mêmes enchères) du compte relié au client,
// sur 30 jours. Google réserve ces métriques aux comptes autorisés : un refus d'accès est rendu tel quel (« denied »),
// jamais remplacé par une estimation. Ne journalise rien.
import { googleAccessToken, providerJson, type FetchLike } from "@/lib/providers/api";
import { ProviderError } from "@/lib/providers/errors";

type Env = Record<string, string | undefined>;
export type AuctionInsightsRead = { status: "ok"; rows: unknown[] } | { status: "denied" | "not_configured" | "failed" };

const customer = /^\d{10}$/;

export async function readAuctionInsights(account: string, period: { start: string; end: string }, options: { managerId?: string | null; env?: Env; fetchImpl?: FetchLike } = {}): Promise<AuctionInsightsRead> {
  const env = options.env ?? process.env;
  if (!env.GOOGLE_ADS_CLIENT_ID || !env.GOOGLE_ADS_CLIENT_SECRET || !env.GOOGLE_ADS_REFRESH_TOKEN) return { status: "not_configured" };
  const manager = options.managerId ?? env.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.replace(/-/g, "") ?? null;
  if (!customer.test(account) || (manager && !customer.test(manager))) return { status: "failed" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(period.start) || !/^\d{4}-\d{2}-\d{2}$/.test(period.end)) return { status: "failed" };
  try {
    const token = await googleAccessToken("google-ads", { clientId: env.GOOGLE_ADS_CLIENT_ID, clientSecret: env.GOOGLE_ADS_CLIENT_SECRET, refreshToken: env.GOOGLE_ADS_REFRESH_TOKEN }, options.fetchImpl);
    const query = `SELECT segments.auction_insight_domain, metrics.auction_insight_search_impression_share, metrics.auction_insight_search_overlap_rate, metrics.auction_insight_search_position_above_rate, metrics.auction_insight_search_outranking_share, metrics.auction_insight_search_top_impression_percentage, metrics.auction_insight_search_absolute_top_impression_percentage FROM campaign WHERE campaign.status != 'REMOVED' AND segments.date BETWEEN '${period.start}' AND '${period.end}'`;
    const data = await providerJson<{ results?: unknown }>("google-ads", `https://googleads.googleapis.com/v25/customers/${account}/googleAds:search`, {
      method: "POST", fetchImpl: options.fetchImpl,
      headers: { Authorization: `Bearer ${token}`, ...(env.GOOGLE_ADS_DEVELOPER_TOKEN ? { "developer-token": env.GOOGLE_ADS_DEVELOPER_TOKEN } : {}), "Content-Type": "application/json", ...(manager ? { "login-customer-id": manager } : {}) },
      body: JSON.stringify({ query }),
    });
    if (data.results === undefined) return { status: "ok", rows: [] };
    return Array.isArray(data.results) ? { status: "ok", rows: data.results.slice(0, 500) } : { status: "failed" };
  } catch (error) {
    if (error instanceof ProviderError && (error.status === 403 || /PERMISSION|ACCESS_DENIED|ALLOWLIST/i.test(String(error.code ?? "")))) return { status: "denied" };
    if (error instanceof ProviderError && error.kind === "not_configured") return { status: "not_configured" };
    return { status: "failed" };
  }
}
