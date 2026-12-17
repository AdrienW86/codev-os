// Agent Mise en route : pour chaque client, la liste des éléments dont ses services ont besoin pour travailler seuls
// (fiche client, fiche Google, sources de données, comptes sociaux, formulaire de devis, logo, facturation).
// Règles PURES, sans import ni IA. Une étape n'est demandée que si un service actif du client en dépend.

export type OnboardingFacts = {
  createdAt: string | null;
  /** Services actifs (client_services.service_key, lifecycle = active). */
  services: readonly string[];
  website: string | null; phone: string | null; email: string | null; activity: string | null; area: string | null;
  gbp: boolean; searchConsole: boolean; ga4: boolean; ads: boolean;
  facebook: boolean; instagram: boolean; driveFolder: boolean;
  /** null : aucun réglage Leads pour ce client. */
  leadsEnabled: boolean | null; leads60d: number;
  visualEnabled: boolean; logo: boolean;
  monthlyFee: number; qontoSynced: boolean; qontoLinked: boolean;
};

export type OnboardingStepKey =
  | "website" | "contact" | "trade" | "gbp" | "search_console" | "ga4" | "ads" | "social_accounts" | "drive" | "lead_form" | "logo" | "billing_link";
export type OnboardingStep = {
  key: OnboardingStepKey; label: string; done: boolean;
  /** Bloquant : sans cette étape, un service payé par le client ne peut pas tourner. */
  blocking: boolean;
  why: string; fix: string; href: string;
};

export const ONBOARDING_KEYS: readonly OnboardingStepKey[] = ["website", "contact", "trade", "gbp", "search_console", "ga4", "ads", "social_accounts", "drive", "lead_form", "logo", "billing_link"];
/** Un client est « en mise en route » pendant 90 jours : toutes ses étapes manquantes ouvrent un incident. Ensuite, seules les bloquantes. */
export const NEW_CLIENT_DAYS = 90;
const START_HOUR = 8;

const filled = (v: string | null) => Boolean(v && v.trim());

