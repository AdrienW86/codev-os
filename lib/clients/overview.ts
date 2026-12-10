import "server-only";
// Chargeur de la vue d'ensemble d'une fiche client : lit uniquement des relevés déjà enregistrés (aucun appel externe,
// donc page rapide). Chaque lecture est facultative : une table absente ou illisible donne un bloc vide, jamais un chiffre inventé.
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { GEOGRID_PROVIDER, readGeogrid, type GeogridSnapshot } from "@/lib/local-geogrid/model";
import {
  adsOverviewOf, recentPublicationsOf, searchOverviewOf, siteOverviewOf, subscriptionOf,
  type AdsOverview, type ContractInput, type DeliveryInput, type PublicationItem, type SearchOverview, type ServiceFeeInput, type SiteOverview, type SiteSnapshotInput, type Subscription,
} from "./overview-model";

export type UpcomingPublication = { id: string; subject: string | null; targetDate: string; status: string; platform: string | null };
export type ClientOverview = {
  subscription: Subscription;
  site: SiteOverview | null;
  search: SearchOverview | null;
  ads: AdsOverview;
  publications: PublicationItem[];
  upcoming: UpcomingPublication[];
  grids: GeogridSnapshot[];
};

const DAY = 86_400_000;

export async function loadClientOverview(clientId: string, now = new Date()): Promise<ClientOverview> {
  const db = getSupabaseServerClient();
  const optional = async <T,>(query: PromiseLike<{ data: T | null; error: unknown }>): Promise<T | null> => { try { const r = await query; return r.error ? null : r.data; } catch { return null; } };
  const snapshots = (provider: string, metricKey: string | null, sinceDays: number, limit: number) => {
    let query = db.from("metric_snapshots").select("metric_key,period_start,period_end,fetched_at,data").eq("client_id", clientId).eq("provider", provider)
      .gte("fetched_at", new Date(now.getTime() - sinceDays * DAY).toISOString());
    if (metricKey) query = query.eq("metric_key", metricKey);
    return optional(query.order("fetched_at", { ascending: false }).limit(limit));
  };
  const today = now.toISOString().slice(0, 10);
  const [contracts, services, site, search, ads, grids, deliveries, upcoming] = await Promise.all([
    optional(db.from("finance_client_contracts").select("name,billing_frequency,unit_price_cents,quantity,status").eq("client_id", clientId).limit(200)),
    optional(db.from("client_services").select("service_type,status,monthly_fee_eur").eq("client_id", clientId)),
    snapshots("vercel", "web_analytics", 14, 20),
    snapshots("search-console", "summary", 14, 1),
    snapshots("google-ads", "weekly_summary", 100, 40),
    snapshots(GEOGRID_PROVIDER, null, 45, 30),
    optional(db.from("publication_deliveries").select("publication_id,platform,status,published_at,updated_at").eq("client_id", clientId).order("updated_at", { ascending: false }).limit(30)),
    optional(db.from("publications").select("id,subject,target_date,status,platform").eq("client_id", clientId).is("archived_at", null).gte("target_date", today).order("target_date", { ascending: true }).limit(3)),
  ]);

  const deliveryRows = (deliveries ?? []) as DeliveryInput[];
  const ids = [...new Set(deliveryRows.map((row) => row.publication_id))];
  const subjectRows = ids.length ? await optional(db.from("publications").select("id,subject").in("id", ids)) : null;
  const subjects = new Map(((subjectRows ?? []) as { id: string; subject: string | null }[]).map((row) => [row.id, row.subject]));

  // Une carte par recherche (la plus récente), trois au plus, comme l'onglet Local.
  const gridRows = (grids ?? []) as { metric_key: string; data: unknown }[];
  const latestGrids = gridRows.filter((row, i, all) => all.findIndex((other) => other.metric_key === row.metric_key) === i)
    .flatMap((row) => { const grid = readGeogrid(row.data); return grid ? [grid] : []; }).slice(0, 3);

  return {
    subscription: subscriptionOf((contracts ?? []) as ContractInput[], (services ?? []) as ServiceFeeInput[]),
    site: siteOverviewOf((site ?? []) as SiteSnapshotInput[]),
    search: searchOverviewOf(((search ?? []) as SiteSnapshotInput[])[0] ?? null),
    ads: adsOverviewOf((ads ?? []) as SiteSnapshotInput[]),
    publications: recentPublicationsOf(deliveryRows, subjects),
    upcoming: ((upcoming ?? []) as { id: string; subject: string | null; target_date: string; status: string; platform: string | null }[])
      .map((row) => ({ id: row.id, subject: row.subject, targetDate: row.target_date, status: row.status, platform: row.platform })),
    grids: latestGrids,
  };
}
