// Visibilité dans Google AI Mode (Agent SEO, étape « ai_mode ») : une fois par mois, les 3 premières recherches suivies
// d'un client sont posées à Google AI Mode ; on note si son site est cité et quelles autres sources le sont. Règles PURES.
// Les positions Google et la présence dans AI Overview viennent du relevé hebdomadaire de la Veille concurrence.
// Jamais de citation inventée : réponse illisible = « non relevé ».
import { citedDomains, domainMatch } from "@/lib/competitor-ranks/model";
import { normalizeName } from "@/lib/local-competition/model";

export const AI_MODE_PROVIDER = "ai-mode";
export const AI_MODE_METRIC = "monthly";
export const AI_MODE_INTERVAL_DAYS = 28;
export const RETRY_HOURS = 24;
export const AI_MODE_KEYWORDS = 3;

const clean = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function due(input: { lastAt: string | null; lastFailureAt: string | null; intervalDays: number }, now: Date): boolean {
  const last = input.lastAt ? Date.parse(input.lastAt) : NaN, failure = input.lastFailureAt ? Date.parse(input.lastFailureAt) : NaN;
  if (Number.isFinite(failure) && now.getTime() - failure < RETRY_HOURS * 3_600_000 && (!Number.isFinite(last) || failure > last)) return false;
  return !Number.isFinite(last) || now.getTime() - last >= input.intervalDays * 86_400_000 - 3_600_000;
}

/** Réglage par client : suivi actif et recherches choisies (vides = choisies automatiquement). */
export type AiModeSettings = { enabled: boolean; keywords: string[] };
export function readAiModeSettings(row: unknown): AiModeSettings {
  const r = rec(row);
  const keywords = arr(r.keywords).flatMap((k) => (typeof k === "string" && clean(k, 120).length >= 3 ? [clean(k, 120).toLowerCase()] : []));
  return { enabled: r.enabled === true, keywords: [...new Set(keywords)].slice(0, AI_MODE_KEYWORDS) };
}
/** Saisie : une recherche par ligne, 3 au plus, 3 à 120 caractères. */
export function parseKeywordLines(value: unknown): { ok: true; keywords: string[] } | { ok: false; message: string } {
  if (typeof value !== "string") return { ok: false, message: "Saisie invalide." };
  const lines = [...new Set(value.split(/\r?\n/).map((line) => clean(line, 200).toLowerCase()).filter(Boolean))];
  if (lines.length > AI_MODE_KEYWORDS) return { ok: false, message: `${AI_MODE_KEYWORDS} recherches au plus.` };
  const bad = lines.find((line) => line.length < 3 || line.length > 120);
  if (bad) return { ok: false, message: `Recherche trop courte ou trop longue : « ${bad.slice(0, 60)} ».` };
  return { ok: true, keywords: lines };
}

/**
 * Recherches posées à AI Mode (3 au plus) : celles choisies pour le client, sinon les premières recherches de son relevé
 * hebdomadaire de positions (Veille concurrence), sinon sa recherche principale (« métier ville », ou le métier seul
 * pour un client national).
 */
export function aiModeKeywords(input: { settings: AiModeSettings; tracked: readonly string[]; main: string }): string[] {
  if (input.settings.keywords.length) return input.settings.keywords.slice(0, AI_MODE_KEYWORDS);
  const out: string[] = [];
  for (const raw of [...input.tracked, input.main]) {
    const keyword = clean(raw, 120).toLowerCase();
    if (out.length >= AI_MODE_KEYWORDS || keyword.length < 3) continue;
    if (!out.some((kw) => normalizeName(kw) === normalizeName(keyword))) out.push(keyword);
  }
  return out;
}

export type AiModeRead = { cited: boolean; sources: string[] };
/** Réponse AI Mode : le site du client est-il cité ? 5 autres sources citées au plus (contexte concurrence). */
export function readAiMode(body: unknown, domain: string | null): AiModeRead | null {
  const b = rec(body), task = rec(arr(b.tasks)[0]);
  if (b.status_code !== 20000 || task.status_code !== 20000) return null;
  const domains = [...citedDomains(rec(arr(task.result)[0]).items)];
  return { cited: domains.some((host) => domainMatch(host, domain)), sources: domains.filter((host) => !domainMatch(host, domain) && !/(^|\.)google\./.test(host)).slice(0, 5) };
}

export type AiModeSnapshot = { version: 1; checkedAt: string; domain?: string | null; rows: { keyword: string; cited: boolean | null; sources: string[] }[] };
export function readAiModeSnapshot(value: unknown): AiModeSnapshot | null {
  const d = rec(value);
  if (d.version !== 1 || typeof d.checkedAt !== "string" || !Array.isArray(d.rows)) return null;
  return { version: 1, checkedAt: d.checkedAt, domain: typeof d.domain === "string" ? d.domain : null, rows: d.rows.map(rec).filter((r) => typeof r.keyword === "string").slice(0, AI_MODE_KEYWORDS).map((r) => ({
    keyword: clean(r.keyword as string, 120), cited: typeof r.cited === "boolean" ? r.cited : null, sources: arr(r.sources).filter((s): s is string => typeof s === "string").slice(0, 5),
  })) };
}
