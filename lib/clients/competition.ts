import "server-only";
// Chargeur de l'onglet « Concurrence » d'une fiche client. Lit les relevés déjà enregistrés (positions Google, cartes
// Google Maps, carte des annonces, recherche locale, statistiques de la fiche, demandes de devis) et, pour les appels
// venus de Google Ads, une lecture en direct du compte (lecture seule, 4 requêtes au plus). Aucune dépense DataForSEO.
// Chaque lecture est facultative : une source illisible donne un bloc « non relevé », jamais un chiffre inventé.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { GEOGRID_PROVIDER, readGeogrid, type GeogridSnapshot } from "@/lib/local-geogrid/model";
import { COMPETITION_PROVIDER, readCompetition } from "@/lib/local-competition/model";
import { RANKS_PROVIDER, RANKS_WEEKLY, readRanksReport } from "@/lib/competitor-ranks/model";
import { ADS_MAP_PROVIDER, ADS_MAP_REPORT, readAdsMap } from "@/lib/ads-map/model";
import { loadAdsCallSignals } from "@/lib/integrations/google-ads/service";
import { clientGbpLocations } from "@/lib/publications/gbp-client-locations";
import { clientLocalPages } from "@/lib/site-seo/service";
import { localPagesAction, type LocalPageRow } from "@/lib/site-seo/model";
import { actionsOf, adsOf, contactsOf, lsaOf, mapsOf, organicOf, type AdsWeekInput, type CompetitionAction, type ContactsView, type LsaView, type MapsView, type OrganicView, type AdsView } from "./competition-model";

export type ClientCompetition = { contacts: ContactsView; organic: OrganicView; maps: MapsView; ads: AdsView; lsa: LsaView; actions: CompetitionAction[]; hasAds: boolean; hasLsaCampaign: boolean;
  /** Pages du site dédiées aux communes des cartes Google Maps (null : sitemap ou plan pas encore relevé). */
  localPages: { rows: LocalPageRow[]; sitemapAt: string; planAt: string } | null };

const DAY = 86_400_000;
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

export async function loadClientCompetition(client: { id: string; name: string; website: string | null }, now = new Date()): Promise<ClientCompetition> {
  const db = getSupabaseServerClient();
  const optional = async <T,>(query: PromiseLike<{ data: T | null; error: unknown }>): Promise<T | null> => { try { const r = await query; return r.error ? null : r.data; } catch { return null; } };
  const snapshots = (provider: string, metricKey: string | null, sinceDays: number, limit: number) => {
    let query = db.from("metric_snapshots").select("metric_key,period_start,period_end,fetched_at,data").eq("client_id", client.id).eq("provider", provider)
      .gte("fetched_at", new Date(now.getTime() - sinceDays * DAY).toISOString());
    if (metricKey) query = query.eq("metric_key", metricKey);
    return optional(query.order("fetched_at", { ascending: false }).limit(limit));
  };
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  type Snap = { metric_key: string; period_start: string; period_end: string; fetched_at: string; data: unknown };
  const [ranks, grids, competition, adsMap, weeks, gbp, leads, ads] = await Promise.all([
    snapshots(RANKS_PROVIDER, RANKS_WEEKLY, 60, 1),
    snapshots(GEOGRID_PROVIDER, null, 60, 30),
    snapshots(COMPETITION_PROVIDER, null, 60, 1),
    snapshots(ADS_MAP_PROVIDER, ADS_MAP_REPORT, 90, 1),
    // Un bilan glissant par jour : 40 lignes couvrent les 4 semaines sans chevauchement.
    snapshots("google-ads", "weekly_summary", 40, 40),
    optional(db.from("local_seo_snapshots").select("period_start,period_end,metrics,previous_metrics,fetched_at").eq("client_id", client.id).order("fetched_at", { ascending: false }).limit(1)),
    optional(db.from("leads").select("source,state").eq("client_id", client.id).gte("received_at", since).limit(2000)),
    loadAdsCallSignals(client.id, now).catch(() => ({ ok: false as const, message: "Google Ads n’a pas répondu. Rechargez la page." })),
  ]);

  const report = readRanksReport(((ranks ?? []) as Snap[])[0]?.data);
  // Une carte par recherche (la plus récente), trois au plus.
  const gridRows = (grids ?? []) as Snap[];
  const latestGrids: GeogridSnapshot[] = gridRows.filter((row, i, all) => all.findIndex((other) => other.metric_key === row.metric_key) === i)
    .flatMap((row) => { const grid = readGeogrid(row.data); return grid ? [grid] : []; }).slice(0, 3);
  const comp = readCompetition(((competition ?? []) as Snap[])[0]?.data);
  const map = readAdsMap(((adsMap ?? []) as Snap[])[0]?.data);
  // Une semaine par début de période (la plus récente gagne).
  const byStart = new Map<string, AdsWeekInput>();
  for (const row of (weeks ?? []) as Snap[]) if (!byStart.has(row.period_start)) {
    const d = rec(row.data);
    byStart.set(row.period_start, { start: row.period_start, end: row.period_end, cost: num(d.cost), clicks: num(d.clicks), conversions: num(d.conversions), impressions: num(d.impressions) });
  }

  // Fiche Google : statistiques du dernier relevé hebdomadaire ; sans relevé, on distingue « pas de fiche » et « refusé ».
  const gbpRow = ((gbp ?? []) as { period_start: string; period_end: string; metrics: unknown; previous_metrics: unknown }[])[0] ?? null;
  const calls = gbpRow ? num(rec(gbpRow.metrics).calls) : null;
  let gbpState: "ok" | "no_listing" | "no_metrics" = gbpRow && gbpRow.metrics ? "ok" : "no_metrics";
  if (!gbpRow) {
    const locations = await clientGbpLocations(db as unknown as SupabaseClient, client.id).catch(() => null);
    if (locations && !locations.length) gbpState = "no_listing";
  }
  const leadRows = leads as { source: string; state: string }[] | null;
  const leadsInput = leadRows ? { form: leadRows.filter((l) => l.state !== "spam" && l.source === "form").length, other: leadRows.filter((l) => l.state !== "spam" && l.source !== "form").length, since: since.slice(0, 10) } : null;

  const hasAds = ads !== null;
  const hasLsaCampaign = Boolean(ads && ads.ok && ads.signals.lsa !== null);
  const contacts = contactsOf({ gbp: gbpRow ? { periodStart: gbpRow.period_start, periodEnd: gbpRow.period_end, calls, previousCalls: num(rec(gbpRow.previous_metrics).calls) } : null, gbpState, ads, leads: leadsInput, hasAds });
  const organic = organicOf(report);
  const maps = mapsOf({ grids: latestGrids, competition: comp, clientName: client.name });
  const domain = report?.clientDomain ?? map?.clientDomain ?? (client.website ? client.website.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] : null);
  const adsView = adsOf({ weeks: [...byStart.values()], map, ranks: report, clientName: client.name, clientDomain: domain });
  const lsa = lsaOf(report, { name: client.name, domain });
  const actions = actionsOf({ clientId: client.id, clientName: client.name, contacts, organic, maps, ads: adsView, lsa, hasLsaCampaign });
  const localPages = await clientLocalPages(client.id).catch(() => null);
  const pagesAction = localPages ? localPagesAction(localPages.rows, client.name) : null;
  if (pagesAction) actions.push({ area: "Site", ...pagesAction, cta: { kind: "link", href: "#pages-locales", label: "Voir les pages" } });
  return { contacts, organic, maps, ads: adsView, lsa, hasAds, hasLsaCampaign, actions, localPages };
}
