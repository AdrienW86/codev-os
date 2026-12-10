// Carte de positions Google Maps (lot 7, DataForSEO) : la même recherche est relevée depuis 49 points (grille 7 × 7,
// 1,5 km entre deux points) autour de la fiche du client, pour voir où elle apparaît dans le top 3, plus loin, ou pas
// du tout. Règles PURES, sans import. Une position absente est « au-delà de 20 », jamais un chiffre inventé.

export const GEOGRID_PROVIDER = "local-geogrid";
export const GEOGRID_SIZE = 7;
export const GEOGRID_SPACING_KM = 1.5;
export const GEOGRID_DEPTH = 20;
export const GEOGRID_MAX_KEYWORDS = 3;
export const GEOGRID_INTERVAL_DAYS = 7;
export const GEOGRID_RETRY_HOURS = 24;
/** Recherche sans aucune fiche Google Maps (DataForSEO 40102 « No Search Results ») : pas de nouvel envoi payé avant 30 jours. */
export const GEOGRID_EMPTY_RETRY_DAYS = 30;

/** Échec journalisé parce que Google Maps n'a rien renvoyé pour cette recherche (et non une panne du fournisseur). */
export function geogridEmptyFailure(metadata: unknown): boolean {
  const m = (metadata ?? {}) as Record<string, unknown>;
  return m.task === 40102 && m.empty === 1;
}

export type GeoPoint = { lat: number; lng: number };
export type GeogridSnapshot = {
  version: 1; keyword: string; checkedAt: string; size: number; spacingKm: number; depth: number;
  /** zone = fiche Google placée loin de la zone de clientèle (siège, adresse masquée) : grille centrée sur les concurrents ; listingKm = distance de la fiche. */
  center: GeoPoint & { origin: "listing" | "competitors" | "zone"; listingKm?: number };
  /** Position par point, ligne par ligne du nord au sud, d'ouest en est ; null = au-delà de 20 ou non relevé. */
  cells: (number | null)[];
  /** Points dont le relevé a échoué (comptés à part, jamais comme « absent »). */
  failed: number[];
  found: number; top3: number; average: number | null;
  /**
   * Carte des concurrents (mêmes réponses DataForSEO, aucun appel en plus) : fiches qui occupent le top 3 des points
   * (12 au plus, le client exclu) et, par point, les index de ces fiches dans l'ordre 1, 2, 3. Absent des grilles
   * relevées avant cette version.
   */
  rivals?: GeogridRival[];
  podium?: number[][];
  /** Annonces Google Maps vues depuis les points : annonceurs et, par point, leurs index. */
  advertisers?: { name: string; domain: string | null }[];
  adCells?: number[][];
};
export type GeogridRival = { name: string; domain: string | null; rating: number | null; reviews: number | null; lat: number | null; lng: number | null };
/** Résultats d'un point : fiches ordonnées (rang, nom, identifiant) et annonces Maps. */
export type PointSerp = { listings: { rank: number; name: string; placeId: string | null; domain: string | null; rating: number | null; reviews: number | null; lat?: number | null; lng?: number | null }[]; paid: { name: string; domain: string | null }[] };
export const GEOGRID_MAX_RIVALS = 12;

const clean = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const norm = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const finite = (value: unknown, max: number): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= max;

/** Clé de stockage stable d'une recherche (metric_key) : « k:couvreur-perpignan ». */
export const geogridKey = (keyword: string) => `k:${norm(keyword).replace(/ /g, "-").slice(0, 70)}`;

/**
 * Recherches suivies (3 au plus) : le métier, puis les requêtes Search Console du client qui contiennent le métier
 * (les plus vues d'abord), sans celles qui citent le nom de l'entreprise (recherche de marque).
 */
