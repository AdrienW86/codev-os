// Visibilité dans Google AI Mode, ChatGPT, Gemini et Claude (Agent SEO, étape « ai_mode ») : une fois par mois, les 3
// premières recherches suivies d'un client sont posées à Google AI Mode et, sous forme de question, aux 3 assistants
// (recherche web activée) ; on note si le client est nommé, si son site est cité et quelles autres sources le sont.
// Règles PURES.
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

// --- ChatGPT, Gemini, Claude (DataForSEO LLM Responses) ---
export const ASSISTANTS = ["chat_gpt", "gemini", "claude"] as const;
export type Assistant = (typeof ASSISTANTS)[number];
export const ASSISTANT_LABELS: Record<Assistant, string> = { chat_gpt: "ChatGPT", gemini: "Gemini", claude: "Claude" };
/** Question posée telle qu'un particulier la poserait, à partir de la recherche suivie (« couvreur meyzieu »). */
export function assistantPrompt(keyword: string): string {
  return `Je cherche une entreprise pour : « ${clean(keyword, 120)} ». Quelles entreprises me recommandes-tu, et pourquoi ?`;
}

const EXPENSIVE = /(^|[-_.])(pro|opus|deep|research|o1|o3|preview|exp|audio|realtime|thinking)([-_.]|$)/i;
const PREFERRED: Record<Assistant, RegExp> = { chat_gpt: /^gpt-\d/i, gemini: /flash/i, claude: /sonnet/i };
const versionOrder = (a: string, b: string) => b.localeCompare(a, "en", { numeric: true });
/**
 * Modèle interrogé : parmi ceux qui acceptent la recherche web, le plus récent de la gamme courante (ChatGPT : gpt-N,
 * Gemini : Flash, Claude : Sonnet), jamais les gammes chères ou expérimentales. null = liste illisible.
 */
export function pickAssistantModel(engine: Assistant, body: unknown): string | null {
  const b = rec(body), task = rec(arr(b.tasks)[0]);
  if (b.status_code !== 20000 || task.status_code !== 20000) return null;
  const names = arr(task.result).map(rec).filter((m) => m.web_search_supported === true && typeof m.model_name === "string")
    .map((m) => clean(m.model_name as string, 80)).filter((name) => /^[a-z0-9][a-z0-9.:-]{1,80}$/i.test(name) && !EXPENSIVE.test(name) && !/lite|nano|mini-search/i.test(name));
  const preferred = names.filter((name) => PREFERRED[engine].test(name)).sort(versionOrder);
  return preferred[0] ?? names.sort(versionOrder)[0] ?? null;
}

export type AssistantRead = { mentioned: boolean; cited: boolean; sources: string[]; excerpt: string };
const sourceHost = (item: Record<string, unknown>) => {
  for (const key of ["direct_url", "url"]) {
    const value = item[key];
    if (typeof value !== "string") continue;
    try { const host = new URL(value).hostname.toLowerCase().replace(/^www\./, ""); if (host && !/vertexaisearch|googleusercontent/.test(host)) return host; } catch { /* ignoré */ }
  }
  return null;
};
/** Nom du client écrit dans la réponse (mot entier, accents et casse ignorés ; 4 caractères au moins). */
export function namesClient(text: string, names: readonly string[]): boolean {
  const hay = ` ${normalizeName(text)} `;
  return names.map((name) => normalizeName(name)).filter((name) => name.replace(/ /g, "").length >= 4).some((name) => hay.includes(` ${name} `) || hay.includes(` ${name.replace(/ /g, "")} `));
}
/**
 * Réponse d'un assistant : le client est-il nommé, son site est-il cité, quelles autres sources (5 au plus) ? Extrait du
 * texte (700 caractères) pour voir qui est recommandé. Réponse illisible = null (jamais de citation inventée).
 */
export function readAssistant(body: unknown, client: { domain: string | null; names: readonly string[] }): AssistantRead | null {
  const b = rec(body), task = rec(arr(b.tasks)[0]);
  if (b.status_code !== 20000 || task.status_code !== 20000) return null;
  const result = rec(arr(task.result)[0]);
  const texts: string[] = [], hosts: string[] = [];
  const addHost = (item: unknown) => { const host = sourceHost(rec(item)); if (host && !hosts.includes(host)) hosts.push(host); };
  for (const item of arr(result.items).map(rec).filter((i) => i.type === "message").slice(0, 20)) {
    for (const section of arr(item.sections).map(rec).slice(0, 50)) {
      if (typeof section.text === "string") texts.push(section.text);
      arr(section.annotations).slice(0, 100).forEach(addHost);
    }
  }
  arr(result.search_results).slice(0, 100).forEach(addHost);
  const text = texts.join("\n").trim();
  if (!text) return null;
  const cited = hosts.some((host) => domainMatch(host, client.domain));
  const mentioned = namesClient(text, client.names) || (client.domain ? normalizeName(text).includes(normalizeName(client.domain)) : false);
  return { mentioned, cited, sources: hosts.filter((host) => !domainMatch(host, client.domain)).slice(0, 5), excerpt: clean(text.replace(/[*#_`>|]/g, " "), 700) };
}

export type AiModeRow = { keyword: string; cited: boolean | null; sources: string[]; assistants?: Partial<Record<Assistant, AssistantRead | null>> };
export type AiModeSnapshot = { version: 1; checkedAt: string; domain?: string | null; rows: AiModeRow[] };
const readAssistantRow = (value: unknown): AssistantRead | null => {
  const r = rec(value);
  if (typeof r.mentioned !== "boolean" || typeof r.cited !== "boolean") return null;
  return { mentioned: r.mentioned, cited: r.cited, sources: arr(r.sources).filter((s): s is string => typeof s === "string").slice(0, 5), excerpt: typeof r.excerpt === "string" ? clean(r.excerpt, 700) : "" };
};
export function readAiModeSnapshot(value: unknown): AiModeSnapshot | null {
  const d = rec(value);
  if (d.version !== 1 || typeof d.checkedAt !== "string" || !Array.isArray(d.rows)) return null;
  return { version: 1, checkedAt: d.checkedAt, domain: typeof d.domain === "string" ? d.domain : null, rows: d.rows.map(rec).filter((r) => typeof r.keyword === "string").slice(0, AI_MODE_KEYWORDS).map((r) => {
    const row: AiModeRow = { keyword: clean(r.keyword as string, 120), cited: typeof r.cited === "boolean" ? r.cited : null, sources: arr(r.sources).filter((s): s is string => typeof s === "string").slice(0, 5) };
    const assistants = rec(r.assistants);
    if (Object.keys(assistants).length) row.assistants = Object.fromEntries(ASSISTANTS.filter((a) => a in assistants).map((a) => [a, readAssistantRow(assistants[a])]));
    return row;
  }) };
}
