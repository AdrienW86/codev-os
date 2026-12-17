// Agent Veille concurrence — suivi hebdomadaire des positions Google : jusqu'à 20 recherches par client, relevées une
// fois par semaine sur DataForSEO (file standard, la moins chère), avec les annonces Google Ads affichées sur ces mêmes
// recherches, et pour les clients Google Ads les « Auction Insights » du compte (source officielle et gratuite).
// Règles PURES (aucun appel réseau, aucune base). Jamais de donnée inventée : une recherche non relevée reste
// « non relevée », un domaine absent des 20 premiers est « au-delà de la 20e », jamais une position estimée.
import { hostOf, normalizeName } from "@/lib/local-competition/model";

export const RANKS_PROVIDER = "competitor-ranks";
export const RANKS_WEEKLY = "weekly";
export const RANKS_PENDING = "pending";
/** Plafond par client : 20 recherches par relevé, un relevé par semaine, 6 relevés au plus sur 30 jours (lancements manuels compris). */
export const MAX_RANK_KEYWORDS = 20;
export const RANKS_INTERVAL_DAYS = 7;
export const RANKS_RETRY_HOURS = 24;
export const RANKS_MAX_BATCHES_30D = 6;
/** Une tâche toujours en file 48 h après son dépôt est abandonnée (« non relevée »). */
export const RANKS_PENDING_MAX_HOURS = 48;
export const RANKS_DEPTH = 20;
/** Coût indicatif DataForSEO, file standard, 2 pages de 10 résultats par recherche (à vérifier sur leur grille). */
export const RANKS_COST_PER_SEARCH_USD = 0.0012;

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const clean = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? clean(value, max) : null);
const dayOf = (iso: string) => iso.slice(0, 10);
export const domainMatch = (a: string | null, b: string | null) => Boolean(a && b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)));

// ——— Recherches suivies ———

/**
 * Recherches du client, 20 au plus : « métier ville » d'abord, puis les recherches suivies ailleurs (cartes Maps,
 * mots-clés Google Ads), puis les requêtes Search Console hors marque aux plus fortes impressions.
 */
export function rankKeywords(input: { main: string; extra?: readonly string[]; queries?: unknown; company: string; max?: number }): string[] {
  const max = Math.min(Math.max(1, input.max ?? MAX_RANK_KEYWORDS), MAX_RANK_KEYWORDS);
  const brand = normalizeName(input.company).split(" ").filter((word) => word.length > 3);
  const out: string[] = [];
  const push = (raw: string) => {
    const keyword = clean(raw, 120).toLowerCase();
    if (out.length >= max || keyword.length < 4 || keyword.length > 120) return;
    const words = normalizeName(keyword).split(" ").filter(Boolean);
    if (words.length < 2 || brand.some((word) => words.includes(word))) return;
    if (out.some((kw) => normalizeName(kw) === normalizeName(keyword))) return;
    out.push(keyword);
  };
  push(input.main);
  for (const keyword of input.extra ?? []) if (typeof keyword === "string") push(keyword);
  const rows = Array.isArray(input.queries) ? (input.queries as unknown[]).map(rec).flatMap((row) => (typeof row.key === "string" && typeof row.impressions === "number" ? [{ key: row.key, impressions: row.impressions }] : [])) : [];
  for (const row of [...rows].sort((a, b) => b.impressions - a.impressions)) if (row.impressions >= 10) push(row.key);
  return out;
}

// ——— Cadence ———

/**
 * relocate : le dernier relevé a été fait depuis « France » alors que la zone du client est désormais connue (carte Google
 * Maps) : il est refait sans attendre la semaine, pour voir les annonces ciblées sur sa zone (plafond de 30 jours respecté).
 */
