// Carte des annonces Google (Agent Veille concurrence) : les recherches du client posées à Google depuis une grille de
// points couvrant sa zone de clientèle, pour voir QUI fait de la publicité Google Ads, sur QUELLES recherches et OÙ,
// face à la campagne du client. Règles PURES (aucun appel réseau, aucune base). Rien n'est estimé : un point non relevé
// reste « non relevé », un point sans annonce est « aucune annonce vue à ce moment-là ».
import { geogridPoints, type GeoPoint, type GeogridSnapshot } from "@/lib/local-geogrid/model";
import { normalizeName } from "@/lib/local-competition/model";
import { domainMatch, type RankSerp } from "@/lib/competitor-ranks/model";

export const ADS_MAP_PROVIDER = "ads-map";
export const ADS_MAP_PENDING = "pending";
export const ADS_MAP_REPORT = "monthly";
/** 5 × 5 points espacés de 6 km : une zone de 24 × 24 km autour du centre de la zone de clientèle. */
export const ADS_MAP_SIZE = 5;
export const ADS_MAP_SPACING_KM = 6;
export const ADS_MAP_MAX_KEYWORDS = 3;
/** Relevé programmé tous les 28 jours ; 3 relevés au plus sur 30 jours par client (lancements manuels compris). */
export const ADS_MAP_INTERVAL_DAYS = 28;
export const ADS_MAP_RETRY_HOURS = 24;
export const ADS_MAP_MAX_RUNS_30D = 3;
/** Tâches toujours en file 12 h après le dépôt : abandonnées, points « non relevés ». */
export const ADS_MAP_PENDING_MAX_HOURS = 12;

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

export type AdsMapCenter = GeoPoint & { origin: "listing" | "competitors" | "zone"; listingKm?: number };

/** Centre de la carte : celui de la carte Google Maps la plus récente (zone de clientèle d'abord, puis fiche, puis concurrents). */
export function adsMapCenter(centers: readonly unknown[]): AdsMapCenter | null {
  const valid = centers.map(rec).flatMap((c) => {
    const lat = num(c.lat), lng = num(c.lng);
    if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return [];
    const origin = c.origin === "zone" || c.origin === "listing" ? c.origin : "competitors";
    const listingKm = num(c.listingKm);
    return [{ lat, lng, origin, ...(listingKm !== null ? { listingKm } : {}) } as AdsMapCenter];
  });
  return valid.find((c) => c.origin === "zone") ?? valid.find((c) => c.origin === "listing") ?? valid[0] ?? null;
}

/** Recherches de la carte : celles choisies pour le client, sinon celles de ses cartes Google Maps (3 au plus). */
export function adsMapKeywords(manual: readonly string[], gridKeywords: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of [...manual, ...(manual.length ? [] : gridKeywords)]) {
    const keyword = typeof raw === "string" ? raw.replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 120) : "";
    if (keyword.length < 3 || out.some((k) => normalizeName(k) === normalizeName(keyword))) continue;
    out.push(keyword);
    if (out.length >= ADS_MAP_MAX_KEYWORDS) break;
  }
  return out;
}

export function adsMapDue(input: { lastAt: string | null; lastFailureAt: string | null; runs30d: number }, now: Date): boolean {
  if (input.runs30d >= ADS_MAP_MAX_RUNS_30D) return false;
  const last = input.lastAt ? Date.parse(input.lastAt) : NaN, failure = input.lastFailureAt ? Date.parse(input.lastFailureAt) : NaN;
  if (Number.isFinite(failure) && now.getTime() - failure < ADS_MAP_RETRY_HOURS * 3_600_000 && (!Number.isFinite(last) || failure > last)) return false;
  return !Number.isFinite(last) || now.getTime() - last >= ADS_MAP_INTERVAL_DAYS * 86_400_000 - 3_600_000;
}

// ——— Relevé en file ———

/** Une tâche DataForSEO : recherche k (index dans keywords) depuis le point p (index dans la grille). */
export type AdsMapTask = { id: string; k: number; p: number };
export type AdsMapPending = { version: 1; postedAt: string; center: AdsMapCenter; size: number; spacingKm: number; keywords: string[]; tasks: AdsMapTask[] };