export function geogridKeywords(input: { activity: string; company: string; queries: readonly { query: string; impressions: number }[]; manual?: readonly string[] }): string[] {
  // Recherches choisies dans les réglages du client : elles remplacent le choix automatique.
  const manual = [...new Set((input.manual ?? []).map((k) => clean(k.toLowerCase(), 60)).filter((k) => k.length >= 3))];
  if (manual.length) return manual.slice(0, GEOGRID_MAX_KEYWORDS);
  const activity = clean(input.activity.toLowerCase(), 60);
  if (!activity) return [];
  const stem = norm(activity).split(" ").filter((word) => word.length >= 4).map((word) => word.slice(0, 5));
  const brand = norm(input.company).split(" ").filter((word) => word.length > 3);
  const out = [activity];
  const seen = new Set([norm(activity)]);
  for (const row of [...input.queries].sort((a, b) => b.impressions - a.impressions)) {
    if (out.length >= GEOGRID_MAX_KEYWORDS) break;
    const q = clean(row.query.toLowerCase(), 60), n = norm(q);
    if (q.length < 4 || seen.has(n) || !stem.some((s) => n.includes(s)) || brand.some((word) => n.includes(word))) continue;
    seen.add(n); out.push(q);
  }
  return out;
}

// ── Localisation de la fiche ──────────────────────────────────────────────────────────────────────────────────────
// Quand la fiche n'apparaît pas sur « métier ville », la grille était centrée sur les concurrents (centre-ville), loin de
// la zone réelle du client. Une recherche Google Maps sur le nom de l'entreprise + ville (une seule requête Live, ≈ 0,004 $)
// retrouve la fiche et ses coordonnées ; résultat gardé 30 jours (provider à part, jamais lu comme une grille).
export const LISTING_PROVIDER = "local-geogrid-listing";
export const LISTING_KEY = "listing";
export const LISTING_INTERVAL_DAYS = 30;
export type ListingLocation = { version: 1; query: string; checkedAt: string; found: { name: string; lat: number; lng: number } | null };
export const listingQuery = (target: { company: string; city: string }) => clean(`${target.company} ${target.city}`, 120);
export function readListingLocation(value: unknown): ListingLocation | null {
  const d = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  if (!d || d.version !== 1 || typeof d.query !== "string" || typeof d.checkedAt !== "string") return null;
  const f = d.found && typeof d.found === "object" ? d.found as Record<string, unknown> : null;
  const found = f && typeof f.name === "string" && finite(f.lat, 90) && finite(f.lng, 180) ? { name: clean(f.name, 80), lat: f.lat, lng: f.lng } : null;
  return { version: 1, query: clean(d.query, 120), checkedAt: d.checkedAt, found };
}

/**
 * Centre : coordonnées de la fiche (relevé DataForSEO « métier ville », sinon recherche sur le nom de l'entreprise),
 * sinon barycentre des concurrents relevés ; null sinon.
 */
export function geogridCenter(snapshot: unknown, located: ListingLocation | null = null): (GeoPoint & { origin: "listing" | "competitors" | "zone"; listingKm?: number }) | null {
  const data = snapshot && typeof snapshot === "object" ? snapshot as Record<string, unknown> : {};
  const client = data.client && typeof data.client === "object" ? data.client as Record<string, unknown> : {};
  const listing = finite(client.lat, 90) && finite(client.lng, 180) ? { lat: client.lat, lng: client.lng } : located?.found ? { lat: located.found.lat, lng: located.found.lng } : null;
  const points = (Array.isArray(data.competitors) ? data.competitors : []).flatMap((row) => {
    const r = row && typeof row === "object" ? row as Record<string, unknown> : {};
    return finite(r.lat, 90) && finite(r.lng, 180) ? [{ lat: r.lat, lng: r.lng }] : [];
  });
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  const zone = points.length >= 2 ? { lat: round(points.reduce((s, p) => s + p.lat, 0) / points.length), lng: round(points.reduce((s, p) => s + p.lng, 0) / points.length) } : null;
  if (listing) {
    // Fiche placée loin des concurrents de « métier ville » (adresse du siège, zone de service, adresse masquée) : la grille
    // autour de la fiche tomberait hors de la zone de clientèle (Google n'y montre aucune fiche). Centrée sur la zone.
    const km = zone ? Math.round(distanceKm(listing, zone) * 10) / 10 : 0;
    return zone && km > GEOGRID_FAR_LISTING_KM ? { ...zone, origin: "zone", listingKm: km } : { ...listing, origin: "listing" };
  }
  return zone ? { ...zone, origin: "competitors" } : null;
}
/** Au-delà, la fiche est jugée hors de la zone de clientèle (la grille couvre 9 × 9 km). */
export const GEOGRID_FAR_LISTING_KM = 20;
const distanceKm = (a: GeoPoint, b: GeoPoint) => Math.hypot((a.lat - b.lat) * 111.32, (a.lng - b.lng) * 111.32 * Math.cos((a.lat * Math.PI) / 180));
/** Phrase courte sur le centre de la grille, pour l'écran et le PDF. */
export function geogridCenterLabel(center: GeogridSnapshot["center"], who = "la fiche du client"): string {
  if (center.origin === "listing") return `centrée sur ${who}`;
  if (center.origin === "zone") return `centrée sur la zone des concurrents, là où cherchent les clients${center.listingKm === undefined ? "" : ` (${who} est placée à ${String(center.listingKm).replace(".", ",")} km de là sur Google Maps)`}`;
  return `centrée sur les concurrents (${who} n'a pas été retrouvée sur Google Maps)`;
}