export function ranksDue(input: { lastAt: string | null; lastFailureAt: string | null; batches30d: number; relocate?: boolean }, now: Date): boolean {
  if (input.batches30d >= RANKS_MAX_BATCHES_30D) return false;
  const last = input.lastAt ? Date.parse(input.lastAt) : NaN, failure = input.lastFailureAt ? Date.parse(input.lastFailureAt) : NaN;
  if (Number.isFinite(failure) && now.getTime() - failure < RANKS_RETRY_HOURS * 3_600_000 && (!Number.isFinite(last) || failure > last)) return false;
  return !Number.isFinite(last) || Boolean(input.relocate) || now.getTime() - last >= RANKS_INTERVAL_DAYS * 86_400_000 - 3_600_000;
}

// ——— Réponses DataForSEO ———

/** Codes DataForSEO de solde insuffisant (et HTTP 402). */
const NO_CREDIT = new Set([40200, 40210]);
const AUTH = new Set([40100, 40101, 40104]);
export type ProviderProblem = "no_credit" | "auth" | "failed";

export type PendingTask = { id: string; keyword: string };
/** localized : recherches faites depuis la zone du client (sinon « France »). */
export type PendingBatch = { version: 1; postedAt: string; tasks: PendingTask[]; rejected: string[]; localized?: boolean };

/** Réponse au dépôt des tâches : une tâche par recherche, dans l'ordre envoyé. */
export function readPostResponse(status: number, body: unknown, keywords: readonly string[]): { ok: true; tasks: PendingTask[]; rejected: string[] } | { ok: false; problem: ProviderProblem } {
  const root = rec(body);
  const rootCode = typeof root.status_code === "number" ? root.status_code : null;
  if (status === 402 || (rootCode !== null && NO_CREDIT.has(rootCode))) return { ok: false, problem: "no_credit" };
  if (status === 401 || (rootCode !== null && AUTH.has(rootCode))) return { ok: false, problem: "auth" };
  if (status !== 200 || rootCode !== 20000 || !Array.isArray(root.tasks)) return { ok: false, problem: "failed" };
  const tasks: PendingTask[] = [], rejected: string[] = [];
  let noCredit = 0;
  (root.tasks as unknown[]).map(rec).forEach((task, i) => {
    const keyword = keywords[i];
    if (!keyword) return;
    if (task.status_code === 20100 && typeof task.id === "string" && /^[0-9a-f-]{20,64}$/i.test(task.id)) tasks.push({ id: task.id, keyword });
    else { rejected.push(keyword); if (typeof task.status_code === "number" && NO_CREDIT.has(task.status_code)) noCredit++; }
  });
  if (!tasks.length) return { ok: false, problem: noCredit ? "no_credit" : "failed" };
  return { ok: true, tasks, rejected };
}

export function readPendingBatch(value: unknown): PendingBatch | null {
  const data = rec(value);
  if (data.version !== 1 || typeof data.postedAt !== "string" || !Array.isArray(data.tasks)) return null;
  const tasks = (data.tasks as unknown[]).map(rec).flatMap((row) => (typeof row.id === "string" && typeof row.keyword === "string" ? [{ id: row.id, keyword: row.keyword }] : []));
  return { version: 1, postedAt: data.postedAt, tasks, rejected: Array.isArray(data.rejected) ? (data.rejected as unknown[]).filter((k): k is string => typeof k === "string") : [], ...(typeof data.localized === "boolean" ? { localized: data.localized } : {}) };
}

export type OrganicHit = { rank: number; domain: string; url: string | null; title: string | null };
export type PaidAd = { domain: string; title: string | null; description: string | null; url: string | null; position: string | null };
/** Entreprise affichée dans le bloc des annonces Local Services (« Garanti / Vérifié par Google ») de la page. */
export type LsaHit = { name: string; domain: string | null; rating: number | null; reviews: number | null };
/**
 * aiOverview : domaines cités par le bloc AI Overview de la page ; null = aucun bloc affiché dans ce relevé.
 * lsa : entreprises du bloc Local Services de la page ; null = aucun bloc affiché ; absent = relevé antérieur.
 */
export type RankSerp = { organic: OrganicHit[]; paid: PaidAd[]; aiOverview?: { domains: string[] } | null; lsa?: LsaHit[] | null };

