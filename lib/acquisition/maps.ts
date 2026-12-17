/**
 * Google Maps via DataForSEO (SERP google/maps, mode Live) : sites web et téléphones des prescripteurs, recherche
 * « métier + code postal + ville ». Sert à compléter les fiches Sirene quand OpenStreetMap est trop pauvre ou
 * indisponible. Seuls la recherche et les identifiants DataForSEO sortent ; rien n'est journalisé.
 */
import { nameKey, type MatchTarget, type OsmBusiness } from "./osm";

export const DATAFORSEO_MAPS_LIVE_URL = "https://api.dataforseo.com/v3/serp/google/maps/live/advanced";
export const MAPS_ENDPOINT = "serp/google/maps/live/advanced";
/** 20 résultats par recherche (2 tranches de 10, tarif Live). */
export const MAPS_DEPTH = 20;
/** Au plus 250 recherches par balayage (≈ 1 $ au tarif Live). */
export const MAPS_MAX_QUERIES = 250;
/** Code postal retenu seulement s'il compte au moins ce nombre de fiches du métier. */
export const MAPS_MIN_PER_POSTCODE = 3;

/** Termes de recherche Google Maps par segment de prescripteurs (segments sans terme : non recherchés). */
export const MAPS_SEARCH_TERMS: Record<string, string> = {
  property_managers: "syndic de copropriété",
  real_estate_agencies: "agence immobilière",
  architects: "architecte",
  engineering: "bureau d'études bâtiment",
  insurance: "courtier assurance",
  loss_adjusters: "expert sinistre bâtiment",
  diagnostics: "diagnostic immobilier",
  developers: "promoteur immobilier",
  home_builders: "constructeur maison individuelle",
  social_landlords: "bailleur social",
  accountants: "expert-comptable",
  consultants: "conseil en gestion d'entreprise",
  advertising: "agence de communication",
  it_services: "société de services informatiques",
  printers: "imprimerie",
  photographers: "photographe professionnel",
};

export type MapsQuery = { segment: string; postcode: string; city: string; keyword: string };
export type MapsTarget = MatchTarget & { segment: string | null; city: string | null };

/** Clé d'une recherche déjà faite (« segment|code postal »), gardée dans la progression du balayage. */
export function mapsQueryKey(q: { segment: string; postcode: string }): string {
  return `${q.segment}|${q.postcode}`;
}

/**
 * Recherches à faire : (segment, code postal) les plus fournis d'abord, plafonné. Les couples déjà cherchés par un
 * balayage précédent du même espace (`skip`) sont écartés : un nouveau balayage (rayon élargi) ne paie que le neuf.
 */
export function planMapsQueries(targets: MapsTarget[], max = MAPS_MAX_QUERIES, skip: ReadonlySet<string> = new Set()): MapsQuery[] {
  const groups = new Map<string, { segment: string; postcode: string; city: string; count: number }>();
  for (const t of targets) {
    if (!t.segment || !MAPS_SEARCH_TERMS[t.segment] || !t.postalCode || !/^\d{5}$/.test(t.postalCode)) continue;
    const key = mapsQueryKey({ segment: t.segment, postcode: t.postalCode });
    if (skip.has(key)) continue;
    const g = groups.get(key) ?? { segment: t.segment, postcode: t.postalCode, city: (t.city ?? "").trim(), count: 0 };
    g.count += 1;
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.count >= MAPS_MIN_PER_POSTCODE)
    .sort((a, b) => b.count - a.count || a.postcode.localeCompare(b.postcode))
    .slice(0, max)
    .map((g) => ({ segment: g.segment, postcode: g.postcode, city: g.city, keyword: `${MAPS_SEARCH_TERMS[g.segment]} ${g.postcode} ${cityLabel(g.city)}`.trim().slice(0, 120) }));
}

/** « LYON 3EME » → « Lyon » ; « VILLEURBANNE » → « Villeurbanne ». */
function cityLabel(city: string): string {
  const base = city.replace(/\s+\d+\s*(E|EME|ER)$/i, "").trim().toLowerCase();
  return base.replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase());
}

function safeUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".") && !u.username ? u.toString() : null;
  } catch { return null; }
}

/** Fiches Google Maps de la réponse DataForSEO, au format commun du rapprochement. */
export function parseMapsResults(body: unknown): OsmBusiness[] {
  const tasks = (body as { tasks?: { result?: { items?: unknown[] }[] }[] } | null)?.tasks ?? [];
  const out: OsmBusiness[] = [];
  for (const task of tasks) for (const result of task.result ?? []) for (const raw of result.items ?? []) {
    const item = raw as Record<string, unknown>;
    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (!title || (item.type && item.type !== "maps_search")) continue;
    const info = (item.address_info ?? {}) as Record<string, unknown>;
    const zip = typeof info.zip === "string" && /^\d{5}$/.test(info.zip) ? info.zip : (typeof item.address === "string" ? item.address.match(/\b(\d{5})\b/)?.[1] ?? null : null);
    const id = typeof item.place_id === "string" ? item.place_id : typeof item.cid === "string" ? item.cid : null;
    if (!id) continue;
    out.push({
      ref: id.slice(0, 200), name: title.slice(0, 200), siret: null, postcode: zip, city: typeof info.city === "string" ? info.city : null,
      website: safeUrl(item.url), phone: typeof item.phone === "string" ? item.phone.slice(0, 40) : null, email: null,
    });
  }
  return out;
}

/**
 * Rapprochement Google Maps → fiches Sirene, même code postal obligatoire : nom normalisé identique, sinon l'un des
 * noms contient l'autre (mots entiers, au moins 5 lettres). Un cas ambigu (plusieurs fiches possibles) est écarté.
 * Le site est ensuite relu (SIREN des mentions légales) : un faux rapprochement y est signalé.
 */
export function matchMaps(targets: MatchTarget[], places: OsmBusiness[]): Map<string, OsmBusiness> {
  const byPostcode = new Map<string, { t: MatchTarget; key: string }[]>();
  for (const t of targets) {
    if (!t.postalCode) continue;
    const key = nameKey(t.name);
    if (!key) continue;
    const list = byPostcode.get(t.postalCode) ?? [];
    list.push({ t, key });
    byPostcode.set(t.postalCode, list);
  }
  const contains = (a: string, b: string) => b.length >= 5 && ` ${a} `.includes(` ${b} `);
  const result = new Map<string, OsmBusiness>();
  for (const p of places) {
    if (!p.postcode || !p.website) continue;
    const key = nameKey(p.name);
    if (!key) continue;
    const candidates = byPostcode.get(p.postcode) ?? [];
    const exact = candidates.filter((c) => c.key === key);
    const pool = exact.length ? exact : candidates.filter((c) => contains(key, c.key) || contains(c.key, key));
    if (pool.length !== 1 || result.has(pool[0].t.id)) continue;
    result.set(pool[0].t.id, p);
  }
  return result;
}
