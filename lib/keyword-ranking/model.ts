// Classement quotidien par mot clé Google Ads (Agent Veille concurrence) : chaque jour, les mots clés de la campagne
// du client sont posés à Google depuis ses villes cibles (DataForSEO, file standard, 1re page). Pour chaque mot clé,
// classement des entreprises qui ressortent en haut de la page (annonces, pack Google Maps, résultats naturels hors
// annuaires), le client toujours inclus, et alertes du jour par rapport au relevé de la veille.
// Règles PURES (aucun appel réseau, aucune base). Rien n'est estimé : une ville non relevée reste « non relevée »,
// une entreprise absente de la 1re page est « non vue », jamais une place inventée.
import { hostOf, normalizeName } from "@/lib/local-competition/model";

export const KEYWORD_RANKING_PROVIDER = "keyword-ranking";
export const KEYWORD_RANKING_PENDING = "pending";
export const KEYWORD_RANKING_DAILY = "daily";
export const KEYWORD_RANKING_FAILURE_ACTION = "keyword_ranking.failed";
/** Réglages : 10 mots clés et 5 villes au plus, 50 recherches par jour au plus. */
export const MAX_RANKING_KEYWORDS = 10;
export const MAX_RANKING_CITIES = 5;
/** Taille du classement affiché par mot clé (le client est ajouté en plus s'il n'y figure pas). */
export const RANKING_SIZE = 10;
/** 1re page Google seulement (10 résultats naturels, annonces et pack Maps compris). */
export const RANKING_DEPTH = 10;
/** Relevé du jour déposé à partir de 6 h (heure de Paris), pour une alerte le matin. */
export const RANKING_HOUR_PARIS = 6;
export const RANKING_RETRY_HOURS = 3;
/** Tâches toujours en file 6 h après le dépôt : abandonnées, villes « non relevées ». */
export const RANKING_PENDING_MAX_HOURS = 6;

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const clean = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const domainMatch = (a: string | null, b: string | null) => Boolean(a && b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)));

// ——— Réglages ———

export type RankingCity = { name: string; lat: number; lng: number };
export type RankingSettings = { keywords: string[]; cities: RankingCity[] };

export function readRankingCities(value: unknown): RankingCity[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).map(rec).flatMap((row) => {
    const name = typeof row.name === "string" ? clean(row.name, 60) : "";
    const lat = num(row.lat), lng = num(row.lng);
    return name.length >= 2 && lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [{ name, lat, lng }] : [];
  }).slice(0, MAX_RANKING_CITIES);
}

export function readRankingKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value as unknown[]) {
    if (typeof raw !== "string") continue;
    const keyword = clean(raw.toLowerCase(), 80);
    if (keyword.length < 3 || out.some((k) => normalizeName(k) === normalizeName(keyword))) continue;
    out.push(keyword);
  }
  return out.slice(0, MAX_RANKING_KEYWORDS);
}

/** Saisie « un par ligne » : mots clés (10 au plus) ou villes (5 au plus). */
export function parseLines(text: unknown, kind: "keywords" | "cities"): { ok: true; lines: string[] } | { ok: false; message: string } {
  if (typeof text !== "string") return { ok: true, lines: [] };
  const max = kind === "keywords" ? MAX_RANKING_KEYWORDS : MAX_RANKING_CITIES;
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/).map((l) => clean(kind === "keywords" ? l.toLowerCase() : l, kind === "keywords" ? 80 : 60)).filter(Boolean)) {
    if (line.length < (kind === "keywords" ? 3 : 2)) return { ok: false, message: `${kind === "keywords" ? "Mot clé" : "Ville"} trop court : « ${line} ».` };
    if (!lines.some((l) => normalizeName(l) === normalizeName(line))) lines.push(line);
  }
  if (lines.length > max) return { ok: false, message: kind === "keywords" ? `${max} mots clés au plus.` : `${max} villes au plus.` };
  return { ok: true, lines };
}

/** Recherches du jour : chaque mot clé depuis chaque ville (k = index du mot clé, c = index de la ville). */
export function rankingJobs(settings: RankingSettings): { keyword: string; lat: number; lng: number; k: number; c: number }[] {
  return settings.keywords.flatMap((keyword, k) => settings.cities.map((city, c) => ({ keyword, lat: city.lat, lng: city.lng, k, c })));
}