/** Domaines cités dans un bloc (AI Overview, AI Mode) : toute clé « domain » ou « url », à toute profondeur. */
export function citedDomains(value: unknown, depth = 0, out = new Set<string>()): Set<string> {
  if (depth > 8 || out.size >= 50) return out;
  if (Array.isArray(value)) { for (const item of value.slice(0, 200)) citedDomains(item, depth + 1, out); return out; }
  for (const [key, item] of Object.entries(rec(value))) {
    if ((key === "domain" || key === "url") && typeof item === "string") { const host = hostOf(key === "domain" ? `https://${item}` : item); if (host) out.add(host); }
    else if (item && typeof item === "object") citedDomains(item, depth + 1, out);
  }
  return out;
}

/** Résultat d'une tâche (task_get/advanced) : prête, encore en file, ou en échec. */
export function readTaskResult(status: number, body: unknown): { state: "ready"; serp: RankSerp } | { state: "pending" } | { state: "failed"; problem: ProviderProblem } {
  const root = rec(body);
  if (status === 402) return { state: "failed", problem: "no_credit" };
  if (status === 401) return { state: "failed", problem: "auth" };
  const task = rec(Array.isArray(root.tasks) ? (root.tasks as unknown[])[0] : null);
  const code = typeof task.status_code === "number" ? task.status_code : null;
  // 40601 : tâche prise en charge, 40602 : tâche en file d'attente.
  if (code === 40601 || code === 40602) return { state: "pending" };
  // 40102 : aucun résultat pour cette recherche (relevé valide, page vide).
  if (status === 200 && root.status_code === 20000 && code === 40102) return { state: "ready", serp: { organic: [], paid: [], aiOverview: null, lsa: null } };
  if (status !== 200 || root.status_code !== 20000 || code !== 20000) return { state: "failed", problem: code !== null && NO_CREDIT.has(code) ? "no_credit" : "failed" };
  const result = rec(Array.isArray(task.result) ? (task.result as unknown[])[0] : null);
  const items = Array.isArray(result.items) ? (result.items as unknown[]).map(rec) : [];
  const organic: OrganicHit[] = [], paid: PaidAd[] = [];
  const overview = items.find((item) => item.type === "ai_overview");
  const lsaBlocks = items.filter((item) => typeof item.type === "string" && item.type.startsWith("local_services"));
  for (const item of items) {
    const domain = hostOf(item.domain ?? item.url);
    if (!domain) continue;
    const url = typeof item.url === "string" && /^https?:\/\//i.test(item.url) ? item.url.slice(0, 300) : null;
    if (item.type === "organic" && typeof item.rank_group === "number" && Number.isInteger(item.rank_group) && item.rank_group > 0 && item.rank_group <= 100) {
      if (!organic.some((row) => row.domain === domain)) organic.push({ rank: item.rank_group, domain, url, title: text(item.title, 160) });
    } else if (item.type === "paid" && !paid.some((row) => row.domain === domain)) {
      const position = typeof item.position === "string" && /^(left|right|top|bottom)$/i.test(item.position) ? item.position.toLowerCase() : null;
      paid.push({ domain, title: text(item.title, 160), description: text(item.description, 300), url, position });
    }
  }
  return { state: "ready", serp: { organic: organic.slice(0, RANKS_DEPTH), paid: paid.slice(0, 10), aiOverview: overview ? { domains: [...citedDomains(overview)].slice(0, 20) } : null, lsa: lsaBlocks.length ? readLsa(lsaBlocks) : null } };
}

/**
 * Bloc Local Services d'une page Google (type « local_services ») : entreprises listées, dans l'ordre. Lecture prudente
 * (forme non vérifiée sur un relevé réel) : seules les entrées portant un nom sont gardées, 10 au plus.
 */
