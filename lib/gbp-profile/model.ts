// Agent Fiche Google : audit hebdomadaire de la fiche Google Business Profile de chaque client. Règles PURES, sans import
// ni IA : épingle Maps cohérente avec l'adresse (géocodage de la Base Adresse Nationale), statut d'ouverture, catégories,
// horaires, téléphone et site identiques à la fiche client, description, services, modifications appliquées par Google.
// Un champ que Google n'a pas renvoyé n'est jamais conclu « absent » si la lecture elle-même a échoué.

export type ProfileSeverity = "high" | "medium" | "low";
export const PROFILE_CODES = [
  "pin_far", "closed", "phone_missing", "phone_mismatch", "website_missing", "website_mismatch", "hours_missing",
  "description_short", "categories_few", "services_missing", "google_updated",
] as const;
export type ProfileCode = typeof PROFILE_CODES[number];
export type ProfileFinding = { code: ProfileCode; severity: ProfileSeverity; title: string; detail: string; fix: string };

/** Champs demandés à la Business Information API v1. */
export const PROFILE_READ_MASK = "name,title,storefrontAddress,latlng,phoneNumbers,websiteUri,categories,regularHours,profile,serviceItems,openInfo,metadata";
export const PIN_MAX_KM = 2;
export const DESCRIPTION_MIN = 250;
export const PROFILE_INTERVAL_DAYS = 7;
export const PROFILE_RETRY_HOURS = 24;

export type Profile = {
  title: string | null;
  address: string | null; postalCode: string | null; locality: string | null; hasAddress: boolean;
  lat: number | null; lng: number | null;
  phone: string | null; website: string | null;
  primaryCategory: string | null; additionalCategories: number;
  hoursPeriods: number; description: string;
  services: number; openStatus: string | null; googleUpdated: boolean;
  /** Horaires réels (pour les données structurées du site) : jour anglais en majuscules, heures « HH:MM ». */
  hours?: { day: string; opens: string; closes: string }[];
  /** Noms des prestations saisies librement sur la fiche (les prestations « standard » de Google n'ont pas de nom lisible). */
  serviceNames?: string[];
  /** Lien Google Maps de la fiche. */
  mapsUri?: string | null;
};

