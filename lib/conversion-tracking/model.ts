// Agent Mesure des conversions : vérifie chaque jour que ce que le client paie en publicité est bien mesuré. Règles PURES,
// sans import ni IA : balises relevées sur le site (Google Ads, Google Analytics 4, Tag Manager, mode de consentement),
// réglages du compte Google Ads (identifiant de suivi, actions de conversion), conversions Google Ads sur 30 jours et
// demandes reçues par CODE-V OS sur la même période. Un contrôle qui n'a pas pu tourner est « non vérifié », jamais
// « conforme », et ne ferme aucun incident.

export type TrackingSeverity = "high" | "medium" | "low";
export type TrackingFinding = { code: TrackingCode; severity: TrackingSeverity; title: string; detail: string; fix: string };
export type TrackingCheck = { key: "site" | "ads_tag" | "ads_account" | "ads_results" | "click_id" | "offline_import" | "ga4"; label: string; state: "ok" | "issue" | "unverified"; detail: string };

export const TRACKING_CODES = [
  "ads_tag_missing", "ads_tag_foreign", "ads_no_conversion_action", "ads_zero_conversions", "click_id_not_captured",
  "offline_import_off", "leads_not_received", "ga4_tag_missing", "ga4_not_linked",
] as const;
export type TrackingCode = typeof TRACKING_CODES[number];

/** Contrôle à qui chaque constat appartient : un contrôle « non vérifié » ne résout jamais l'incident correspondant. */
export const CHECK_OF: Record<TrackingCode, TrackingCheck["key"]> = {
  ads_tag_missing: "ads_tag", ads_tag_foreign: "ads_tag", ads_no_conversion_action: "ads_account", ads_zero_conversions: "ads_results",
  click_id_not_captured: "click_id", offline_import_off: "offline_import", leads_not_received: "ads_results", ga4_tag_missing: "ga4", ga4_not_linked: "ga4",
};

export const TRACKING_INTERVAL_HOURS = 24;
export const TRACKING_RETRY_HOURS = 6;
export const MAX_SCRIPTS = 20;
/** Seuils sous lesquels l'absence de conversion n'est pas significative. */
export const MIN_CLICKS = 30;
export const MIN_LEADS = 3;

export type SiteTags = { ads: string[]; ga4: string[]; gtm: string[]; consentDefaultDenied: boolean; clickIdCapture: boolean };

const uniq = (values: string[]) => [...new Set(values)].sort();