/** Tâches à déposer, dans l'ordre : recherche par recherche, point par point. */
export function adsMapJobs(center: GeoPoint, keywords: readonly string[], size = ADS_MAP_SIZE, spacingKm = ADS_MAP_SPACING_KM): { keyword: string; lat: number; lng: number; k: number; p: number }[] {
  const points = geogridPoints(center, size, spacingKm);
  return keywords.flatMap((keyword, k) => points.map((point, p) => ({ keyword, lat: point.lat, lng: point.lng, k, p })));
}

export function readAdsMapPending(value: unknown): AdsMapPending | null {
  const data = rec(value), center = adsMapCenter([data.center]);
  const size = num(data.size), spacingKm = num(data.spacingKm);
  if (data.version !== 1 || typeof data.postedAt !== "string" || !center || !size || !spacingKm || !Array.isArray(data.keywords) || !Array.isArray(data.tasks)) return null;
  const keywords = (data.keywords as unknown[]).filter((k): k is string => typeof k === "string");
  const tasks = (data.tasks as unknown[]).map(rec).flatMap((t) => (typeof t.id === "string" && Number.isInteger(t.k) && Number.isInteger(t.p) && (t.k as number) < keywords.length && (t.p as number) < size * size ? [{ id: t.id, k: t.k as number, p: t.p as number }] : []));
  return { version: 1, postedAt: data.postedAt, center, size, spacingKm, keywords, tasks };
}

// ——— Rapport ———

/** Un point : annonceurs vus (index dans advertisers, dans l'ordre d'affichage) et place de l'annonce du client (1 = 1re annonce). */
export type AdsMapCell = { ads: number[]; client: number | null };
export type AdsMapAdvertiser = { domain: string; title: string | null; description: string | null; points: number; keywords: string[] };
export type AdsMapKeyword = { keyword: string; cells: (AdsMapCell | null)[]; measured: number; withAds: number; client: number; competitorsOnly: number };
export type AdsMapReport = {
  version: 1; postedAt: string; collectedAt: string; center: AdsMapCenter; size: number; spacingKm: number; device: "desktop";
  clientDomain: string | null; keywords: AdsMapKeyword[]; advertisers: AdsMapAdvertiser[];
  /** Totaux sur tous les points relevés de toutes les recherches. */
  totals: { measured: number; withAds: number; client: number; competitorsOnly: number };
};

export function buildAdsMap(input: { postedAt: string; now: Date; center: AdsMapCenter; size: number; spacingKm: number; keywords: readonly string[]; clientDomain: string | null; results: readonly { k: number; p: number; serp: RankSerp | null }[] }): AdsMapReport {
  const n = input.size * input.size;
  const raw: ({ domains: string[]; client: number | null } | null)[][] = input.keywords.map(() => Array.from({ length: n }, () => null));
  const seen = new Map<string, { domain: string; title: string | null; description: string | null; points: number; keywords: Set<string> }>();
  for (const { k, p, serp } of input.results) {
    if (!serp || !raw[k] || p < 0 || p >= n) continue;
    const domains: string[] = [];
    let client: number | null = null;
    serp.paid.forEach((ad, i) => {
      if (domainMatch(ad.domain, input.clientDomain)) { client ??= i + 1; return; }
      if (domains.includes(ad.domain)) return;
      domains.push(ad.domain);
      const entry = seen.get(ad.domain) ?? { domain: ad.domain, title: ad.title, description: ad.description, points: 0, keywords: new Set<string>() };
      entry.points++; entry.keywords.add(input.keywords[k]); entry.title ??= ad.title; entry.description ??= ad.description;
      seen.set(ad.domain, entry);
    });
    raw[k][p] = { domains, client };
  }
  const advertisers: AdsMapAdvertiser[] = [...seen.values()].sort((a, b) => b.points - a.points || a.domain.localeCompare(b.domain)).slice(0, 30)
    .map((a) => ({ domain: a.domain, title: a.title, description: a.description, points: a.points, keywords: input.keywords.filter((kw) => a.keywords.has(kw)) }));
  const index = new Map(advertisers.map((a, i) => [a.domain, i]));
  const totals = { measured: 0, withAds: 0, client: 0, competitorsOnly: 0 };
  const keywords = input.keywords.map((keyword, k) => {
    const cells = raw[k].map((cell) => (cell ? { ads: cell.domains.flatMap((d) => (index.has(d) ? [index.get(d)!] : [])), client: cell.client } : null));
    const live = cells.filter((c): c is AdsMapCell => c !== null);
    const row = { keyword, cells, measured: live.length, withAds: live.filter((c) => c.ads.length || c.client !== null).length, client: live.filter((c) => c.client !== null).length, competitorsOnly: live.filter((c) => c.ads.length && c.client === null).length };
    totals.measured += row.measured; totals.withAds += row.withAds; totals.client += row.client; totals.competitorsOnly += row.competitorsOnly;
    return row;
  });
  return { version: 1, postedAt: input.postedAt, collectedAt: input.now.toISOString(), center: input.center, size: input.size, spacingKm: input.spacingKm, device: "desktop", clientDomain: input.clientDomain, keywords, advertisers, totals };
}