export function onboardingSteps(clientId: string, f: OnboardingFacts): OnboardingStep[] {
  const has = (key: string) => f.services.includes(key);
  const base = `/clients/${clientId}`;
  const site = has("website") || has("maintenance"), seo = has("seo"), ads = has("google-ads"), social = has("social");
  const steps: OnboardingStep[] = [];
  const add = (s: Omit<OnboardingStep, "done"> & { done: boolean }, needed: boolean) => { if (needed) steps.push(s); };
  // Le Chef de projet signale déjà l'adresse du site manquante quand Site web / Maintenance est souscrit : ici, non bloquant dans ce cas.
  add({ key: "website", label: "Adresse du site sur la fiche client", done: filled(f.website), blocking: (seo || ads) && !site,
    why: "Sans elle, ni l'Agent SEO, ni la mesure des conversions, ni l'optimisation des pages ne savent quel site lire.", fix: "Renseigner l'adresse du site.", href: `${base}?tab=information` }, site || seo || ads);
  add({ key: "contact", label: "Téléphone et e-mail du client", done: filled(f.phone) && filled(f.email), blocking: false,
    why: "Le téléphone sert de référence aux contrôles de la fiche Google et des annuaires ; l'e-mail reçoit le bilan mensuel.", fix: "Renseigner le téléphone et l'e-mail sur la fiche client.", href: `${base}?tab=information` }, true);
  add({ key: "trade", label: "Métier et zone d'intervention", done: filled(f.activity) && filled(f.area), blocking: false,
    why: "La veille concurrence, la carte des positions et les textes partent du métier et de la ville.", fix: "Renseigner le métier et la zone sur la fiche client.", href: `${base}?tab=information` }, seo || social || ads);
  add({ key: "gbp", label: "Fiche Google reliée", done: f.gbp, blocking: false,
    why: "Avis Google, audit de la fiche, annuaires et publications Google en dépendent.", fix: "Connecter la fiche Google Business Profile du client dans Publications.", href: `${base}?tab=publications` }, seo || social);
  add({ key: "search_console", label: "Search Console reliée", done: f.searchConsole, blocking: seo,
    why: "C'est la source des positions, clics et pages de l'Agent SEO.", fix: "Choisir la propriété Search Console du client.", href: `${base}?tab=agents` }, seo || site);
  add({ key: "ga4", label: "Google Analytics 4 relié", done: f.ga4, blocking: false,
    why: "Sessions, canaux et événements clés pour l'Agent SEO et l'Agent Google Ads.", fix: "Choisir la propriété GA4 du client.", href: `${base}?tab=agents` }, seo || ads);
  add({ key: "ads", label: "Compte Google Ads relié", done: f.ads, blocking: ads,
    why: "Sans compte relié, l'Agent Google Ads ne voit ni dépenses ni conversions.", fix: "Relier le compte Google Ads du client.", href: `${base}?tab=ads` }, ads);
  add({ key: "social_accounts", label: "Page Facebook ou compte Instagram connecté", done: f.facebook || f.instagram, blocking: social,
    why: "Sans compte connecté, aucune publication ne peut partir.", fix: "Connecter la Page Facebook et le compte Instagram du client dans Publications.", href: `${base}?tab=publications` }, social);
  add({ key: "drive", label: "Dossier photos Google Drive", done: f.driveFolder, blocking: false,
    why: "Les publications utilisent les vraies photos du client déposées dans ce dossier.", fix: "Indiquer le dossier Drive des photos du client.", href: `${base}?tab=media` }, social);
  add({ key: "lead_form", label: "Formulaire de devis relié", done: f.leadsEnabled === true && f.leads60d > 0, blocking: false,
    why: f.leadsEnabled === true ? "Réglage actif mais aucune demande reçue en 60 jours : le formulaire du site n'envoie sans doute rien." : "Les demandes du site n'arrivent pas dans CODE-V OS (réponse, suivi, conversions Ads).",
    fix: f.leadsEnabled === true ? "Vérifier que le formulaire du site envoie bien vers CODE-V OS." : "Activer l'Agent Leads et coller le formulaire sur le site.", href: `/leads?client=${clientId}` }, site || ads);
  add({ key: "logo", label: "Logo et couleurs pour les visuels", done: f.logo, blocking: false,
    why: "Les visuels sont générés avec le logo et les couleurs réelles du client.", fix: "Déposer le logo et choisir les couleurs dans Visuels.", href: `${base}?tab=media` }, f.visualEnabled);
  add({ key: "billing_link", label: "Client relié dans Qonto", done: f.qontoLinked, blocking: false,
    why: "Le suivi de facturation ne voit les factures que des clients reliés.", fix: "Relier ce client à son client Qonto dans Finance.", href: "/finance" }, f.monthlyFee > 0 && f.qontoSynced);
  return steps;
}

export function onboardingProgress(steps: readonly OnboardingStep[]) {
  const done = steps.filter((s) => s.done).length;
  return { done, total: steps.length, percent: steps.length ? Math.round((done / steps.length) * 100) : 100 };
}

export const isNewClient = (createdAt: string | null, now: Date) => {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(t) && now.getTime() - t <= NEW_CLIENT_DAYS * 86_400_000;
};

/** Étapes qui ouvrent un incident : toutes pour un nouveau client, seulement les bloquantes ensuite. */
export const opensIncident = (step: OnboardingStep, newClient: boolean) => !step.done && (step.blocking || newClient);

export const onboardingFingerprint = (clientId: string, key: OnboardingStepKey) => `onboarding:${clientId}:${key}`;

const parisDay = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
const parisHour = (date: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", hourCycle: "h23" }).format(date));

/** Une fois par jour (heure de Paris), à partir de 8 h. */
export function onboardingDue(now: Date, lastAt: string | null) {
  if (parisHour(now) < START_HOUR) return false;
  return !lastAt || parisDay(new Date(lastAt)) !== parisDay(now);
}