/** 49 points, du nord-ouest au sud-est, espacés de spacingKm (correction de longitude selon la latitude). */
export function geogridPoints(center: GeoPoint, size = GEOGRID_SIZE, spacingKm = GEOGRID_SPACING_KM): GeoPoint[] {
  const half = (size - 1) / 2, dLat = spacingKm / 111.32, dLng = spacingKm / (111.32 * Math.cos((center.lat * Math.PI) / 180));
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  const out: GeoPoint[] = [];
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) out.push({ lat: round(center.lat + (half - row) * dLat), lng: round(center.lng + (col - half) * dLng) });
  return out;
}

export function geogridDue(input: { lastAt: string | null; lastFailureAt: string | null; lastFailureEmpty?: boolean }, now: Date) {
  const last = input.lastAt ? Date.parse(input.lastAt) : NaN, failure = input.lastFailureAt ? Date.parse(input.lastFailureAt) : NaN;
  // Recherche vide côté Google Maps : la relancer chaque jour paie 49 tâches pour la même réponse vide.
  const wait = input.lastFailureEmpty ? GEOGRID_EMPTY_RETRY_DAYS * 86_400_000 : GEOGRID_RETRY_HOURS * 3_600_000;
  if (Number.isFinite(failure) && now.getTime() - failure < wait && (!Number.isFinite(last) || failure > last)) return false;
  return !Number.isFinite(last) || now.getTime() - last >= GEOGRID_INTERVAL_DAYS * 86_400_000 - 3_600_000;
}

/** Synthèse : points où la fiche apparaît, points en top 3, position moyenne sur les points où elle apparaît. */
export function buildGeogrid(input: { keyword: string; center: GeoPoint & { origin: "listing" | "competitors" | "zone"; listingKm?: number }; ranks: (number | null | undefined)[]; now: Date;
  /** Résultats par point (même ordre que ranks) et prédicat « cette fiche est le client » : alimentent la carte des concurrents. */
  serps?: (PointSerp | null | undefined)[]; isClient?: (listing: PointSerp["listings"][number]) => boolean }): GeogridSnapshot {
  const cells: (number | null)[] = [], failed: number[] = [];
  input.ranks.forEach((rank, i) => {
    if (rank === undefined) { failed.push(i); cells.push(null); return; }
    cells.push(typeof rank === "number" && Number.isInteger(rank) && rank >= 1 && rank <= GEOGRID_DEPTH ? rank : null);
  });
  const ranked = cells.filter((cell): cell is number => cell !== null);
  return {
    version: 1, keyword: clean(input.keyword, 60), checkedAt: input.now.toISOString(), size: GEOGRID_SIZE, spacingKm: GEOGRID_SPACING_KM, depth: GEOGRID_DEPTH,
    center: input.center, cells, failed, found: ranked.length, top3: ranked.filter((rank) => rank <= 3).length,
    average: ranked.length ? Math.round((ranked.reduce((a, b) => a + b, 0) / ranked.length) * 10) / 10 : null,
    ...(input.serps ? competitorLayer(input.serps, input.isClient ?? (() => false), cells.length, new Set(failed)) : {}),
  };
}

const listingId = (row: { placeId: string | null; name: string }) => row.placeId ?? `n:${norm(row.name)}`;