export function readLsa(blocks: readonly Record<string, unknown>[]): LsaHit[] {
  const out: LsaHit[] = [];
  const ratingOf = (value: unknown) => { const r = rec(value); const v = typeof r.value === "number" ? r.value : typeof value === "number" ? value : null; return v !== null && Number.isFinite(v) && v >= 0 && v <= 5 ? v : null; };
  const countOf = (...values: unknown[]) => { for (const v of values) if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 10_000_000) return v; return null; };
  for (const block of blocks) {
    const entries = Array.isArray(block.items) ? (block.items as unknown[]).map(rec) : [block];
    for (const entry of entries) {
      const name = text(entry.title, 80) ?? text(entry.name, 80);
      if (!name || out.some((row) => normalizeName(row.name) === normalizeName(name))) continue;
      const rating = rec(entry.rating);
      out.push({ name, domain: hostOf(entry.domain ?? entry.url), rating: ratingOf(entry.rating), reviews: countOf(rating.votes_count, entry.reviews_count, entry.votes_count) });
      if (out.length >= 10) return out;
    }
  }
  return out;
}

/** Solde du compte DataForSEO (user_data) en dollars ; null si illisible. */
export function readBalance(status: number, body: unknown): number | null {
  if (status !== 200) return null;
  const root = rec(body);
  const task = rec(Array.isArray(root.tasks) ? (root.tasks as unknown[])[0] : null);
  const result = rec(Array.isArray(task.result) ? (task.result as unknown[])[0] : null);
  const balance = rec(result.money).balance;
  return typeof balance === "number" && Number.isFinite(balance) ? Math.round(balance * 100) / 100 : null;
}

// ——— Auction Insights (Google Ads) ———

export type AuctionRow = {
  domain: string; impressionShare: number | null; overlapRate: number | null; positionAboveRate: number | null;
  outrankingShare: number | null; topRate: number | null; absoluteTopRate: number | null;
};
export type AuctionStatus = "ok" | "denied" | "not_linked" | "not_configured" | "failed";
export type AuctionInsights = { status: AuctionStatus; periodStart: string | null; periodEnd: string | null; rows: AuctionRow[] };

const share = (value: unknown) => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 1 ? Math.round(n * 1000) / 1000 : null;
};
/** Lignes de l'API (une par campagne et par domaine) → une ligne par domaine (moyenne simple des campagnes mesurées). */
export function readAuctionRows(rows: readonly unknown[]): AuctionRow[] {
  const byDomain = new Map<string, Record<keyof Omit<AuctionRow, "domain">, number[]>>();
  for (const raw of rows) {
    const row = rec(raw), segments = rec(row.segments), metrics = rec(row.metrics);
    const rawDomain = typeof segments.auctionInsightDomain === "string" ? segments.auctionInsightDomain.trim() : "";
    const domain = rawDomain === "You" || rawDomain === "Vous" ? "vous" : hostOf(rawDomain);
    if (!domain) continue;
    const acc = byDomain.get(domain) ?? { impressionShare: [], overlapRate: [], positionAboveRate: [], outrankingShare: [], topRate: [], absoluteTopRate: [] };
    const add = (key: keyof typeof acc, value: unknown) => { const v = share(value); if (v !== null) acc[key].push(v); };
    add("impressionShare", metrics.auctionInsightSearchImpressionShare); add("overlapRate", metrics.auctionInsightSearchOverlapRate);
    add("positionAboveRate", metrics.auctionInsightSearchPositionAboveRate); add("outrankingShare", metrics.auctionInsightSearchOutrankingShare);
    add("topRate", metrics.auctionInsightSearchTopImpressionPercentage); add("absoluteTopRate", metrics.auctionInsightSearchAbsoluteTopImpressionPercentage);
    byDomain.set(domain, acc);
  }
  const mean = (values: number[]) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 1000) / 1000 : null);
  return [...byDomain.entries()].map(([domain, acc]) => ({
    domain, impressionShare: mean(acc.impressionShare), overlapRate: mean(acc.overlapRate), positionAboveRate: mean(acc.positionAboveRate),
    outrankingShare: mean(acc.outrankingShare), topRate: mean(acc.topRate), absoluteTopRate: mean(acc.absoluteTopRate),
  })).sort((a, b) => (b.impressionShare ?? -1) - (a.impressionShare ?? -1)).slice(0, 15);
}

// ——— Relevé hebdomadaire ———

