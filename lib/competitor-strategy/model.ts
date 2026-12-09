// Agent Stratège concurrence (lot 1) : passe des cartes Google Maps à un plan d'attaque. Chaque point de la carte reçoit
// sa commune (API Géo de l'État), chaque commune est classée « gagnée » (client dans le top 3 sur la majorité de ses
// points), « à portée » (client visible, 4e à 20e), ou « perdue » (client absent). Les communes à conquérir deviennent
// des cibles que les autres agents exploitent (publications et blog). Règles PURES, sans import, sans IA.
// Jamais de position inventée : un point non relevé ne compte ni comme gagné ni comme perdu ; une commune inconnue
// (API indisponible) reste un « secteur » (direction et distance) qui n'est jamais cité dans un texte public.

export const STRATEGY_PROVIDER = "competitor-strategy";
export const STRATEGY_KEY = "weekly";
/** Cibles du plan : 5 au plus, une commune n'y figure qu'une fois (sa meilleure recherche). */
export const STRATEGY_MAX_TARGETS = 5;
/** Au-delà, le plan n'est plus lu par les agents (une carte est relevée chaque semaine). */
export const STRATEGY_FRESH_DAYS = 21;
/** Nouvel essai après un échec du calcul (API Géo indisponible, lecture impossible). */
export const STRATEGY_RETRY_HOURS = 6;

export type Commune = { code: string; name: string };
export type CommuneStatus = "won" | "reachable" | "lost" | "unknown";
export const statusLabels: Record<CommuneStatus, string> = { won: "gagnée", reachable: "à portée", lost: "à conquérir", unknown: "non relevée" };
export type CommuneZone = {
  /** Code INSEE ; null = secteur (commune inconnue). */
  code: string | null; name: string; place: boolean;
  points: number; measured: number; top3: number; found: number; bestRank: number | null;
  status: CommuneStatus;
  /** Fiche la plus souvent 1re sur les points de la commune (hors client) et nombre de points où elle l'est. */
  leader: { name: string; first: number } | null;
};
export type StrategyTarget = { commune: string; code: string | null; place: boolean; keyword: string; status: "reachable" | "lost"; bestRank: number | null; points: number; leader: string | null; reason: string };
export type StrategyGap = { code: "reviews_gap" | "rating_gap" | "far_listing"; detail: string };
export type StrategyKeyword = { keyword: string; checkedAt: string; communes: CommuneZone[] };
export type StrategyReport = { version: 1; checkedAt: string; keywords: StrategyKeyword[]; targets: StrategyTarget[]; gaps: StrategyGap[];
  /** Communes par point, mémorisées pour ne pas relancer l'API Géo tant que la carte ne bouge pas : « lat,lng » → commune. */
  communes: Record<string, Commune | null> };

/** Grille minimale lue par le Stratège (forme d'un instantané local-geogrid relu par readGeogrid). */
export type StrategyGrid = {
  keyword: string; checkedAt: string; size: number; spacingKm: number; center: { lat: number; lng: number; origin: string; listingKm?: number };
  cells: (number | null)[]; failed: number[]; rivals?: { name: string; reviews: number | null; rating: number | null }[]; podium?: number[][];
};

const clean = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const round = (v: number) => Math.round(v * 1e4) / 1e4;
/** Clé de mémoire d'un point (précision ≈ 10 m). */
export const pointKey = (p: { lat: number; lng: number }) => `${round(p.lat)},${round(p.lng)}`;

/** Points de la grille, même ordre que les cases (nord-ouest → sud-est). */
export function gridPoints(grid: Pick<StrategyGrid, "size" | "spacingKm" | "center">): { lat: number; lng: number }[] {
  const half = (grid.size - 1) / 2, dLat = grid.spacingKm / 111.32, dLng = grid.spacingKm / (111.32 * Math.cos((grid.center.lat * Math.PI) / 180));
  const out: { lat: number; lng: number }[] = [];
  for (let row = 0; row < grid.size; row++) for (let col = 0; col < grid.size; col++) out.push({ lat: grid.center.lat + (half - row) * dLat, lng: grid.center.lng + (col - half) * dLng });
  return out;
}

