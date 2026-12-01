/**
 * OpenStreetMap via l'API Overpass (données ouvertes, licence ODbL : attribution
 * « © les contributeurs d'OpenStreetMap » obligatoire). Sert à compléter les fiches
 * Sirene : site web, téléphone, e-mail générique. Rapprochement par SIRET (tag
 * ref:FR:SIRET), sinon par nom normalisé + code postal.
 */
import { normalizeText } from "./prescribers";
import { genericBusinessEmail } from "./website";

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
/** Instances publiques de secours, essayées si la principale est surchargée (502, 503, 504, 429). */
export const OVERPASS_MIRRORS = [OVERPASS_URL, "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"] as const;
export const OSM_ATTRIBUTION = "© les contributeurs d'OpenStreetMap (ODbL)";

export type OsmBusiness = {
  ref: string; name: string; siret: string | null; postcode: string | null; city: string | null;
  website: string | null; phone: string | null; email: string | null;
};

/**
 * Lieux nommés à vocation économique, avec au moins un moyen de contact ou un SIRET. Une seule instruction (filtres
 * de clés par expression régulière) au lieu de 49 : sur une grande ville (Lyon, 20 km), la version éclatée dépassait
 * la capacité du serveur (HTTP 502).
 */
export function buildOverpassQuery(input: { lat: number; lon: number; radiusKm: number }): string {
  const r = Math.round(Math.min(Math.max(input.radiusKm, 1), 50) * 1000);
  const keys = "^(shop|office|craft|amenity|tourism|healthcare|industrial)$";
  const contact = "^(website|contact:website|phone|contact:phone|email|contact:email|ref:FR:SIRET)$";
  return `[out:json][timeout:90];\nnwr(around:${r},${input.lat},${input.lon})["name"][~"${keys}"~"."][~"${contact}"~"."];\nout tags center;`;
}

export type Bbox = [south: number, west: number, north: number, east: number];
const KM_PER_DEG = 111.32;

/**
 * Découpe la zone (cercle) en carreaux d'environ `sizeKm` de côté, seuls ceux qui touchent le cercle sont gardés.
 * Une requête par carreau reste légère même au centre d'une grande ville (Lyon 20 km : la requête unique expirait).
 */
export function osmTiles(input: { lat: number; lon: number; radiusKm: number }, sizeKm = 4): Bbox[] {
  const r = Math.min(Math.max(input.radiusKm, 1), 50);
  const kmLon = KM_PER_DEG * Math.cos((input.lat * Math.PI) / 180);
  const n = Math.max(1, Math.ceil((2 * r) / sizeKm));
  const tiles: Bbox[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      // Carreau en km par rapport au centre, puis point du carreau le plus proche du centre.
      const y0 = -r + i * sizeKm, x0 = -r + j * sizeKm, y1 = y0 + sizeKm, x1 = x0 + sizeKm;
      const dy = Math.max(y0, 0, -y1) === 0 ? 0 : Math.min(Math.abs(y0), Math.abs(y1));
      const dx = Math.max(x0, 0, -x1) === 0 ? 0 : Math.min(Math.abs(x0), Math.abs(x1));
      if (dx * dx + dy * dy > r * r) continue;
      tiles.push([input.lat + y0 / KM_PER_DEG, input.lon + x0 / kmLon, input.lat + y1 / KM_PER_DEG, input.lon + x1 / kmLon]);
    }
  }
  return tiles;
}

/** Même filtre que la requête de zone, limité à un carreau (délai serveur court). */
export function buildOverpassTileQuery(box: Bbox): string {
  const keys = "^(shop|office|craft|amenity|tourism|healthcare|industrial)$";
  const contact = "^(website|contact:website|phone|contact:phone|email|contact:email|ref:FR:SIRET)$";
  return `[out:json][timeout:25];\nnwr(${box.map((v) => v.toFixed(5)).join(",")})["name"][~"${keys}"~"."][~"${contact}"~"."];\nout tags center;`;
}

const tag = (tags: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) { const v = tags[k]; if (typeof v === "string" && v.trim()) return v.trim(); }
  return null;
};

function safeUrl(value: string | null): string | null {
  if (!value) return null;
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const u = new URL(withScheme);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".") && !u.username ? u.toString() : null;
  } catch { return null; }
}

export function parseOverpass(payload: unknown): OsmBusiness[] {
  const elements = Array.isArray((payload as { elements?: unknown })?.elements) ? (payload as { elements: Record<string, unknown>[] }).elements : [];
  const seen = new Set<string>();
  const out: OsmBusiness[] = [];
  for (const el of elements) {
    const tags = (el.tags ?? {}) as Record<string, unknown>;
    const name = tag(tags, "name");
    const ref = `${String(el.type ?? "")}/${String(el.id ?? "")}`;
    if (!name || seen.has(ref)) continue;
    seen.add(ref);
    const siret = tag(tags, "ref:FR:SIRET")?.replace(/\s/g, "") ?? null;
    const website = safeUrl(tag(tags, "website", "contact:website", "url"));
    const email = tag(tags, "email", "contact:email");
    out.push({
      ref, name, siret: siret && /^\d{14}$/.test(siret) ? siret : null,
      postcode: tag(tags, "addr:postcode"), city: tag(tags, "addr:city"),
      website, phone: tag(tags, "phone", "contact:phone")?.slice(0, 40) ?? null,
      email: email ? genericBusinessEmail(email, website) : null,
    });
  }
  return out;
}

export type MatchTarget = { id: string; siren: string | null; siret: string | null; name: string; postalCode: string | null };

/** Nom réduit à ses mots significatifs (sans formes juridiques). */
export function nameKey(name: string): string {
  const legal = new Set(["sarl", "sas", "sasu", "eurl", "sa", "sci", "snc", "selarl", "selas", "scp", "ei", "eirl", "et", "de", "du", "des", "la", "le", "les", "l", "d"]);
  return normalizeText(name).split(" ").filter((w) => w.length > 1 && !legal.has(w)).join(" ");
}

/** Associe chaque lieu OSM à au plus une fiche : SIRET exact d'abord, sinon nom + code postal identiques. */
export function matchOsm(targets: MatchTarget[], places: OsmBusiness[]): Map<string, OsmBusiness> {
  const bySiret = new Map<string, MatchTarget>();
  const bySiren = new Map<string, MatchTarget>();
  const byNamePostcode = new Map<string, MatchTarget | null>();
  for (const t of targets) {
    if (t.siret) bySiret.set(t.siret, t);
    if (t.siren) bySiren.set(t.siren, t);
    if (t.postalCode) {
      const key = `${nameKey(t.name)}|${t.postalCode}`;
      // Deux fiches au même nom dans le même code postal : ambigu, pas de rapprochement.
      byNamePostcode.set(key, byNamePostcode.has(key) ? null : t);
    }
  }
  const result = new Map<string, OsmBusiness>();
  for (const p of places) {
    const target = (p.siret && (bySiret.get(p.siret) ?? bySiren.get(p.siret.slice(0, 9))))
      || (p.postcode ? byNamePostcode.get(`${nameKey(p.name)}|${p.postcode}`) : null);
    if (target && !result.has(target.id)) result.set(target.id, p);
  }
  return result;
}