export type RankCompetitor = { name: string; domain: string | null; origin: "manual" | "maps" };
export type RankKeywordRow = {
  keyword: string; measured: boolean;
  client: { rank: number | null; before: number | null } | null;
  competitors: { domain: string; rank: number | null; before: number | null }[];
  top3: { rank: number; domain: string }[];
  /** 10 premiers résultats naturels (mêmes réponses, aucun coût en plus) ; absent = relevé antérieur (top 3 seulement). */
  top10?: { rank: number; domain: string; title: string | null }[];
  ads: PaidAd[];
  /** Bloc Local Services de la page : null = non affiché ; absent = relevé antérieur (non lu). */
  lsa?: LsaHit[] | null;
  /** Bloc AI Overview : affiché ou non, site du client cité ou non. Absent = relevé antérieur (non lu). */
  aiOverview?: { present: boolean; cited: boolean } | null;
};
export type RanksReport = {
  version: 1; checkedAt: string; postedAt: string; clientDomain: string | null;
  competitors: RankCompetitor[]; keywords: RankKeywordRow[];
  auction: AuctionInsights; gaps: string[];
  /** Recherches facturées par ce relevé (indicatif). */
  searches: number;
  /** true = recherches faites depuis la zone du client ; false = depuis « France » (annonces locales invisibles) ; absent = non précisé (relevé antérieur). */
  localized?: boolean;
};

export type RanksInput = {
  now: Date; postedAt: string; clientDomain: string | null; competitors: RankCompetitor[];
  results: { keyword: string; serp: RankSerp | null }[];
  previous: RanksReport | null; auction: AuctionInsights; localized?: boolean;
};

const rankOf = (serp: RankSerp | null, domain: string | null) => (serp && domain ? serp.organic.find((row) => domainMatch(row.domain, domain))?.rank ?? null : null);
const previousRank = (previous: RanksReport | null, keyword: string, domain: string | null, own: boolean) => {
  const row = previous?.keywords.find((item) => item.keyword === keyword && item.measured);
  if (!row || !domain) return null;
  return own ? row.client?.rank ?? null : row.competitors.find((item) => item.domain === domain)?.rank ?? null;
};

export function buildRanksReport(input: RanksInput): RanksReport {
  const domains = [...new Set(input.competitors.map((row) => row.domain).filter((d): d is string => Boolean(d) && !domainMatch(d, input.clientDomain)))];
  const keywords: RankKeywordRow[] = input.results.map(({ keyword, serp }) => ({
    keyword, measured: Boolean(serp),
    client: serp && input.clientDomain ? { rank: rankOf(serp, input.clientDomain), before: previousRank(input.previous, keyword, input.clientDomain, true) } : null,
    competitors: serp ? domains.map((domain) => ({ domain, rank: rankOf(serp, domain), before: previousRank(input.previous, keyword, domain, false) })) : [],
    top3: serp ? serp.organic.filter((row) => row.rank <= 3).map(({ rank, domain }) => ({ rank, domain })) : [],
    top10: serp ? serp.organic.filter((row) => row.rank <= 10).map(({ rank, domain, title }) => ({ rank, domain, title })) : [],
    ads: serp ? serp.paid : [],
    lsa: serp ? serp.lsa ?? null : null,
    aiOverview: serp ? { present: Boolean(serp.aiOverview), cited: Boolean(serp.aiOverview && input.clientDomain && serp.aiOverview.domains.some((domain) => domainMatch(domain, input.clientDomain))) } : null,
  }));
  const failed = keywords.filter((row) => !row.measured).length;
  const gaps: string[] = [];
  if (failed) gaps.push(`${failed} recherche(s) sur ${keywords.length} non relevée(s) cette semaine.`);
  if (!input.clientDomain) gaps.push("Site du client absent de sa fiche : sa position Google ne peut pas être mesurée.");
  if (input.competitors.some((row) => !row.domain)) gaps.push("Concurrents sans site connu : leur position Google n'est pas mesurable.");
  const auctionGap: Partial<Record<AuctionStatus, string>> = {
    denied: "Auction Insights : Google refuse l'accès à ces données pour ce compte Google Ads.",
    failed: "Auction Insights : lecture Google Ads en échec cette semaine.",
    not_configured: "Auction Insights : connexion Google Ads de l'agence non configurée.",
  };
  if (auctionGap[input.auction.status]) gaps.push(auctionGap[input.auction.status]!);
  return { version: 1, checkedAt: input.now.toISOString(), postedAt: input.postedAt, clientDomain: input.clientDomain, competitors: input.competitors, keywords, auction: input.auction, gaps, searches: keywords.length, ...(typeof input.localized === "boolean" ? { localized: input.localized } : {}) };
}