/** Concurrents du top 3 sur l'ensemble des points (le plus souvent 1er, puis en top 3), et annonceurs Maps. */
function competitorLayer(serps: (PointSerp | null | undefined)[], isClient: (listing: PointSerp["listings"][number]) => boolean, size: number, failed: Set<number>) {
  // Top 3 d'un point hors client, une fiche une seule fois (sa meilleure place).
  const top = (serp: PointSerp) => [...serp.listings].filter((r) => r.rank <= 3 && !isClient(r)).sort((a, b) => a.rank - b.rank).filter((r, i, all) => all.findIndex((o) => listingId(o) === listingId(r)) === i);
  const stats = new Map<string, { row: PointSerp["listings"][number]; first: number; top3: number }>();
  const ads = new Map<string, { row: { name: string; domain: string | null }; seen: number }>();
  for (let i = 0; i < size; i++) {
    const serp = failed.has(i) ? null : serps[i];
    if (!serp) continue;
    for (const row of top(serp)) {
      const id = listingId(row), s = stats.get(id) ?? { row, first: 0, top3: 0 };
      s.top3++; if (row.rank === 1) s.first++; stats.set(id, s);
    }
    for (const ad of serp.paid) { const id = ad.domain ?? `n:${norm(ad.name)}`, a = ads.get(id) ?? { row: ad, seen: 0 }; a.seen++; ads.set(id, a); }
  }
  const order = [...stats.entries()].sort((a, b) => b[1].first - a[1].first || b[1].top3 - a[1].top3).slice(0, GEOGRID_MAX_RIVALS);
  const index = new Map(order.map(([id], i) => [id, i]));
  const adOrder = [...ads.entries()].sort((a, b) => b[1].seen - a[1].seen).slice(0, 8);
  const adIndex = new Map(adOrder.map(([id], i) => [id, i]));
  const podium: number[][] = [], adCells: number[][] = [];
  for (let i = 0; i < size; i++) {
    const serp = failed.has(i) ? null : serps[i];
    podium.push(serp ? top(serp).flatMap((r) => { const at = index.get(listingId(r)); return at === undefined ? [] : [at]; }) : []);
    adCells.push(serp ? serp.paid.flatMap((ad) => { const at = adIndex.get(ad.domain ?? `n:${norm(ad.name)}`); return at === undefined ? [] : [at]; }) : []);
  }
  const round = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null);
  return {
    rivals: order.map(([, s]) => ({ name: clean(s.row.name, 80), domain: s.row.domain, rating: s.row.rating, reviews: s.row.reviews, lat: round(s.row.lat), lng: round(s.row.lng) })),
    podium, advertisers: adOrder.map(([, a]) => ({ name: clean(a.row.name, 80), domain: a.row.domain })), adCells,
  };
}

/** Synthèse par concurrent : points où il est 1er, points où il est dans le top 3 (sur les points relevés). */
export function rivalStats(grid: GeogridSnapshot): { name: string; domain: string | null; rating: number | null; reviews: number | null; first: number; top3: number; distanceKm: number | null }[] {
  if (!grid.rivals || !grid.podium) return [];
  return grid.rivals.map((rival, i) => ({
    name: rival.name, domain: rival.domain, rating: rival.rating, reviews: rival.reviews, first: grid.podium!.filter((cell) => cell[0] === i).length, top3: grid.podium!.filter((cell) => cell.includes(i)).length,
    distanceKm: rival.lat === null || rival.lng === null ? null : Math.round(Math.hypot((rival.lat - grid.center.lat) * 111.32, (rival.lng - grid.center.lng) * 111.32 * Math.cos((grid.center.lat * Math.PI) / 180)) * 10) / 10,
  }));
}

