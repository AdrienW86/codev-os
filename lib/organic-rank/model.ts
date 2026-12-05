// Positions Google (Agent SEO, étape « organic_rank ») : position du site du client dans les 20 premiers résultats
// Google pour ses recherches suivies, présence dans le bloc AI Overview, et citation dans Google AI Mode. Règles PURES.
// Jamais de position inventée : hors des 20 premiers = « au-delà de 20 » ; relevé en échec = « non relevé ».
import { hostOf, normalizeName } from "@/lib/local-competition/model";

export const RANK_PROVIDER = "organic-rank";
export const RANK_METRIC = "weekly";
export const AI_MODE_PROVIDER = "ai-mode";
export const AI_MODE_METRIC = "monthly";
export const RANK_INTERVAL_DAYS = 7;
export const AI_MODE_INTERVAL_DAYS = 28;
export const RETRY_HOURS = 24;
export const MAX_KEYWORDS = 10;
export const AI_MODE_KEYWORDS = 3;
export const RANK_DEPTH = 20;
/** Recul signalé : sortie du top 10, ou 5 places perdues ou plus. */
export const DROP_PLACES = 5;

const clean = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const sameSite = (domain: string | null, target: string | null) => Boolean(domain && target && (domain === target || domain.endsWith(`.${target}`) || target.endsWith(`.${domain}`)));

export function due(input: { lastAt: string | null; lastFailureAt: string | null; intervalDays: number }, now: Date): boolean {
  const last = input.lastAt ? Date.parse(input.lastAt) : NaN, failure = input.lastFailureAt ? Date.parse(input.lastFailureAt) : NaN;
  if (Number.isFinite(failure) && now.getTime() - failure < RETRY_HOURS * 3_600_000 && (!Number.isFinite(last) || failure > last)) return false;
  return !Number.isFinite(last) || now.getTime() - last >= input.intervalDays * 86_400_000 - 3_600_000;
}

/** Réglage par client : suivi actif et recherches choisies (vides = choisies automatiquement). */
export type RankSettings = { enabled: boolean; keywords: string[] };
export function readRankSettings(row: unknown): RankSettings {
  const r = rec(row);
  const keywords = arr(r.keywords).flatMap((k) => (typeof k === "string" && clean(k, 120).length >= 3 ? [clean(k, 120).toLowerCase()] : []));
  return { enabled: r.enabled === true, keywords: [...new Set(keywords)].slice(0, MAX_KEYWORDS) };
}
/** Saisie : une recherche par ligne, 10 au plus, 3 à 120 caractères. */
export function parseKeywordLines(value: unknown): { ok: true; keywords: string[] } | { ok: false; message: string } {
  if (typeof value !== "string") return { ok: false, message: "Saisie invalide." };
  const lines = value.split(/\r?\n/).map((line) => clean(line, 200).toLowerCase()).filter(Boolean);
  if (lines.length > MAX_KEYWORDS) return { ok: false, message: `${MAX_KEYWORDS} recherches au plus.` };
  const bad = lines.find((line) => line.length < 3 || line.length > 120);
  if (bad) return { ok: false, message: `Recherche trop courte ou trop longue : « ${bad.slice(0, 60)} ».` };
  return { ok: true, keywords: [...new Set(lines)] };
}

/**
 * Recherches suivies : celles choisies pour le client, sinon « métier ville » puis ses requêtes Search Console les plus
 * vues (2 mots au moins, 20 impressions au moins, sans le nom de l'entreprise), 10 au plus.
 */
export function rankKeywords(input: { settings: RankSettings; mainKeyword: string; queries: unknown; company: string }): string[] {
  if (input.settings.keywords.length) return input.settings.keywords;
  const brand = normalizeName(input.company).split(" ").filter((word) => word.length > 3);
  const rows = arr(input.queries).map(rec).flatMap((row) => (typeof row.key === "string" && typeof row.impressions === "number" ? [{ key: clean(row.key, 120).toLowerCase(), impressions: row.impressions }] : []));
  const out = [clean(input.mainKeyword, 120).toLowerCase()];
  for (const row of [...rows].sort((a, b) => b.impressions - a.impressions)) {
    if (out.length >= MAX_KEYWORDS) break;
    const words = normalizeName(row.key).split(" ");
    if (row.key.length < 4 || row.impressions < 20 || words.length < 2 || brand.some((word) => words.includes(word))) continue;
    if (out.some((kw) => normalizeName(kw) === normalizeName(row.key))) continue;
    out.push(row.key);
  }
  return out.filter((kw) => kw.length >= 3);
}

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