export function readRanksReport(value: unknown): RanksReport | null {
  const data = rec(value);
  if (data.version !== 1 || typeof data.checkedAt !== "string" || !Array.isArray(data.keywords) || !Array.isArray(data.competitors)) return null;
  const auction = rec(data.auction);
  return { ...(data as unknown as RanksReport), auction: { status: (typeof auction.status === "string" ? auction.status : "not_linked") as AuctionStatus, periodStart: typeof auction.periodStart === "string" ? auction.periodStart : null, periodEnd: typeof auction.periodEnd === "string" ? auction.periodEnd : null, rows: Array.isArray(auction.rows) ? auction.rows as AuctionRow[] : [] }, gaps: Array.isArray(data.gaps) ? data.gaps as string[] : [] };
}

// ——— Lectures dérivées ———

/** Recherches relevées, au format du rapport mensuel de veille (positions naturelles et annonces). */
export function ranksAsSerp(report: RanksReport | null, serps: Map<string, RankSerp> | null = null): { keyword: string; result: { organic: { rank: number; domain: string }[]; paid: { domain: string }[] } | null }[] {
  if (!report) return [];
  return report.keywords.map((row) => {
    if (!row.measured) return { keyword: row.keyword, result: null };
    const full = serps?.get(row.keyword);
    if (full) return { keyword: row.keyword, result: { organic: full.organic.map(({ rank, domain }) => ({ rank, domain })), paid: full.paid.map(({ domain }) => ({ domain })) } };
    const organic = [...(row.client?.rank && report.clientDomain ? [{ rank: row.client.rank, domain: report.clientDomain }] : []), ...row.competitors.flatMap((item) => (item.rank ? [{ rank: item.rank, domain: item.domain }] : [])), ...row.top3]
      .filter((item, i, all) => all.findIndex((other) => other.domain === item.domain) === i).sort((a, b) => a.rank - b.rank);
    return { keyword: row.keyword, result: { organic, paid: row.ads.map(({ domain }) => ({ domain })) } };
  });
}

/** Recul signalé par une alerte : sortie du top 10, ou 5 places perdues ou plus. */
export const DROP_PLACES = 5;
/** Reculs nets du client par rapport au relevé précédent (jamais sur une recherche non relevée). */
export function ranksDrops(report: RanksReport): { keyword: string; from: number; to: number | null }[] {
  return report.keywords.flatMap((row) => {
    const c = row.client;
    if (!row.measured || !c || c.before === null) return [];
    const lost = (c.rank ?? RANKS_DEPTH + 1) - c.before;
    const leftTop10 = c.before <= 10 && (c.rank === null || c.rank > 10);
    return leftTop10 || lost >= DROP_PLACES ? [{ keyword: row.keyword, from: c.before, to: c.rank }] : [];
  });
}
export const dropFingerprint = (clientId: string, keyword: string) => `rank-drop:${clientId}:${normalizeName(keyword).replace(/ /g, "-").slice(0, 80)}`;

export type RanksMovement = { keyword: string; who: string; before: number | null; now: number | null };
/** Mouvements de la semaine : le client gagne ou perd 3 places ou plus, entre ou sort du top 10. */
export function ranksMovements(report: RanksReport): { gains: RanksMovement[]; losses: RanksMovement[] } {
  const gains: RanksMovement[] = [], losses: RanksMovement[] = [];
  for (const row of report.keywords) {
    const c = row.client;
    if (!c || !row.measured || (c.before === null && c.rank === null)) continue;
    const before = c.before ?? 21, now = c.rank ?? 21;
    if (before - now >= 3 || (before > 10 && now <= 10)) gains.push({ keyword: row.keyword, who: report.clientDomain ?? "client", before: c.before, now: c.rank });
    else if (now - before >= 3 || (before <= 10 && now > 10)) losses.push({ keyword: row.keyword, who: report.clientDomain ?? "client", before: c.before, now: c.rank });
  }
  return { gains, losses };
}