// ——— Cadence ———

/** Jour de Paris (AAAA-MM-JJ) et heure de Paris. */
export function parisClock(now: Date): { day: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

/** Relevé dû : pas encore fait aujourd'hui (heure de Paris), à partir de 6 h, 3 h après un échec du jour. */
export function rankingDue(input: { lastDay: string | null; lastFailureAt: string | null }, now: Date): boolean {
  const { day, hour } = parisClock(now);
  if (hour < RANKING_HOUR_PARIS || input.lastDay === day) return false;
  const failure = input.lastFailureAt ? Date.parse(input.lastFailureAt) : NaN;
  return !(Number.isFinite(failure) && now.getTime() - failure < RANKING_RETRY_HOURS * 3_600_000);
}

// ——— Lecture d'une page de résultats ———

/** Annuaires, réseaux sociaux et comparateurs : pas des entreprises concurrentes (résultats naturels seulement). */
const NOT_A_BUSINESS = /(^|\.)(pagesjaunes|mappy|bottin|telephone\.city|societe\.com|pappers|verif\.com|manageo|infobel|cylex|hoodspot|justacote|kompass|europages|118712|118000|facebook|instagram|linkedin|youtube|tiktok|pinterest|twitter|x\.com|wikipedia|yelp|tripadvisor|trustpilot|leboncoin|starofservice|habitatpresto|travaux\.com|houzz|quotatis|123devis|ootravaux|allovoisins|nextdoor|indeed|google|lesbonsartisans|trouver-un-artisan|travaux-france|bobex|homebook|quelleentreprise|mon-artisan|monartisan|maisonapart|batiweb|annuaire)/i;
export const isDirectory = (domain: string) => NOT_A_BUSINESS.test(domain) || /annuaire|pages-?pro/i.test(domain);

export type SerpEntry = { kind: "ad" | "maps" | "organic"; name: string; domain: string | null; rating: number | null; reviews: number | null; title: string | null };
/** Réponse task_get/advanced : entrées dans l'ordre d'affichage (annonces, pack Maps, résultats naturels). */
export type RankingRead = { state: "ready"; entries: SerpEntry[] } | { state: "pending" } | { state: "failed"; noCredit: boolean };

export function readRankingSerp(status: number, body: unknown): RankingRead {
  const root = rec(body);
  if (status === 402) return { state: "failed", noCredit: true };
  const task = rec(Array.isArray(root.tasks) ? (root.tasks as unknown[])[0] : null);
  const code = typeof task.status_code === "number" ? task.status_code : null;
  if (code === 40601 || code === 40602) return { state: "pending" };
  if (status === 200 && root.status_code === 20000 && code === 40102) return { state: "ready", entries: [] };
  if (status !== 200 || root.status_code !== 20000 || code !== 20000) return { state: "failed", noCredit: code === 40200 || code === 40210 };
  const result = rec(Array.isArray(task.result) ? (task.result as unknown[])[0] : null);
  const items = (Array.isArray(result.items) ? (result.items as unknown[]).map(rec) : [])
    .filter((item) => item.type === "paid" || item.type === "local_pack" || item.type === "organic")
    .map((item, i) => ({ item, order: num(item.rank_absolute) ?? 1000 + i }))
    .sort((a, b) => a.order - b.order);
  const entries: SerpEntry[] = [];
  for (const { item } of items) {
    const domain = hostOf(item.domain ?? item.url);
    const title = typeof item.title === "string" && item.title.trim() ? clean(item.title, 120) : null;
    if (item.type === "paid") { if (domain) entries.push({ kind: "ad", name: domain, domain, rating: null, reviews: null, title }); continue; }
    if (item.type === "local_pack") {
      if (!title && !domain) continue;
      const rating = rec(item.rating);
      entries.push({ kind: "maps", name: title ?? domain!, domain, rating: num(rating.value), reviews: num(rating.votes_count), title });
      continue;
    }
    if (domain && !isDirectory(domain)) entries.push({ kind: "organic", name: domain, domain, rating: null, reviews: null, title });
  }
  return { state: "ready", entries: entries.slice(0, 40) };
}

// ——— Classement ———

export type PlaceKind = "ad" | "maps" | "organic";
/** Une entreprise sur la page d'une ville : sa place parmi les entreprises (1 = la première vue) et où elle apparaît. */
export type CityPlace = { place: number; kinds: PlaceKind[] };
export type RankedBusiness = {
  name: string; domain: string | null; client: boolean;
  /** Visibilité : 10 points pour la 1re place d'une ville … 1 point pour la 10e, rapportés au maximum (0-100). */
  score: number;
  /** Place dans le classement du mot clé (1 = la plus visible). */
  rank: number;
  /** Une case par ville du relevé (null = ville non relevée ou entreprise non vue). */
  cities: (CityPlace | null)[];
  rating: number | null; reviews: number | null; adText: string | null;
};
export type KeywordRanking = { keyword: string; measured: number; top: RankedBusiness[]; client: RankedBusiness | null; clientAds: number };
export type RankingReport = {
  version: 1; day: string; postedAt: string; collectedAt: string; clientName: string; clientDomain: string | null;
  cities: string[]; measured: boolean[][]; keywords: KeywordRanking[]; alerts: RankingAlert[]; searches: number;
};

const keyOf = (entry: { name: string; domain: string | null }) => (entry.domain ? `d:${entry.domain}` : `n:${normalizeName(entry.name)}`);

export function isClientEntry(entry: { name: string; domain: string | null }, client: { name: string; domain: string | null }): boolean {
  if (domainMatch(entry.domain, client.domain)) return true;
  const brand = normalizeName(client.name);
  return brand.length >= 3 && ` ${normalizeName(entry.name)} `.includes(` ${brand} `);
}

/** Entreprises d'une page, dans l'ordre d'apparition, sans doublon (une fiche Maps et son site = la même entreprise). */
export function pagePlaces(entries: readonly SerpEntry[], client: { name: string; domain: string | null }) {
  const out: { key: string; name: string; domain: string | null; client: boolean; kinds: PlaceKind[]; rating: number | null; reviews: number | null; adText: string | null }[] = [];
  for (const entry of entries) {
    const isClient = isClientEntry(entry, client);
    const existing = out.find((row) => (isClient && row.client) || row.key === keyOf(entry) || (entry.domain && row.domain === entry.domain) || (!entry.domain && normalizeName(row.name) === normalizeName(entry.name)));
    if (existing) {
      if (!existing.kinds.includes(entry.kind)) existing.kinds.push(entry.kind);
      if (entry.kind === "maps") { existing.name = entry.name; existing.rating ??= entry.rating; existing.reviews ??= entry.reviews; existing.domain ??= entry.domain; }
      if (entry.kind === "ad") existing.adText ??= entry.title;
      continue;
    }
    out.push({ key: keyOf(entry), name: entry.name, domain: entry.domain, client: isClient, kinds: [entry.kind], rating: entry.rating, reviews: entry.reviews, adText: entry.kind === "ad" ? entry.title : null });
  }
  return out;
}

export function buildKeywordRanking(keyword: string, pages: readonly (readonly SerpEntry[] | null)[], client: { name: string; domain: string | null }): KeywordRanking {
  const measured = pages.filter(Boolean).length;
  const byKey = new Map<string, Omit<RankedBusiness, "rank">>();
  let clientAds = 0;
  pages.forEach((page, c) => {
    if (!page) return;
    const places = pagePlaces(page, client);
    if (places.some((p) => p.client && p.kinds.includes("ad"))) clientAds++;
    places.forEach((p, i) => {
      const key = p.client ? "client" : p.domain ? `d:${p.domain}` : `n:${normalizeName(p.name)}`;
      const row = byKey.get(key) ?? { name: p.name, domain: p.domain, client: p.client, score: 0, cities: pages.map(() => null), rating: null, reviews: null, adText: null };
      row.cities[c] = { place: i + 1, kinds: p.kinds };
      row.score += Math.max(0, RANKING_SIZE + 1 - (i + 1));
      if (p.kinds.includes("maps")) row.name = p.name;
      row.domain ??= p.domain; row.rating ??= p.rating; row.reviews ??= p.reviews; row.adText ??= p.adText;
      byKey.set(key, row);
    });
  });
  const max = Math.max(1, measured * RANKING_SIZE);
  const best = (row: Omit<RankedBusiness, "rank">) => Math.min(...row.cities.map((c) => c?.place ?? 99));
  const ranked = [...byKey.values()].map((row) => ({ ...row, score: Math.round((row.score / max) * 100) }))
    .sort((a, b) => b.score - a.score || best(a) - best(b) || a.name.localeCompare(b.name))
    .map((row, i) => ({ ...row, rank: i + 1 }));
  const top = ranked.slice(0, RANKING_SIZE);
  const clientRow = ranked.find((row) => row.client) ?? null;
  return { keyword, measured, top, client: clientRow, clientAds };
}

// ——— Alertes du jour ———

export type RankingAlert = { keyword: string; kind: "client_up" | "client_down" | "client_ads_lost" | "client_ads_back" | "new_rival" | "overtaken"; text: string; severity: "high" | "medium" | "low" };

const placeLabel = (rank: number | null) => (rank === null ? "non vu" : `${rank}${rank === 1 ? "er" : "e"}`);

/** Changements par rapport au relevé précédent (mots clés relevés les deux jours seulement). */
export function rankingAlerts(today: readonly KeywordRanking[], previous: readonly KeywordRanking[] | null, clientName: string): RankingAlert[] {
  if (!previous) return [];
  const alerts: RankingAlert[] = [];
  for (const row of today) {
    const before = previous.find((p) => p.keyword === row.keyword);
    if (!before || !row.measured || !before.measured) continue;
    const now = row.client?.rank ?? null, was = before.client?.rank ?? null;
    const moved = (was ?? 99) - (now ?? 99);
    const crossed = (limit: number) => (was === null || was > limit) !== (now === null || now > limit);
    if (now !== was && (Math.abs(moved) >= 2 || crossed(3) || crossed(10))) {
      const up = moved > 0;
      alerts.push({ keyword: row.keyword, kind: up ? "client_up" : "client_down", severity: up ? "low" : (was !== null && was <= 3) || crossed(10) ? "high" : "medium",
        text: `« ${row.keyword} » : ${clientName} ${up ? "monte" : "recule"} de ${placeLabel(was)} à ${placeLabel(now)}.` });
    }
    if (before.clientAds > 0 && row.clientAds === 0) alerts.push({ keyword: row.keyword, kind: "client_ads_lost", severity: "high", text: `« ${row.keyword} » : annonce de ${clientName} vue hier dans ${before.clientAds} ville(s), nulle part aujourd'hui.` });
    else if (before.clientAds === 0 && row.clientAds > 0) alerts.push({ keyword: row.keyword, kind: "client_ads_back", severity: "low", text: `« ${row.keyword} » : annonce de ${clientName} de nouveau visible (${row.clientAds} ville(s)).` });
    const knownBefore = new Set(before.top.map((b) => b.domain ?? normalizeName(b.name)));
    const newcomers = row.top.filter((b) => !b.client && b.rank <= 5 && !knownBefore.has(b.domain ?? normalizeName(b.name)));
    for (const b of newcomers.slice(0, 2)) alerts.push({ keyword: row.keyword, kind: "new_rival", severity: "medium", text: `« ${row.keyword} » : nouveau concurrent ${b.rank}${b.rank === 1 ? "er" : "e"}, ${b.name}${b.domain && b.domain !== b.name ? ` (${b.domain})` : ""}.` });
    if (now !== null && was !== null) {
      const aheadBefore = new Set(before.top.filter((b) => !b.client && b.rank < was).map((b) => b.domain ?? normalizeName(b.name)));
      const passed = row.top.filter((b) => !b.client && b.rank < now && !aheadBefore.has(b.domain ?? normalizeName(b.name)) && knownBefore.has(b.domain ?? normalizeName(b.name)));
      if (passed.length) alerts.push({ keyword: row.keyword, kind: "overtaken", severity: "medium", text: `« ${row.keyword} » : ${passed.slice(0, 3).map((b) => b.name).join(", ")} passe${passed.length > 1 ? "nt" : ""} devant ${clientName}.` });
    }
  }
  const order = { high: 0, medium: 1, low: 2 } as const;
  return alerts.sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 30);
}