/** Lecture en clair d'une carte : place depuis la fiche, rayon où le client reste dans le top 3 / visible, âge du relevé. */
/** Jour calendaire à Paris (AAAA-MM-JJ) : « hier » se compte en jours, pas en tranches de 24 h. */
const parisDay = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
export type GeogridSummary = { measured: number; unanswered: number; centerRank: number | null | undefined; top3: number; found: number; top3Km: number | null; foundKm: number | null; ageDays: number };
export function geogridSummary(grid: GeogridSnapshot, now: Date): GeogridSummary {
  const failed = new Set(grid.failed), mid = Math.floor(grid.size / 2);
  let top3Km: number | null = null, foundKm: number | null = null;
  grid.cells.forEach((rank, i) => {
    if (failed.has(i) || rank === null) return;
    const km = Math.round(Math.hypot(Math.floor(i / grid.size) - mid, (i % grid.size) - mid) * grid.spacingKm * 10) / 10;
    foundKm = Math.max(foundKm ?? 0, km);
    if (rank <= 3) top3Km = Math.max(top3Km ?? 0, km);
  });
  const centerIndex = mid * grid.size + mid;
  return {
    measured: grid.cells.length - grid.failed.length, unanswered: grid.failed.length, centerRank: grid.center.origin === "listing" && !failed.has(centerIndex) ? grid.cells[centerIndex] : undefined,
    top3: grid.top3, found: grid.found, top3Km, foundKm, ageDays: Math.max(0, Math.round((Date.parse(parisDay(now)) - Date.parse(parisDay(new Date(grid.checkedAt)))) / 86_400_000)),
  };
}

/** Annonceurs Maps et nombre de points où leur annonce est apparue. */
export function advertiserStats(grid: GeogridSnapshot): { name: string; domain: string | null; points: number }[] {
  if (!grid.advertisers || !grid.adCells) return [];
  return grid.advertisers.map((ad, i) => ({ ...ad, points: grid.adCells!.filter((cell) => cell.includes(i)).length }));
}

/** Relecture d'un instantané archivé ; null si la forme n'est pas la bonne. */
export function readGeogrid(value: unknown): GeogridSnapshot | null {
  const d = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  if (!d || d.version !== 1 || typeof d.keyword !== "string" || typeof d.checkedAt !== "string" || !Array.isArray(d.cells)) return null;
  const size = typeof d.size === "number" && Number.isInteger(d.size) && d.size >= 3 && d.size <= 9 ? d.size : null;
  if (!size || d.cells.length !== size * size) return null;
  const c = d.center && typeof d.center === "object" ? d.center as Record<string, unknown> : {};
  if (!finite(c.lat, 90) || !finite(c.lng, 180)) return null;
  const cells = d.cells.map((cell) => (typeof cell === "number" && Number.isInteger(cell) && cell >= 1 && cell <= 100 ? cell : null));
  const failed = Array.isArray(d.failed) ? d.failed.filter((i): i is number => typeof i === "number" && Number.isInteger(i) && i >= 0 && i < cells.length) : [];
  const ranked = cells.filter((cell): cell is number => cell !== null);
  return {
    version: 1, keyword: clean(d.keyword, 60), checkedAt: d.checkedAt, size, spacingKm: finite(d.spacingKm, 50) ? d.spacingKm : GEOGRID_SPACING_KM, depth: typeof d.depth === "number" ? d.depth : GEOGRID_DEPTH,
    center: { lat: c.lat, lng: c.lng, origin: c.origin === "listing" ? "listing" : c.origin === "zone" ? "zone" : "competitors", ...(c.origin === "zone" && finite(c.listingKm, 20000) ? { listingKm: c.listingKm } : {}) }, cells, failed,
    found: ranked.length, top3: ranked.filter((rank) => rank <= 3).length, average: ranked.length ? Math.round((ranked.reduce((a, b) => a + b, 0) / ranked.length) * 10) / 10 : null,
    ...readLayer(d, cells.length),
  };
}

function readLayer(d: Record<string, unknown>, size: number): Pick<GeogridSnapshot, "rivals" | "podium" | "advertisers" | "adCells"> {
  const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? clean(v, max) : null);
  const num = (v: unknown, max: number) => (finite(v, max) ? v : null);
  const rivals = (Array.isArray(d.rivals) ? d.rivals : []).slice(0, GEOGRID_MAX_RIVALS).flatMap((raw) => {
    const r = raw && typeof raw === "object" ? raw as Record<string, unknown> : {}, name = str(r.name, 80);
    return name ? [{ name, domain: str(r.domain, 120), rating: num(r.rating, 5), reviews: num(r.reviews, 10_000_000), lat: num(r.lat, 90), lng: num(r.lng, 180) }] : [];
  });
  const advertisers = (Array.isArray(d.advertisers) ? d.advertisers : []).slice(0, 8).flatMap((raw) => {
    const r = raw && typeof raw === "object" ? raw as Record<string, unknown> : {}, name = str(r.name, 80);
    return name ? [{ name, domain: str(r.domain, 120) }] : [];
  });
  const cellsOf = (v: unknown, max: number) => Array.isArray(v) && v.length === size ? v.map((cell) => (Array.isArray(cell) ? cell.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < max).slice(0, 3) : [])) : null;
  const podium = rivals.length ? cellsOf(d.podium, rivals.length) : null;
  const adCells = advertisers.length ? cellsOf(d.adCells, advertisers.length) : null;
  return { ...(podium ? { rivals, podium } : {}), ...(adCells ? { advertisers, adCells } : {}) };
}