const pos = (rank: number | null) => (rank === null ? "au-delà de la 20e" : `${rank}${rank === 1 ? "re" : "e"}`);
const pct = (value: number | null) => (value === null ? "non mesuré" : `${Math.round(value * 100)} %`);

/** Faits pour les points de situation (Agent SEO, Agent Google Ads, Veille). */
export function ranksSignals(rows: readonly { fetched_at: string; data: unknown }[] | null, now: Date): { facts: { statement: string; at: string | null }[]; gaps: string[] } {
  if (rows === null) return { facts: [], gaps: ["Suivi des positions Google illisible."] };
  const reports = rows.flatMap((row) => { const report = readRanksReport(row.data); return report ? [{ at: row.fetched_at, report }] : []; }).sort((a, b) => b.at.localeCompare(a.at));
  if (!reports.length) return { facts: [], gaps: [] };
  const { at, report } = reports[0];
  const measured = report.keywords.filter((row) => row.measured);
  const top10 = measured.filter((row) => row.client?.rank !== null && row.client?.rank !== undefined && row.client.rank <= 10).length;
  const facts: { statement: string; at: string | null }[] = [];
  facts.push({ statement: `Positions Google du ${dayOf(at)} : ${report.clientDomain ? `client dans le top 10 sur ${top10} recherche(s) sur ${measured.length}` : `${measured.length} recherche(s) relevée(s), site du client inconnu`}.`, at });
  const { gains, losses } = ranksMovements(report);
  for (const row of losses.slice(0, 3)) facts.push({ statement: `Recul Google sur « ${row.keyword} » : ${pos(row.before)} → ${pos(row.now)}.`, at });
  for (const row of gains.slice(0, 2)) facts.push({ statement: `Progression Google sur « ${row.keyword} » : ${pos(row.before)} → ${pos(row.now)}.`, at });
  const ahead = measured.flatMap((row) => row.competitors.filter((item) => item.rank !== null && item.rank <= 3 && (row.client?.rank ?? 99) > 10).map((item) => `${item.domain} ${pos(item.rank)} sur « ${row.keyword} »`)).slice(0, 3);
  if (ahead.length) facts.push({ statement: `Concurrents dans le top 3 là où le client est hors du top 10 : ${ahead.join(" ; ")}.`, at });
  const overviews = measured.filter((row) => row.aiOverview?.present);
  if (overviews.length) facts.push({ statement: `AI Overview affiché sur ${overviews.length} recherche(s) sur ${measured.length} ; site du client cité dans ${overviews.filter((row) => row.aiOverview?.cited).length}.`, at });
  const advertisers = [...new Set(measured.flatMap((row) => row.ads.map((ad) => ad.domain)))];
  if (advertisers.length) facts.push({ statement: `Annonceurs Google Ads vus sur les recherches suivies : ${advertisers.slice(0, 6).join(", ")}${advertisers.length > 6 ? "…" : ""}.`, at });
  if (report.auction.status === "ok" && report.auction.rows.length) {
    const rivals = report.auction.rows.filter((row) => row.domain !== "vous").slice(0, 3);
    if (rivals.length) facts.push({ statement: `Auction Insights (${report.auction.periodStart} → ${report.auction.periodEnd}) : ${rivals.map((row) => `${row.domain} part d'impressions ${pct(row.impressionShare)}, au-dessus de vous ${pct(row.positionAboveRate)}`).join(" ; ")}.`, at });
  }
  const gaps = now.getTime() - Date.parse(at) > 14 * 86_400_000 ? ["Dernier relevé des positions Google de plus de 14 jours."] : [];
  return { facts, gaps };
}

export const rankLabel = pos;
export const shareLabel = pct;
