// Origine d'une demande (chaîne résultat : annonce ou publication → demande → devis → signature → montant).
// Fonctions pures, sans réseau ni base. Rien n'est deviné : une demande sans indice reste « Inconnue ».
// Le formulaire du site envoie, avec la demande, ce que le navigateur a vu à l'arrivée du visiteur : identifiant de
// clic Google Ads (gclid, gbraid, wbraid), paramètres UTM, page d'arrivée, domaine du site d'où il venait et l'état de
// son consentement publicitaire. Ces champs sont facultatifs : un site qui ne les envoie pas continue de fonctionner.

export const LEAD_CHANNELS = ["google_ads", "google_business", "social", "organic", "email", "referral", "direct", "manual", "unknown"] as const;
export type LeadChannel = (typeof LEAD_CHANNELS)[number];
export const LEAD_CHANNEL_LABELS: Record<LeadChannel, string> = {
  google_ads: "Annonces Google", google_business: "Fiche Google", social: "Réseaux sociaux", organic: "Recherche naturelle",
  email: "E-mail", referral: "Autre site", direct: "Accès direct", manual: "Saisie manuelle", unknown: "Inconnue",
};
export const isLeadChannel = (value: unknown): value is LeadChannel => typeof value === "string" && (LEAD_CHANNELS as readonly string[]).includes(value);

export type AdConsent = "granted" | "denied" | "unknown";

export type LeadAttribution = {
  gclid: string | null; gbraid: string | null; wbraid: string | null;
  utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; utm_term: string | null; utm_content: string | null;
  landing_url: string | null; referrer_host: string | null; ad_consent: AdConsent;
};

export const EMPTY_ATTRIBUTION: LeadAttribution = {
  gclid: null, gbraid: null, wbraid: null, utm_source: null, utm_medium: null, utm_campaign: null, utm_term: null, utm_content: null,
  landing_url: null, referrer_host: null, ad_consent: "unknown",
};

const CLICK_ID = /^[A-Za-z0-9_-]{10,200}$/;
const text = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/[\u0000-\u001F\u007F<>"]/g, "").trim().slice(0, max) : "");
const utm = (value: unknown) => text(value, 120).toLowerCase() || null;
const clickId = (value: unknown) => { const v = text(value, 200); return CLICK_ID.test(v) ? v : null; };

function hostOf(value: unknown): string | null {
  const raw = text(value, 300);
  if (!raw) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^www\./, "");
    return /^([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(host) ? host : null;
  } catch { return null; }
}

function urlOf(value: unknown): URL | null {
  const raw = text(value, 1000);
  if (!/^https?:\/\//i.test(raw)) return null;
  try { return new URL(raw); } catch { return null; }
}

/**
 * Origine lue dans le corps du formulaire : champs à plat (gclid, utm_source…) ou objet « attribution ». À défaut de
 * champ, les paramètres de la page d'arrivée (ou de la page du formulaire) sont lus. La page d'arrivée est gardée sans
 * ses paramètres (aucune donnée personnelle ne passe par l'adresse).
 */
export function readAttribution(raw: unknown): LeadAttribution {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_ATTRIBUTION };
  const flat = raw as Record<string, unknown>;
  const nested = flat.attribution && typeof flat.attribution === "object" && !Array.isArray(flat.attribution) ? flat.attribution as Record<string, unknown> : {};
  const get = (name: string) => nested[name] ?? flat[name];
  const landing = urlOf(get("landing_url")) ?? urlOf(get("landing")) ?? urlOf(flat.page_url);
  const param = (name: string) => landing?.searchParams.get(name) ?? null;
  const consent = text(get("ad_consent"), 20).toLowerCase();
  return {
    gclid: clickId(get("gclid") ?? param("gclid")), gbraid: clickId(get("gbraid") ?? param("gbraid")), wbraid: clickId(get("wbraid") ?? param("wbraid")),
    utm_source: utm(get("utm_source") ?? param("utm_source")), utm_medium: utm(get("utm_medium") ?? param("utm_medium")),
    utm_campaign: utm(get("utm_campaign") ?? param("utm_campaign")), utm_term: utm(get("utm_term") ?? param("utm_term")),
    utm_content: utm(get("utm_content") ?? param("utm_content")),
    landing_url: landing ? `${landing.origin}${landing.pathname}`.slice(0, 500) : null,
    referrer_host: hostOf(get("referrer") ?? get("referrer_host")),
    ad_consent: consent === "granted" || consent === "denied" ? consent : "unknown",
  };
}

const SEARCH_ENGINES = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|qwant\.com|ecosia\.org|yahoo\.[a-z.]+|search\.brave\.com|lilo\.org|startpage\.com)$/;
const SOCIAL = /(^|\.)(facebook\.com|fb\.com|instagram\.com|tiktok\.com|snapchat\.com|linkedin\.com|lnkd\.in|t\.co|twitter\.com|x\.com|pinterest\.[a-z.]+|youtube\.com)$/;
const SOCIAL_SOURCES = /^(facebook|fb|instagram|ig|meta|tiktok|snapchat|snap|linkedin|twitter|x|pinterest|youtube)$/;
const GBP_MARKERS = /^(gbp|gmb|google_business|google-business|googlebusiness|google_business_profile|fiche_google|fiche-google|google_maps|maps)$/;
const PAID = /^(cpc|ppc|paid|paidsearch|paid_search|sem|ads)$/;