/** Balises d'une page ou d'un script : AW-123456789, G-XXXXXXX, GTM-XXXXXX, consentement refusé par défaut, lecture du gclid. */
export function readTags(text: string): SiteTags {
  const ads = [...text.matchAll(/\bAW-(\d{8,12})\b/g)].map((m) => m[1]);
  const ga4 = [...text.matchAll(/\bG-([A-Z0-9]{6,12})\b/g)].map((m) => `G-${m[1]}`);
  const gtm = [...text.matchAll(/\bGTM-([A-Z0-9]{4,10})\b/g)].map((m) => `GTM-${m[1]}`);
  const consentDefaultDenied = /consent['"]?\s*,\s*['"]default['"][\s\S]{0,400}?ad_storage['"]?\s*:\s*['"]denied/.test(text);
  const clickIdCapture = /\b(gclid|gbraid|wbraid)\b/.test(text);
  return { ads: uniq(ads), ga4: uniq(ga4), gtm: uniq(gtm), consentDefaultDenied, clickIdCapture };
}

export function mergeTags(list: SiteTags[]): SiteTags {
  return {
    ads: uniq(list.flatMap((t) => t.ads)), ga4: uniq(list.flatMap((t) => t.ga4)), gtm: uniq(list.flatMap((t) => t.gtm)),
    consentDefaultDenied: list.some((t) => t.consentDefaultDenied), clickIdCapture: list.some((t) => t.clickIdCapture),
  };
}

/** Scripts à lire : ceux du même site (bundles Next.js, tag manager maison), dans l'ordre de la page, bornés. */
export function scriptSources(html: string, pageUrl: string, max = MAX_SCRIPTS): string[] {
  let base: URL;
  try { base = new URL(pageUrl); } catch { return []; }
  const out: string[] = [];
  for (const match of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const url = new URL(match[1].replace(/&amp;/g, "&"), base);
      if (url.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
      if (!out.includes(url.toString())) out.push(url.toString());
    } catch { /* source illisible ignorée */ }
    if (out.length >= max) break;
  }
  return out;
}

export type TrackingInput = {
  site: { url: string; reachable: boolean; tags: SiteTags | null };
  /** null = Google Ads non relié au client. */
  ads: null | {
    readable: boolean;
    trackingId: string | null; crossAccountId: string | null;
    enabledActions: number | null;
    clicks30: number | null; conversions30: number | null;
  };
  leads: { readable: boolean; settings: boolean; received30: number; withClickId30: number; qualified30: number; importEnabled: boolean };
  ga4: { propertyLinked: boolean };
};

export type TrackingResult = { checks: TrackingCheck[]; findings: TrackingFinding[]; score: number };

const n = (v: number) => new Intl.NumberFormat("fr-FR").format(v);

export function evaluateTracking(input: TrackingInput): TrackingResult {
  const checks: TrackingCheck[] = [];
  const findings: TrackingFinding[] = [];
  const add = (f: TrackingFinding) => findings.push(f);
  const tags = input.site.reachable ? input.site.tags : null;
  const ads = input.ads;

  checks.push(tags ? { key: "site", label: "Lecture du site", state: "ok", detail: `${input.site.url} lu.` }
    : { key: "site", label: "Lecture du site", state: "unverified", detail: `${input.site.url} injoignable : balises non vérifiées.` });

  // Balise Google Ads du site : présente, et du bon compte (le compte du client ou son compte administrateur multicompte).
  if (ads && tags) {
    const known = [ads.trackingId, ads.crossAccountId].filter((v): v is string => Boolean(v));
    if (!tags.ads.length) {
      checks.push({ key: "ads_tag", label: "Balise Google Ads", state: "issue", detail: tags.gtm.length ? `Aucune balise AW- trouvée dans la page ni dans ${tags.gtm.join(", ")}.` : "Aucune balise AW- trouvée sur le site." });
      add({ code: "ads_tag_missing", severity: "high", title: "Balise Google Ads absente du site",
        detail: "Le site ne charge aucune balise Google Ads : aucun appel ni formulaire ne peut être compté comme conversion, et Google enchérit à l'aveugle.",
        fix: `Ajouter la balise AW-${ads.trackingId ?? "du compte"} et les événements de conversion (appel, formulaire) sur le site.` });
    } else if (known.length && !tags.ads.some((id) => known.includes(id))) {
      checks.push({ key: "ads_tag", label: "Balise Google Ads", state: "issue", detail: `Le site envoie à ${tags.ads.map((id) => `AW-${id}`).join(", ")} ; le compte attend AW-${known.join(" ou AW-")}.` });
      add({ code: "ads_tag_foreign", severity: "high", title: "Le site envoie ses conversions à un autre compte Google Ads",
        detail: `Balise trouvée : ${tags.ads.map((id) => `AW-${id}`).join(", ")}. Identifiant de suivi du compte du client : AW-${known.join(" ou AW-")}. Les conversions ne remontent pas dans ses campagnes.`,
        fix: `Remplacer la balise du site par AW-${known[0]} et recréer les événements de conversion avec les libellés de ce compte.` });
    } else checks.push({ key: "ads_tag", label: "Balise Google Ads", state: known.length ? "ok" : "unverified", detail: `Balise ${tags.ads.map((id) => `AW-${id}`).join(", ")} trouvée${known.length ? " et reliée au compte." : " ; identifiant du compte non lu."}` });
  } else if (ads) checks.push({ key: "ads_tag", label: "Balise Google Ads", state: "unverified", detail: "Site non lu." });

  // Compte Google Ads : au moins une action de conversion active (sauf suivi porté par un compte administrateur).
  if (ads && ads.readable && ads.enabledActions !== null) {
    if (ads.enabledActions === 0 && !ads.crossAccountId) {
      checks.push({ key: "ads_account", label: "Actions de conversion", state: "issue", detail: "Aucune action de conversion active dans le compte." });
      add({ code: "ads_no_conversion_action", severity: "high", title: "Aucune action de conversion active dans Google Ads",
        detail: "Le compte ne compte rien comme conversion : les campagnes optimisent les clics, pas les demandes.",
        fix: "Créer les actions « Appel » et « Formulaire envoyé » (ou utiliser le bouton « Créer les actions de conversion » de la page Campagnes)." });
    } else checks.push({ key: "ads_account", label: "Actions de conversion", state: "ok", detail: ads.crossAccountId ? "Suivi porté par le compte administrateur (multicompte)." : `${ads.enabledActions} action(s) active(s).` });
  } else if (ads) checks.push({ key: "ads_account", label: "Actions de conversion", state: "unverified", detail: "Compte Google Ads non lu." });

  // Résultats : de vraies demandes arrivent mais Google Ads ne compte rien (ou aucune demande n'arrive malgré les clics).
  const adsKnown = ads && ads.readable && ads.clicks30 !== null && ads.conversions30 !== null;
  if (adsKnown && input.leads.readable) {
    const clicks = ads!.clicks30!, conversions = ads!.conversions30!;
    if (clicks >= MIN_CLICKS && conversions === 0 && input.leads.received30 >= MIN_LEADS) {
      checks.push({ key: "ads_results", label: "Conversions comptées", state: "issue", detail: `${n(clicks)} clics, 0 conversion, ${n(input.leads.received30)} demandes reçues (30 jours).` });
      add({ code: "ads_zero_conversions", severity: "high", title: "Google Ads compte 0 conversion alors que des demandes arrivent",
        detail: `30 derniers jours : ${n(clicks)} clics payants, 0 conversion dans Google Ads, ${n(input.leads.received30)} demandes reçues par CODE-V OS.${tags?.consentDefaultDenied ? " Le site refuse le suivi publicitaire par défaut tant que le visiteur n'a pas accepté les cookies (mode de consentement de base probable)." : ""}`,
        fix: tags?.consentDefaultDenied ? "Passer le site en mode de consentement avancé (signaux sans cookie) et vérifier les événements de conversion." : "Vérifier que les événements de conversion (appel, formulaire) se déclenchent sur le site, puis activer l'import des demandes dans Google Ads." });
    } else if (clicks >= 50 && input.leads.settings && input.leads.received30 === 0) {
      checks.push({ key: "ads_results", label: "Conversions comptées", state: "issue", detail: `${n(clicks)} clics, aucune demande reçue par CODE-V OS (30 jours).` });
      add({ code: "leads_not_received", severity: "medium", title: "Aucune demande de devis ne remonte à CODE-V OS",
        detail: `${n(clicks)} clics payants en 30 jours et aucune demande reçue par l'Agent Leads : le formulaire du site n'est probablement pas relié.`,
        fix: "Relier le formulaire du site à CODE-V OS (Demandes de devis → réglages du client → code du formulaire)." });
    } else checks.push({ key: "ads_results", label: "Conversions comptées", state: "ok", detail: `${n(clicks)} clics, ${n(conversions)} conversions, ${n(input.leads.received30)} demandes (30 jours).` });
  } else if (ads) checks.push({ key: "ads_results", label: "Conversions comptées", state: "unverified", detail: "Statistiques Google Ads ou demandes non lues." });

  // Identifiant de clic : sans gclid / gbraid / wbraid, une demande ne peut pas être rattachée au clic qui l'a amenée.
  if (adsKnown && input.leads.readable && ads!.clicks30! >= MIN_CLICKS && input.leads.received30 >= MIN_LEADS) {
    if (input.leads.withClickId30 === 0) {
      checks.push({ key: "click_id", label: "Identifiant de clic", state: "issue", detail: `0 demande sur ${n(input.leads.received30)} avec un identifiant de clic.` });
      add({ code: "click_id_not_captured", severity: "medium", title: "Les demandes n'emportent pas l'identifiant du clic Google Ads",
        detail: `Aucune des ${n(input.leads.received30)} demandes des 30 derniers jours ne porte de gclid : elles ne peuvent pas être renvoyées à Google Ads comme conversions.${tags && !tags.clickIdCapture ? " Le code du site ne lit pas le gclid." : ""}`,
        fix: "Conserver le gclid à l'arrivée sur le site (paramètre d'URL) et l'envoyer avec le formulaire à CODE-V OS." });
    } else checks.push({ key: "click_id", label: "Identifiant de clic", state: "ok", detail: `${n(input.leads.withClickId30)} demande(s) avec identifiant de clic.` });
  }

  // Import des demandes qualifiées dans Google Ads (conversions hors ligne).
  if (ads && input.leads.readable && input.leads.settings) {
    if (input.leads.qualified30 > 0 && !input.leads.importEnabled) {
      checks.push({ key: "offline_import", label: "Import des demandes", state: "issue", detail: `${n(input.leads.qualified30)} demande(s) qualifiée(s), import vers Google Ads coupé.` });
      add({ code: "offline_import_off", severity: "medium", title: "Les demandes qualifiées ne sont pas renvoyées à Google Ads",
        detail: `${n(input.leads.qualified30)} demande(s) qualifiée(s) sur 30 jours restent invisibles pour les enchères de Google Ads.`,
        fix: "Activer « Envoyer les demandes à Google Ads » dans Demandes de devis → réglages du client (actions d'import créées en un clic)." });
    } else checks.push({ key: "offline_import", label: "Import des demandes", state: "ok", detail: input.leads.importEnabled ? "Import activé." : "Aucune demande qualifiée à importer." });
  }

  // Google Analytics 4 : balise sur le site, et propriété choisie dans CODE-V OS pour que les agents la lisent.
  if (tags) {
    if (!tags.ga4.length) {
      checks.push({ key: "ga4", label: "Google Analytics 4", state: "issue", detail: "Aucune balise G- trouvée." });
      add({ code: "ga4_tag_missing", severity: "medium", title: "Google Analytics 4 absent du site",
        detail: "Sans GA4, ni l'Agent SEO ni l'Agent Google Ads ne voient le comportement des visiteurs.",
        fix: "Créer une propriété GA4 pour le site et ajouter sa balise (ou la déclarer dans Tag Manager)." });
    } else if (!input.ga4.propertyLinked) {
      checks.push({ key: "ga4", label: "Google Analytics 4", state: "issue", detail: `${tags.ga4.join(", ")} sur le site, aucune propriété choisie dans CODE-V OS.` });
      add({ code: "ga4_not_linked", severity: "low", title: "Google Analytics 4 non relié à CODE-V OS",
        detail: `Le site envoie ses visites à ${tags.ga4.join(", ")}, mais aucune propriété GA4 n'est choisie pour ce client : les agents ne lisent pas ces données.`,
        fix: "Choisir la propriété GA4 du client dans Connexions → Google Analytics." });
    } else checks.push({ key: "ga4", label: "Google Analytics 4", state: "ok", detail: `${tags.ga4.join(", ")} sur le site, propriété reliée.` });
  }

  const weight = { high: 25, medium: 10, low: 3 } as const;
  const score = Math.max(0, 100 - findings.reduce((sum, f) => sum + weight[f.severity], 0));
  return { checks, findings, score };
}

export const trackingFingerprint = (clientId: string, code: TrackingCode) => `conversion-tracking:${clientId}:${code}`;
export const opensIncident = (finding: Pick<TrackingFinding, "severity">) => finding.severity !== "low";

/** Client dû : jamais contrôlé, contrôlé il y a plus de 24 h, sauf échec il y a moins de 6 h. */
export function trackingDue(row: { lastCheckAt: string | null; lastFailureAt: string | null }, now: Date) {
  const last = row.lastCheckAt ? Date.parse(row.lastCheckAt) : NaN;
  const failure = row.lastFailureAt ? Date.parse(row.lastFailureAt) : NaN;
  if (Number.isFinite(failure) && now.getTime() - failure < TRACKING_RETRY_HOURS * 3_600_000 && (!Number.isFinite(last) || failure > last)) return false;
  return !Number.isFinite(last) || now.getTime() - last >= TRACKING_INTERVAL_HOURS * 3_600_000;
}