// ——— Relevé en file et rapport ———

export type RankingTask = { id: string; k: number; c: number };
export type RankingPending = { version: 1; day: string; postedAt: string; keywords: string[]; cities: RankingCity[]; tasks: RankingTask[] };

export function readRankingPending(value: unknown): RankingPending | null {
  const data = rec(value);
  if (data.version !== 1 || typeof data.postedAt !== "string" || typeof data.day !== "string" || !Array.isArray(data.tasks)) return null;
  const keywords = readRankingKeywords(data.keywords), cities = readRankingCities(data.cities);
  const tasks = (data.tasks as unknown[]).map(rec).flatMap((t) => (typeof t.id === "string" && Number.isInteger(t.k) && Number.isInteger(t.c) && (t.k as number) < keywords.length && (t.c as number) < cities.length ? [{ id: t.id, k: t.k as number, c: t.c as number }] : []));
  return { version: 1, day: data.day, postedAt: data.postedAt, keywords, cities, tasks };
}

export function buildRankingReport(input: {
  pending: RankingPending; now: Date; client: { name: string; domain: string | null };
  results: readonly { k: number; c: number; entries: SerpEntry[] | null }[]; previous: RankingReport | null;
}): RankingReport {
  const { keywords, cities } = input.pending;
  const pages: (SerpEntry[] | null)[][] = keywords.map(() => cities.map(() => null));
  for (const r of input.results) if (pages[r.k] && r.c < cities.length) pages[r.k][r.c] = r.entries;
  const rankings = keywords.map((keyword, k) => buildKeywordRanking(keyword, pages[k], input.client));
  return {
    version: 1, day: input.pending.day, postedAt: input.pending.postedAt, collectedAt: input.now.toISOString(), clientName: input.client.name, clientDomain: input.client.domain,
    cities: cities.map((c) => c.name), measured: pages.map((row) => row.map(Boolean)), keywords: rankings,
    alerts: rankingAlerts(rankings, input.previous?.keywords ?? null, input.client.name), searches: input.results.length,
  };
}