/** Classe de couleur d'une case : top 3, 4 à 10, 11 à 20, absente, non relevée. */
export function geogridTone(rank: number | null, failed: boolean): "top" | "mid" | "low" | "none" | "unknown" {
  if (failed) return "unknown";
  if (rank === null) return "none";
  return rank <= 3 ? "top" : rank <= 10 ? "mid" : "low";
}

// ── File d'attente DataForSEO (mode Standard) ──────────────────────────────────────────────────────────────────────
// Un passage envoie les 49 recherches d'une grille en un seul envoi ; les passages suivants lisent la liste des tâches
// prêtes et assemblent la grille quand ses 49 points sont revenus. Le tag de chaque tâche porte client, recherche,
// point et lot : aucune table supplémentaire n'est nécessaire.
export const QUEUE_TAG_PREFIX = "geogrid";
/** Au-delà, la grille est assemblée avec les points revenus (les autres comptent comme « non relevés »). */
export const QUEUE_ASSEMBLE_AFTER_HOURS = 3;
/** Au-delà, un lot sans aucun point revenu est abandonné (échec, nouvel essai après 24 h). */
export const QUEUE_EXPIRE_HOURS = 24;

export type QueueTag = { clientId: string; key: string; index: number; batch: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const queueBatch = (now: Date) => now.getTime().toString(36);
export const queueTag = (tag: QueueTag) => `${QUEUE_TAG_PREFIX}|${tag.clientId}|${tag.key}|${tag.index}|${tag.batch}`;
export function readQueueTag(value: unknown): QueueTag | null {
  if (typeof value !== "string") return null;
  const [prefix, clientId, key, index, batch, ...rest] = value.split("|");
  if (prefix !== QUEUE_TAG_PREFIX || rest.length || !UUID.test(clientId ?? "") || !/^k:[a-z0-9-]{1,70}$/.test(key ?? "") || !/^\d{1,2}$/.test(index ?? "") || !/^[0-9a-z]{6,12}$/.test(batch ?? "")) return null;
  return { clientId, key, index: Number(index), batch };
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
/** Tâches prêtes (réponse tasks_ready) appartenant à la carte de positions. */
export function readReadyTasks(body: unknown): { id: string; tag: QueueTag }[] {
  const out: { id: string; tag: QueueTag }[] = [];
  for (const task of Array.isArray(rec(body).tasks) ? (rec(body).tasks as unknown[]) : []) {
    for (const row of Array.isArray(rec(task).result) ? (rec(task).result as unknown[]) : []) {
      const id = rec(row).id, tag = readQueueTag(rec(row).tag);
      if (typeof id === "string" && TASK_ID.test(id) && tag) out.push({ id, tag });
    }
  }
  return out;
}

/** Tâches acceptées à l'envoi (20100 « Task Created »). */
export function acceptedTasks(body: unknown): number {
  if (rec(body).status_code !== 20000) return 0;
  return (Array.isArray(rec(body).tasks) ? (rec(body).tasks as unknown[]) : []).filter((task) => rec(task).status_code === 20100).length;
}

/** Décision pour un lot envoyé : attendre, assembler la grille, ou abandonner. */
export function queueDecision(input: { ready: number; total: number; postedAt: string; now: Date }): "wait" | "assemble" | "expire" {
  const age = input.now.getTime() - Date.parse(input.postedAt);
  if (input.ready >= input.total) return "assemble";
  if (input.ready > 0 && age >= QUEUE_ASSEMBLE_AFTER_HOURS * 3_600_000) return "assemble";
  if (input.ready === 0 && age >= QUEUE_EXPIRE_HOURS * 3_600_000) return "expire";
  return "wait";
}