export function readAdsMap(value: unknown): AdsMapReport | null {
  const data = rec(value), center = adsMapCenter([data.center]);
  const size = num(data.size), spacingKm = num(data.spacingKm);
  if (data.version !== 1 || typeof data.postedAt !== "string" || typeof data.collectedAt !== "string" || !center || !size || !spacingKm || !Array.isArray(data.keywords) || !Array.isArray(data.advertisers)) return null;
  const advertisers = (data.advertisers as unknown[]).map(rec).flatMap((a) => (typeof a.domain === "string" ? [{ domain: a.domain, title: typeof a.title === "string" ? a.title : null, description: typeof a.description === "string" ? a.description : null, points: num(a.points) ?? 0, keywords: Array.isArray(a.keywords) ? (a.keywords as unknown[]).filter((k): k is string => typeof k === "string") : [] }] : []));
  const keywords = (data.keywords as unknown[]).map(rec).flatMap((row) => {
    if (typeof row.keyword !== "string" || !Array.isArray(row.cells)) return [];
    const cells = (row.cells as unknown[]).slice(0, size * size).map((c) => {
      if (c === null) return null;
      const cell = rec(c);
      return { ads: Array.isArray(cell.ads) ? (cell.ads as unknown[]).filter((i): i is number => Number.isInteger(i) && (i as number) >= 0 && (i as number) < advertisers.length) : [], client: num(cell.client) };
    });
    return [{ keyword: row.keyword, cells, measured: num(row.measured) ?? 0, withAds: num(row.withAds) ?? 0, client: num(row.client) ?? 0, competitorsOnly: num(row.competitorsOnly) ?? 0 }];
  });
  const t = rec(data.totals);
  return { version: 1, postedAt: data.postedAt, collectedAt: data.collectedAt, center, size, spacingKm, device: "desktop", clientDomain: typeof data.clientDomain === "string" ? data.clientDomain : null, keywords, advertisers,
    totals: { measured: num(t.measured) ?? 0, withAds: num(t.withAds) ?? 0, client: num(t.client) ?? 0, competitorsOnly: num(t.competitorsOnly) ?? 0 } };
}

/** Grille au format attendu par le fond de plan (StreetMap). */
export const adsMapGrid = (report: AdsMapReport): Pick<GeogridSnapshot, "center" | "size" | "spacingKm"> => ({ center: report.center, size: report.size, spacingKm: report.spacingKm });

/** Phrase lisible par le client pour une recherche. */
export function adsMapSentence(row: AdsMapKeyword, report: AdsMapReport, clientName: string): string {
  if (!row.measured) return `« ${row.keyword} » : aucun point relevé.`;
  const top = report.advertisers.map((a, i) => ({ a, n: row.cells.filter((c) => c?.ads.includes(i)).length })).filter((x) => x.n).sort((x, y) => y.n - x.n)[0];
  const parts = [`« ${row.keyword} » : annonces vues sur ${row.withAds} des ${row.measured} points relevés`];
  parts.push(row.client ? `annonce de ${clientName} sur ${row.client} point${row.client > 1 ? "s" : ""}` : `annonce de ${clientName} vue nulle part à ce moment-là`);
  if (row.competitorsOnly) parts.push(`${row.competitorsOnly} point${row.competitorsOnly > 1 ? "s" : ""} où seuls des concurrents s'affichent`);
  if (top) parts.push(`concurrent le plus présent : ${top.a.domain} (${top.n} point${top.n > 1 ? "s" : ""})`);
  return `${parts.join(" · ")}.`;
}