const DIRECTIONS = ["nord", "nord-est", "est", "sud-est", "sud", "sud-ouest", "ouest", "nord-ouest"];
/** Secteur d'un point quand sa commune est inconnue : « secteur nord-est (3 km) », « centre » au milieu. */
export function sectorLabel(index: number, size: number, spacingKm: number): string {
  const half = (size - 1) / 2, dx = (index % size) - half, dy = half - Math.floor(index / size);
  const km = Math.hypot(dx, dy) * spacingKm;
  if (km < spacingKm / 2) return "centre de la carte";
  const angle = (Math.atan2(dx, dy) * 180) / Math.PI;
  return `secteur ${DIRECTIONS[Math.round(((angle + 360) % 360) / 45) % 8]} (${Math.round(km)} km)`;
}

/** Lecture tolérante d'une réponse de l'API Géo (/communes?lat&lon) : première commune, ou null. */
export function readCommune(body: unknown): Commune | null {
  const first = Array.isArray(body) ? body[0] : null;
  const r = first && typeof first === "object" ? first as Record<string, unknown> : null;
  if (!r || typeof r.nom !== "string" || typeof r.code !== "string" || !/^[0-9AB]{5}$/.test(r.code)) return null;
  const name = clean(r.nom, 80);
  return name ? { code: r.code, name } : null;
}