export type RankRead = { rank: number | null; url: string | null; aiOverview: { present: boolean; cited: boolean } };
/** Lecture d'une page de résultats : position du site du client (1 à 20) et présence dans l'AI Overview. null = relevé en échec. */
export function readOrganicRank(body: unknown, domain: string | null): RankRead | null {
  const b = rec(body), task = rec(arr(b.tasks)[0]);
  if (b.status_code !== 20000 || task.status_code !== 20000) return null;
  const items = arr(rec(arr(task.result)[0]).items).map(rec);
  let rank: number | null = null, url: string | null = null;
  for (const item of items) {
    if (item.type !== "organic") continue;
    const position = typeof item.rank_group === "number" && Number.isInteger(item.rank_group) ? item.rank_group : null;
    if (!position || position > RANK_DEPTH) continue;
    const host = hostOf(typeof item.url === "string" ? item.url : typeof item.domain === "string" ? `https://${item.domain}` : null);
    if (sameSite(host, domain)) { rank = position; url = typeof item.url === "string" ? item.url.slice(0, 300) : null; break; }
  }
  const overview = items.find((item) => item.type === "ai_overview");
  const cited = overview ? [...citedDomains(overview)].some((host) => sameSite(host, domain)) : false;
  return { rank, url, aiOverview: { present: Boolean(overview), cited } };
}
/** 40501 « Invalid Field » : paramètre refusé (arrêt de lecture) ; on relit sans lui. */
export const invalidField = (body: unknown) => rec(arr(rec(body).tasks)[0]).status_code === 40501;

export type AiModeRead = { cited: boolean; sources: string[] };
/** Réponse AI Mode : le site du client est-il cité ? 5 autres sources citées au plus (contexte concurrence). */
export function readAiMode(body: unknown, domain: string | null): AiModeRead | null {
  const b = rec(body), task = rec(arr(b.tasks)[0]);
  if (b.status_code !== 20000 || task.status_code !== 20000) return null;
  const domains = [...citedDomains(rec(arr(task.result)[0]).items)];
  return { cited: domains.some((host) => sameSite(host, domain)), sources: domains.filter((host) => !sameSite(host, domain) && !/(^|\.)google\./.test(host)).slice(0, 5) };
}

export type RankRow = { keyword: string; rank: number | null; previous: number | null; url: string | null; aiOverview: { present: boolean; cited: boolean } | null; failed: boolean };
export type RankSnapshot = { version: 1; checkedAt: string; domain: string | null; rows: RankRow[] };
export type AiModeSnapshot = { version: 1; checkedAt: string; rows: { keyword: string; cited: boolean | null; sources: string[] }[] };

export function readRankSnapshot(value: unknown): RankSnapshot | null {
  const d = rec(value);
  if (d.version !== 1 || typeof d.checkedAt !== "string" || !Array.isArray(d.rows)) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= RANK_DEPTH ? v : null);
  return { version: 1, checkedAt: d.checkedAt, domain: typeof d.domain === "string" ? d.domain : null, rows: d.rows.map(rec).filter((r) => typeof r.keyword === "string").slice(0, MAX_KEYWORDS).map((r) => ({
    keyword: clean(r.keyword as string, 120), rank: num(r.rank), previous: num(r.previous), url: typeof r.url === "string" ? r.url.slice(0, 300) : null, failed: r.failed === true,
    aiOverview: r.aiOverview && typeof r.aiOverview === "object" ? { present: rec(r.aiOverview).present === true, cited: rec(r.aiOverview).cited === true } : null,
  })) };
}
export function readAiModeSnapshot(value: unknown): AiModeSnapshot | null {
  const d = rec(value);
  if (d.version !== 1 || typeof d.checkedAt !== "string" || !Array.isArray(d.rows)) return null;
  return { version: 1, checkedAt: d.checkedAt, rows: d.rows.map(rec).filter((r) => typeof r.keyword === "string").slice(0, AI_MODE_KEYWORDS).map((r) => ({
    keyword: clean(r.keyword as string, 120), cited: typeof r.cited === "boolean" ? r.cited : null, sources: arr(r.sources).filter((s): s is string => typeof s === "string").slice(0, 5),
  })) };
}

/** Reculs à signaler, comparés au relevé précédent de la même recherche (jamais sur un relevé en échec). */
export function rankDrops(rows: readonly RankRow[]): { keyword: string; from: number; to: number | null }[] {
  return rows.flatMap((row) => {
    if (row.failed || row.previous === null) return [];
    const lost = row.rank === null ? RANK_DEPTH + 1 - row.previous : row.rank - row.previous;
    const leftTop10 = row.previous <= 10 && (row.rank === null || row.rank > 10);
    return leftTop10 || lost >= DROP_PLACES ? [{ keyword: row.keyword, from: row.previous, to: row.rank }] : [];
  });
}
export const dropFingerprint = (clientId: string, keyword: string) => `organic-rank:${clientId}:${normalizeName(keyword).replace(/ /g, "-").slice(0, 80)}`;