const hhmm = (v: unknown) => { const t = obj(v); const h = typeof t.hours === "number" ? t.hours : 0, m = typeof t.minutes === "number" ? t.minutes : 0; return h >= 0 && h <= 24 && m >= 0 && m < 60 ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}` : null; };
/** Périodes d'ouverture lisibles (même jour d'ouverture et de fermeture, ou fermeture à minuit). */
export function readHours(periods: unknown): { day: string; opens: string; closes: string }[] {
  if (!Array.isArray(periods)) return [];
  const days = new Set(["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"]);
  return periods.flatMap((raw) => {
    const p = obj(raw), day = str(p.openDay), opens = hhmm(p.openTime), closes = hhmm(p.closeTime);
    return day && days.has(day) && opens && closes ? [{ day, opens, closes: closes === "24:00" ? "23:59" : closes }] : [];
  }).slice(0, 21);
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Lecture défensive de la ressource Location (Business Information API v1). */
export function readProfile(body: unknown): Profile | null {
  const b = obj(body);
  if (!str(b.name)) return null;
  const address = obj(b.storefrontAddress);
  const lines = Array.isArray(address.addressLines) ? address.addressLines.filter((l): l is string => typeof l === "string" && Boolean(l.trim())) : [];
  const latlng = obj(b.latlng);
  const phones = obj(b.phoneNumbers);
  const categories = obj(b.categories);
  const hours = obj(b.regularHours);
  const profile = obj(b.profile);
  const lat = typeof latlng.latitude === "number" ? latlng.latitude : null, lng = typeof latlng.longitude === "number" ? latlng.longitude : null;
  return {
    title: str(b.title),
    address: lines.length ? lines.join(" ") : null, postalCode: str(address.postalCode), locality: str(address.locality), hasAddress: lines.length > 0,
    lat: lat !== null && lng !== null && !(lat === 0 && lng === 0) ? lat : null, lng: lat !== null && lng !== null && !(lat === 0 && lng === 0) ? lng : null,
    phone: str(phones.primaryPhone), website: str(b.websiteUri),
    primaryCategory: str(obj(categories.primaryCategory).displayName) ?? str(obj(categories.primaryCategory).name),
    additionalCategories: Array.isArray(categories.additionalCategories) ? categories.additionalCategories.length : 0,
    hoursPeriods: Array.isArray(hours.periods) ? hours.periods.length : 0,
    description: str(profile.description) ?? "",
    services: Array.isArray(b.serviceItems) ? b.serviceItems.length : 0,
    openStatus: str(obj(b.openInfo).status),
    googleUpdated: obj(b.metadata).hasGoogleUpdated === true,
    hours: readHours(hours.periods),
    serviceNames: [...new Set((Array.isArray(b.serviceItems) ? b.serviceItems : []).map((item) => str(obj(obj(obj(item).freeFormServiceItem).label).displayName)).filter((v): v is string => Boolean(v)).map((v) => v.slice(0, 80)))].slice(0, 20),
    mapsUri: (() => { const u = str(obj(b.metadata).mapsUri); return u && /^https:\/\/(maps\.google\.com|www\.google\.com\/maps|g\.page|maps\.app\.goo\.gl)\//.test(u) ? u.slice(0, 300) : null; })(),
  };
}

/** Requête de géocodage (Base Adresse Nationale) de l'adresse de la fiche ; null si l'adresse est incomplète. */
export function geocodeQuery(p: Pick<Profile, "address" | "postalCode" | "locality">): string | null {
  if (!p.address || !(p.postalCode || p.locality)) return null;
  return [p.address, p.postalCode, p.locality].filter(Boolean).join(" ").slice(0, 200);
}

/** Point le plus probable d'une réponse api-adresse.data.gouv.fr (score ≥ 0,5). */
export function readGeocode(body: unknown): { lat: number; lng: number; label: string } | null {
  const features = obj(body).features;
  if (!Array.isArray(features) || !features.length) return null;
  const f = obj(features[0]);
  const coords = obj(f.geometry).coordinates, props = obj(f.properties);
  if (!Array.isArray(coords) || typeof coords[0] !== "number" || typeof coords[1] !== "number") return null;
  if (typeof props.score !== "number" || props.score < 0.5) return null;
  return { lng: coords[0], lat: coords[1], label: str(props.label) ?? "" };
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const phoneDigits = (v: string | null | undefined) => {
  const d = (v ?? "").replace(/\D/g, "");
  return d.startsWith("33") && d.length === 11 ? `0${d.slice(2)}` : d;
};
export const siteHost = (v: string | null | undefined) => { try { return v ? new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).hostname.replace(/^www\./, "").toLowerCase() : null; } catch { return null; } };

export type ProfileInput = { profile: Profile; geocode: { lat: number; lng: number; label: string } | null | undefined; client: { phone: string | null; website: string | null } };

export function evaluateProfile(input: ProfileInput): { findings: ProfileFinding[]; score: number; pinKm: number | null } {
  const p = input.profile, findings: ProfileFinding[] = [];
  const add = (f: ProfileFinding) => findings.push(f);
  let pinKm: number | null = null;
  if (p.lat !== null && p.lng !== null && input.geocode) {
    pinKm = Math.round(distanceKm({ lat: p.lat, lng: p.lng }, input.geocode) * 10) / 10;
    if (pinKm > PIN_MAX_KM) add({ code: "pin_far", severity: "high", title: `Épingle Maps à ${pinKm} km de l'adresse`,
      detail: `L'épingle de la fiche est placée à ${pinKm} km de l'adresse déclarée (${input.geocode.label}). Google classe la fiche depuis l'épingle : elle perd des positions là où sont les clients.`,
      fix: "Dans la fiche Google, Modifier le profil → Adresse → déplacer l'épingle sur l'adresse réelle, puis valider." });
  }
  if (p.openStatus && p.openStatus !== "OPEN") add({ code: "closed", severity: "high", title: p.openStatus === "CLOSED_TEMPORARILY" ? "Fiche marquée fermée temporairement" : "Fiche marquée fermée",
    detail: `Statut d'ouverture lu : ${p.openStatus}. Google n'affiche plus la fiche comme ouverte.`, fix: "Rouvrir la fiche dans Google Business Profile si l'entreprise travaille." });
  if (!p.phone) add({ code: "phone_missing", severity: "high", title: "Aucun téléphone sur la fiche", detail: "Les clients ne peuvent pas appeler depuis Google.", fix: "Ajouter le numéro principal de l'entreprise." });
  else if (input.client.phone && phoneDigits(input.client.phone) && phoneDigits(p.phone) !== phoneDigits(input.client.phone))
    add({ code: "phone_mismatch", severity: "medium", title: "Téléphone différent de la fiche client", detail: `Fiche Google : ${p.phone}. Fiche client CODE-V OS : ${input.client.phone}. Un numéro incohérent affaiblit la confiance de Google (NAP).`, fix: "Utiliser le même numéro partout (fiche Google, site, annuaires), ou corriger la fiche client." });
  const host = siteHost(p.website), clientHost = siteHost(input.client.website);
  if (!p.website) add({ code: "website_missing", severity: "high", title: "Aucun site sur la fiche", detail: "La fiche ne renvoie vers aucun site : les clics vers le site sont perdus.", fix: `Ajouter ${input.client.website ?? "le site du client"} comme site web de la fiche.` });
  else if (clientHost && host && host !== clientHost) add({ code: "website_mismatch", severity: "medium", title: "Site de la fiche différent du site du client", detail: `Fiche Google : ${host}. Site suivi : ${clientHost}.`, fix: `Remplacer le lien par https://${clientHost}/ (avec un suivi UTM si souhaité).` });
  if (p.hoursPeriods === 0) add({ code: "hours_missing", severity: "medium", title: "Horaires d'ouverture absents", detail: "Sans horaires, Google affiche la fiche moins souvent sur les recherches « ouvert maintenant ».", fix: "Renseigner les horaires habituels (et les horaires exceptionnels des jours fériés)." });
  if (p.description.length < DESCRIPTION_MIN) add({ code: "description_short", severity: "medium", title: p.description ? `Description courte (${p.description.length} caractères)` : "Aucune description",
    detail: "La description aide Google et les clients à comprendre les prestations et la zone servie (750 caractères possibles).", fix: "Rédiger une description de 500 à 750 caractères : prestations réelles, zone d'intervention, atouts confirmés." });
  if (p.primaryCategory && p.additionalCategories === 0) add({ code: "categories_few", severity: "low", title: "Aucune catégorie secondaire", detail: `Catégorie principale : ${p.primaryCategory}. Aucune catégorie secondaire : la fiche ne ressort pas sur les prestations voisines.`, fix: "Ajouter 2 à 4 catégories secondaires correspondant à des prestations réelles." });
  if (p.services === 0) add({ code: "services_missing", severity: "low", title: "Aucun service listé", detail: "La liste des services de la fiche est vide.", fix: "Ajouter chaque prestation réelle du client dans Services." });
  if (p.googleUpdated) add({ code: "google_updated", severity: "medium", title: "Google a modifié des informations de la fiche", detail: "Google signale des modifications proposées ou appliquées (souvent par des internautes) à vérifier.", fix: "Ouvrir la fiche, accepter ou refuser chaque modification de Google." });
  const weight = { high: 25, medium: 10, low: 3 } as const;
  return { findings, score: Math.max(0, 100 - findings.reduce((s, f) => s + weight[f.severity], 0)), pinKm };
}

export const profileFingerprint = (clientId: string, code: ProfileCode) => `gbp-profile:${clientId}:${code}`;
export const profileOpensIncident = (f: Pick<ProfileFinding, "severity">) => f.severity !== "low";

export function profileDue(row: { lastAt: string | null; lastFailureAt: string | null }, now: Date) {
  const last = row.lastAt ? Date.parse(row.lastAt) : NaN, failure = row.lastFailureAt ? Date.parse(row.lastFailureAt) : NaN;
  if (Number.isFinite(failure) && now.getTime() - failure < PROFILE_RETRY_HOURS * 3_600_000 && (!Number.isFinite(last) || failure > last)) return false;
  return !Number.isFinite(last) || now.getTime() - last >= PROFILE_INTERVAL_DAYS * 86_400_000;
}