/**
 * Canal de la demande, par ordre de preuve : identifiant de clic Google Ads, puis UTM, puis site d'origine.
 * `ownHosts` : domaines du client (un passage interne au site n'est pas une origine).
 */
export function classifyChannel(a: LeadAttribution, source: "form" | "email" | "manual", ownHosts: readonly string[] = []): LeadChannel {
  if (source === "manual") return "manual";
  if (a.gclid || a.gbraid || a.wbraid) return "google_ads";
  const src = a.utm_source ?? "", medium = a.utm_medium ?? "", campaign = a.utm_campaign ?? "";
  if (GBP_MARKERS.test(src) || GBP_MARKERS.test(medium) || GBP_MARKERS.test(campaign)) return "google_business";
  if (src) {
    if (SOCIAL_SOURCES.test(src)) return "social";
    if (/^(email|e-mail|newsletter|mail)$/.test(medium) || /^(email|newsletter)$/.test(src)) return "email";
    if (src === "google" && PAID.test(medium)) return "google_ads";
    if (/^(google|bing)$/.test(src) && medium === "organic") return "organic";
  }
  const own = new Set(ownHosts.map((h) => h.toLowerCase().replace(/^www\./, "")));
  const ref = a.referrer_host && !own.has(a.referrer_host) ? a.referrer_host : null;
  if (ref) {
    if (/^(maps\.google\.[a-z.]+|business\.google\.com)$/.test(ref)) return "google_business";
    if (SEARCH_ENGINES.test(ref)) return "organic";
    if (SOCIAL.test(ref)) return "social";
    if (/(^|\.)(mail\.google\.com|outlook\.(live|office)\.com|mail\.yahoo\.com)$/.test(ref)) return "email";
    return "referral";
  }
  if (src) return "referral";
  if (source === "email") return "email";
  // Formulaire du site sans aucun indice : accès direct seulement si le site a bien envoyé son relevé d'origine.
  return a.landing_url ? "direct" : "unknown";
}

// --- Résultat d'une demande : devis, signature, montant ------------------------------------------------------------

export type LeadOutcomeInput = { stage: "quote" | "won" | "lost"; amount: number | null };

/** Montant en euros saisi à la main (« 1 250,50 », « 1250.5 ») ; null si vide ; erreur si illisible ou hors bornes. */
export function parseAmount(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, value: null };
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  const cleaned = raw.replace(/[\s €]/g, "").replace(",", ".");
  if (!cleaned) return { ok: true, value: null };
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return { ok: false };
  const amount = Number(cleaned);
  return amount >= 0 && amount <= 10_000_000 ? { ok: true, value: Math.round(amount * 100) / 100 } : { ok: false };
}

// --- Bilan par canal -----------------------------------------------------------------------------------------------

export type ChannelLead = { channel: string | null; state: string; won_amount_eur: number | string | null; quote_sent_at?: string | null };
export type ChannelResult = { channel: LeadChannel; leads: number; quotes: number; won: number; revenue: number; spend: number | null; costPerLead: number | null; costPerWon: number | null };

const num = (v: unknown) => { const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN; return Number.isFinite(n) ? n : 0; };

/**
 * Demandes, devis, signatures et chiffre d'affaires par canal ; coût par demande et par client gagné quand la dépense
 * du canal est connue (Google Ads uniquement aujourd'hui). Les indésirables ne comptent pas.
 */
export function resultsByChannel(leads: readonly ChannelLead[], spend: Partial<Record<LeadChannel, number>> = {}): ChannelResult[] {
  const rows = new Map<LeadChannel, ChannelResult>();
  const row = (channel: LeadChannel) => {
    let r = rows.get(channel);
    if (!r) { r = { channel, leads: 0, quotes: 0, won: 0, revenue: 0, spend: spend[channel] ?? null, costPerLead: null, costPerWon: null }; rows.set(channel, r); }
    return r;
  };
  for (const lead of leads) {
    if (lead.state === "spam") continue;
    const r = row(isLeadChannel(lead.channel) ? lead.channel : "unknown");
    r.leads++;
    if (lead.quote_sent_at || lead.state === "won") r.quotes++;
    if (lead.state === "won") { r.won++; r.revenue += num(lead.won_amount_eur); }
  }
  for (const [channel, value] of Object.entries(spend) as [LeadChannel, number][]) if (value > 0) row(channel);
  const round = (n: number) => Math.round(n * 100) / 100;
  return [...rows.values()].map((r) => ({
    ...r, revenue: round(r.revenue),
    costPerLead: r.spend !== null && r.leads > 0 ? round(r.spend / r.leads) : null,
    costPerWon: r.spend !== null && r.won > 0 ? round(r.spend / r.won) : null,
  })).sort((a, b) => b.leads - a.leads || (b.spend ?? 0) - (a.spend ?? 0));
}