export function readRankingReport(value: unknown): RankingReport | null {
  const data = rec(value);
  if (data.version !== 1 || typeof data.day !== "string" || typeof data.collectedAt !== "string" || !Array.isArray(data.keywords) || !Array.isArray(data.cities)) return null;
  return { ...(data as unknown as RankingReport), alerts: Array.isArray(data.alerts) ? data.alerts as RankingAlert[] : [], measured: Array.isArray(data.measured) ? data.measured as boolean[][] : [] };
}

// ——— Notification du jour ———

export const RANKING_NOTICE_PREFIX = "keyword_rank:";
/** Une notification par client et par jour : jour, nombre d'alertes, client (texte du push). */
export const rankingNoticeKey = (day: string, alerts: number, clientId: string) => `${RANKING_NOTICE_PREFIX}${day}:${Math.min(alerts, 999)}:${clientId}`;
export function rankingNoticeText(key: string | null | undefined): string {
  const match = /^keyword_rank:(\d{4}-\d{2}-\d{2}):(\d{1,3}):/.exec(key ?? "");
  if (!match) return "Classement Google du jour par mot clé disponible.";
  const n = Number(match[2]);
  return n ? `Classement Google du jour par mot clé : ${n} changement${n > 1 ? "s" : ""} à voir.` : "Classement Google du jour par mot clé : aucun changement notable.";
}

/** Réponse du géocodeur de la Géoplateforme (communes) → ville ; null si rien de sûr. */
export function readCityGeocode(name: string, body: unknown): RankingCity | null {
  const features = rec(body).features;
  if (!Array.isArray(features) || !features.length) return null;
  const f = rec(features[0]);
  const coords = rec(f.geometry).coordinates, props = rec(f.properties);
  if (!Array.isArray(coords) || typeof coords[0] !== "number" || typeof coords[1] !== "number") return null;
  if (typeof props.score === "number" && props.score < 0.5) return null;
  const label = typeof props.city === "string" && props.city.trim() ? props.city : typeof props.name === "string" && props.name.trim() ? props.name : name;
  return { name: clean(label, 60), lat: Math.round(coords[1] * 1e5) / 1e5, lng: Math.round(coords[0] * 1e5) / 1e5 };
}