/** Classement des communes d'une carte. communes[i] = commune du point i (null = inconnue). */
export function communeZones(grid: StrategyGrid, communes: readonly (Commune | null)[]): CommuneZone[] {
  const failed = new Set(grid.failed);
  const groups = new Map<string, { code: string | null; name: string; place: boolean; cells: number[] }>();
  grid.cells.forEach((_, i) => {
    const commune = communes[i] ?? null;
    const key = commune ? `c:${commune.code}` : `s:${sectorLabel(i, grid.size, grid.spacingKm)}`;
    const group = groups.get(key) ?? { code: commune?.code ?? null, name: commune?.name ?? sectorLabel(i, grid.size, grid.spacingKm), place: Boolean(commune), cells: [] };
    group.cells.push(i);
    groups.set(key, group);
  });
  const zones = [...groups.values()].map((g): CommuneZone => {
    const measured = g.cells.filter((i) => !failed.has(i));
    const ranks = measured.map((i) => grid.cells[i]).filter((r): r is number => r !== null);
    const top3 = ranks.filter((r) => r <= 3).length;
    const status: CommuneStatus = !measured.length ? "unknown" : top3 * 2 >= measured.length ? "won" : ranks.length ? "reachable" : "lost";
    const firsts = new Map<number, number>();
    if (grid.rivals && grid.podium) for (const i of measured) { const lead = grid.podium[i]?.[0]; if (lead !== undefined && grid.cells[i] !== 1) firsts.set(lead, (firsts.get(lead) ?? 0) + 1); }
    const best = [...firsts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    return { code: g.code, name: g.name, place: g.place, points: g.cells.length, measured: measured.length, top3, found: ranks.length, bestRank: ranks.length ? Math.min(...ranks) : null, status,
      leader: best && grid.rivals?.[best[0]] ? { name: grid.rivals[best[0]].name, first: best[1] } : null };
  });
  const order: Record<CommuneStatus, number> = { lost: 0, reachable: 1, won: 2, unknown: 3 };
  return zones.sort((a, b) => order[a.status] - order[b.status] || b.points - a.points || a.name.localeCompare(b.name, "fr"));
}

/**
 * Priorité d'une commune à conquérir : « à portée » d'abord (une place gagnée y suffit souvent), la plus proche du top 3
 * et la plus grande ; « à conquérir » ensuite, les plus grandes d'abord. Une commune déjà gagnée n'est jamais une cible.
 */
function targetScore(zone: CommuneZone): number {
  if (zone.status === "reachable") return 1000 - (zone.bestRank ?? 20) * 20 + zone.points * 5 + (zone.place ? 50 : 0);
  if (zone.status === "lost") return 300 + zone.points * 5 + (zone.place ? 50 : 0);
  return -1;
}
function targetReason(zone: CommuneZone, keyword: string, who: string): string {
  const where = zone.place ? `À ${zone.name}` : `Dans le ${zone.name}`;
  const lead = zone.leader ? ` ${zone.leader.name} y est 1er sur ${zone.leader.first} point${zone.leader.first > 1 ? "s" : ""}.` : "";
  if (zone.status === "reachable") return `${where}, ${who} est au mieux ${zone.bestRank}ᵉ sur « ${keyword} » et dans le top 3 sur ${zone.top3} point${zone.top3 > 1 ? "s" : ""} sur ${zone.measured}.${lead}`;
  return `${where}, ${who} n'apparaît pas dans les 20 premiers sur « ${keyword} » (${zone.measured} point${zone.measured > 1 ? "s" : ""} relevé${zone.measured > 1 ? "s" : ""}).${lead}`;
}

export function buildStrategy(input: {
  grids: readonly { grid: StrategyGrid; communes: readonly (Commune | null)[] }[];
  clientName: string; now: Date;
  /** Fiche du client (dernier relevé « métier ville ») : avis et note, pour comparer aux fiches qui occupent le top 3. */
  client?: { reviews: number | null; rating: number | null } | null;
  memory?: Record<string, Commune | null>;
}): StrategyReport {
  const who = clean(input.clientName, 80) || "le client";
  const keywords = input.grids.map(({ grid, communes }) => ({ keyword: clean(grid.keyword, 60), checkedAt: grid.checkedAt, communes: communeZones(grid, communes) }));
  const best = new Map<string, StrategyTarget & { score: number }>();
  for (const k of keywords) for (const zone of k.communes) {
    const score = targetScore(zone);
    if (score < 0 || (zone.status !== "reachable" && zone.status !== "lost")) continue;
    const key = zone.code ?? `s:${zone.name}`, prev = best.get(key);
    if (prev && prev.score >= score) continue;
    best.set(key, { commune: zone.name, code: zone.code, place: zone.place, keyword: k.keyword, status: zone.status, bestRank: zone.bestRank, points: zone.points, leader: zone.leader?.name ?? null, reason: targetReason(zone, k.keyword, who), score });
  }
  const targets = [...best.values()].sort((a, b) => b.score - a.score || a.commune.localeCompare(b.commune, "fr")).slice(0, STRATEGY_MAX_TARGETS).map(({ score: _score, ...t }) => t);
  const gaps: StrategyGap[] = [];
  // Fiches du top 3 (toutes recherches) : médiane des avis et des notes, comparée à la fiche du client.
  const leaders = new Map<string, { reviews: number | null; rating: number | null }>();
  for (const { grid } of input.grids) if (grid.rivals && grid.podium) for (const cell of grid.podium) for (const i of cell) { const r = grid.rivals[i]; if (r) leaders.set(r.name, { reviews: r.reviews, rating: r.rating }); }
  const median = (values: number[]) => { if (!values.length) return null; const s = [...values].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const medReviews = median([...leaders.values()].flatMap((l) => l.reviews === null ? [] : [l.reviews]));
  const medRating = median([...leaders.values()].flatMap((l) => l.rating === null ? [] : [l.rating]));
  const c = input.client ?? null;
  if (c?.reviews !== null && c?.reviews !== undefined && medReviews !== null && c.reviews < medReviews)
    gaps.push({ code: "reviews_gap", detail: `${who} a ${c.reviews} avis Google, les fiches du top 3 en ont ${Math.round(medReviews)} (médiane). Plus d'avis, et des avis qui citent la commune, aident à remonter.` });
  if (c?.rating !== null && c?.rating !== undefined && medRating !== null && c.rating + 0.2 < medRating)
    gaps.push({ code: "rating_gap", detail: `Note Google de ${who} : ${c.rating.toFixed(1).replace(".", ",")}, médiane du top 3 : ${medRating.toFixed(1).replace(".", ",")}.` });
  const far = input.grids.find(({ grid }) => grid.center.origin === "zone" && typeof grid.center.listingKm === "number");
  if (far) gaps.push({ code: "far_listing", detail: `La fiche Google de ${who} est placée à ${String(far.grid.center.listingKm).replace(".", ",")} km de la zone où cherchent les clients : c'est le premier frein. Une adresse réelle dans la zone est le gain le plus rapide.` });
  const communes: Record<string, Commune | null> = {};
  for (const { grid, communes: list } of input.grids) gridPoints(grid).forEach((p, i) => { communes[pointKey(p)] = list[i] ?? null; });
  return { version: 1, checkedAt: input.now.toISOString(), keywords, targets, gaps, communes };
}

/** Relecture d'un plan archivé ; null si la forme n'est pas la bonne. */
export function readStrategy(value: unknown): StrategyReport | null {
  const d = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  if (!d || d.version !== 1 || typeof d.checkedAt !== "string" || !Array.isArray(d.keywords) || !Array.isArray(d.targets)) return null;
  const str = (v: unknown, max: number) => (typeof v === "string" ? clean(v, max) : "");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const status = (v: unknown): CommuneStatus => (v === "won" || v === "reachable" || v === "lost" ? v : "unknown");
  const keywords = d.keywords.slice(0, 5).flatMap((raw): StrategyKeyword[] => {
    const k = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    if (typeof k.keyword !== "string" || !Array.isArray(k.communes)) return [];
    return [{ keyword: str(k.keyword, 60), checkedAt: str(k.checkedAt, 40), communes: k.communes.slice(0, 49).flatMap((z): CommuneZone[] => {
      const r = z && typeof z === "object" ? z as Record<string, unknown> : {};
      const name = str(r.name, 80);
      if (!name) return [];
      const leader = r.leader && typeof r.leader === "object" ? r.leader as Record<string, unknown> : null;
      return [{ code: typeof r.code === "string" ? str(r.code, 5) : null, name, place: r.place === true, points: num(r.points) ?? 0, measured: num(r.measured) ?? 0, top3: num(r.top3) ?? 0, found: num(r.found) ?? 0,
        bestRank: num(r.bestRank), status: status(r.status), leader: leader && typeof leader.name === "string" ? { name: str(leader.name, 80), first: num(leader.first) ?? 0 } : null }];
    }) }];
  });
  const targets = d.targets.slice(0, STRATEGY_MAX_TARGETS).flatMap((raw): StrategyTarget[] => {
    const t = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const commune = str(t.commune, 80), keyword = str(t.keyword, 60);
    if (!commune || !keyword || (t.status !== "reachable" && t.status !== "lost")) return [];
    return [{ commune, code: typeof t.code === "string" ? str(t.code, 5) : null, place: t.place === true, keyword, status: t.status, bestRank: num(t.bestRank), points: num(t.points) ?? 0,
      leader: typeof t.leader === "string" ? str(t.leader, 80) : null, reason: str(t.reason, 400) }];
  });
  const gaps = (Array.isArray(d.gaps) ? d.gaps : []).slice(0, 5).flatMap((raw): StrategyGap[] => {
    const g = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    return (g.code === "reviews_gap" || g.code === "rating_gap" || g.code === "far_listing") && typeof g.detail === "string" ? [{ code: g.code, detail: str(g.detail, 400) }] : [];
  });
  const communes: Record<string, Commune | null> = {};
  const memory = d.communes && typeof d.communes === "object" && !Array.isArray(d.communes) ? d.communes as Record<string, unknown> : {};
  for (const [key, value] of Object.entries(memory).slice(0, 300)) {
    if (!/^-?\d{1,2}(\.\d+)?,-?\d{1,3}(\.\d+)?$/.test(key)) continue;
    const v = value && typeof value === "object" ? value as Record<string, unknown> : null;
    communes[key] = v && typeof v.code === "string" && typeof v.name === "string" ? { code: str(v.code, 5), name: str(v.name, 80) } : null;
  }
  return { version: 1, checkedAt: d.checkedAt, keywords, targets, gaps, communes };
}

/** Le plan est-il à refaire ? Oui quand une carte plus récente que lui existe (et pas d'échec dans les 6 dernières heures). */
export function strategyDue(input: { lastPlanAt: string | null; lastGridAt: string | null; lastFailureAt: string | null }, now: Date): boolean {
  const grid = input.lastGridAt ? Date.parse(input.lastGridAt) : NaN;
  if (!Number.isFinite(grid)) return false;
  const failure = input.lastFailureAt ? Date.parse(input.lastFailureAt) : NaN;
  if (Number.isFinite(failure) && now.getTime() - failure < STRATEGY_RETRY_HOURS * 3_600_000) return false;
  const plan = input.lastPlanAt ? Date.parse(input.lastPlanAt) : NaN;
  return !Number.isFinite(plan) || grid > plan;
}

/**
 * Communes à citer par les agents de contenu (publications, blog) : vraies communes uniquement (jamais un secteur),
 * plan récent, 3 au plus, dans l'ordre du plan.
 */
export function contentTargets(report: StrategyReport | null, now: Date): StrategyTarget[] {
  if (!report || now.getTime() - Date.parse(report.checkedAt) > STRATEGY_FRESH_DAYS * 86_400_000) return [];
  return report.targets.filter((t) => t.place).slice(0, 3);
}
