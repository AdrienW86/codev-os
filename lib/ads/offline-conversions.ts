// Import des conversions hors ligne dans Google Ads (fonctions pures, sans réseau ni base).
// Une demande qualifiée par l'Agent Leads, puis une signature (avec son montant), sont renvoyées à Google Ads comme
// conversions du clic qui les a amenées : les enchères apprennent sur de vraies demandes, pas sur des clics.
// Règles : uniquement pour un visiteur qui a accepté les cookies publicitaires sur le site (ad_consent « granted ») ;
// identifiant de clic (gclid, gbraid ou wbraid) si le site l'a transmis, sinon e-mail et téléphone hachés (SHA-256,
// « conversions avancées pour les leads ») ; jamais de nom, d'adresse ni de message ; une conversion par demande et
// par type (orderId), donc jamais comptée deux fois même après une nouvelle tentative.
import { createHash } from "node:crypto";

export const CONVERSION_KINDS = ["lead", "won"] as const;
export type ConversionKind = (typeof CONVERSION_KINDS)[number];

/** Modèles figés des actions d'import créées dans le compte Google Ads (aucune donnée d'IA ni du navigateur). */
export const IMPORT_ACTION_TEMPLATES = [
  { kind: "lead", name: "Demande qualifiée (CODE-V OS)", category: "QUALIFIED_LEAD" },
  { kind: "won", name: "Client signé (CODE-V OS)", category: "CONVERTED_LEAD" },
] as const;

export function importActionCreate(template: (typeof IMPORT_ACTION_TEMPLATES)[number]) {
  return {
    name: template.name, type: "UPLOAD_CLICKS", category: template.category, status: "ENABLED",
    countingType: "ONE_PER_CLICK", primaryForGoal: true, clickThroughLookbackWindowDays: 90,
    valueSettings: template.kind === "won" ? { defaultValue: 1, alwaysUseDefaultValue: false, defaultCurrencyCode: "EUR" } : { defaultValue: 1, alwaysUseDefaultValue: true },
  };
}

export const ACTION_RESOURCE = /^customers\/(\d{10})\/conversionActions\/(\d+)$/;
/** Google n'accepte une conversion que si le clic date de moins de 90 jours. */
export const MAX_CLICK_AGE_DAYS = 90;
export const MAX_ATTEMPTS = 5;
export const RETRY_HOURS = 6;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** E-mail normalisé selon Google : minuscules, sans espaces ; points retirés avant @ pour gmail.com et googlemail.com. */
export function normalizeEmailForAds(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  const match = email.match(/^([^\s@]+)@([^\s@]+\.[a-z]{2,})$/);
  if (!match) return null;
  const [, local, domain] = match;
  return /^(gmail|googlemail)\.com$/.test(domain) ? `${local.replace(/\./g, "")}@${domain}` : email;
}

/** Téléphone au format E.164 (« 06 12 34 56 78 » → « +33612345678 ») ; un numéro sans indicatif est français. */
export function phoneE164(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let digits = value.replace(/[^\d+]/g, "");
  if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;
  if (!digits.startsWith("+")) {
    if (/^0[1-9]\d{8}$/.test(digits)) digits = `+33${digits.slice(1)}`;
    else return null;
  }
  return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/** Date au format attendu par Google Ads (« 2026-12-04 15:32:10+01:00 »), à l'heure de Paris. */
export function adsDateTime(at: Date, timeZone = "Europe/Paris"): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  }).formatToParts(at).map((p) => [p.type, p.value]));
  const offset = (parts.timeZoneName ?? "GMT").replace("GMT", "") || "+00:00";
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}

export type ConversionLead = {
  id: string; state: string; received_at: string; won_at: string | null; won_amount_eur: number | string | null;
  contact_email: string | null; contact_phone: string | null; gclid: string | null; gbraid: string | null; wbraid: string | null; ad_consent: string | null;
};

export type BuiltConversion =
  | { ok: true; conversion: Record<string, unknown>; event: Record<string, unknown>; matchedBy: "click_id" | "user_data" }
  | { ok: false; reason: string };

/** Conversion prête à envoyer, ou la raison pour laquelle cette demande ne part pas (jamais d'envoi « au cas où »). */
export function buildClickConversion(input: { lead: ConversionLead; kind: ConversionKind; action: string; now: Date }): BuiltConversion {
  const { lead, kind, action } = input;
  if (!ACTION_RESOURCE.test(action)) return { ok: false, reason: "action_missing" };
  if (lead.state === "spam") return { ok: false, reason: "spam" };
  if (lead.ad_consent !== "granted") return { ok: false, reason: "no_ad_consent" };
  const at = kind === "won" ? lead.won_at : lead.received_at;
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime())) return { ok: false, reason: "no_date" };
  if (when.getTime() > input.now.getTime() + 60_000) return { ok: false, reason: "future_date" };
  if (input.now.getTime() - Date.parse(lead.received_at) > MAX_CLICK_AGE_DAYS * 86_400_000) return { ok: false, reason: "click_too_old" };
  const value = kind === "won" ? Number(lead.won_amount_eur) : null;
  if (kind === "won" && (lead.state !== "won" || !Number.isFinite(value) || (value as number) <= 0)) return { ok: false, reason: "no_amount" };
  const clickId = lead.gclid ? { gclid: lead.gclid } : lead.gbraid ? { gbraid: lead.gbraid } : lead.wbraid ? { wbraid: lead.wbraid } : null;
  const email = normalizeEmailForAds(lead.contact_email), phone = phoneE164(lead.contact_phone);
  const userIdentifiers = [
    ...(email ? [{ hashedEmail: sha256(email), userIdentifierSource: "FIRST_PARTY" }] : []),
    ...(phone ? [{ hashedPhoneNumber: sha256(phone), userIdentifierSource: "FIRST_PARTY" }] : []),
  ];
  if (!clickId && !userIdentifiers.length) return { ok: false, reason: "no_identifier" };
  const hashedEmail = email ? sha256(email) : null, hashedPhone = phone ? sha256(phone) : null;
  return {
    ok: true, matchedBy: clickId ? "click_id" : "user_data",
    // Événement Data Manager API (events:ingest) : même contenu que la conversion Google Ads ci-dessous.
    event: {
      transactionId: `${lead.id}:${kind}`, eventTimestamp: when.toISOString(), eventSource: "WEB",
      ...(value ? { conversionValue: value, currency: "EUR" } : {}),
      ...(clickId ? { adIdentifiers: clickId } : {}),
      ...(hashedEmail || hashedPhone ? { userData: { userIdentifiers: [
        ...(hashedEmail ? [{ emailAddress: hashedEmail }] : []),
        ...(hashedPhone ? [{ phoneNumber: hashedPhone }] : []),
      ] } } : {}),
      consent: { adUserData: "CONSENT_GRANTED" },
    },
    conversion: {
      conversionAction: action, conversionDateTime: adsDateTime(when), orderId: `${lead.id}:${kind}`,
      ...(value ? { conversionValue: value, currencyCode: "EUR" } : {}),
      ...(clickId ?? {}), ...(userIdentifiers.length ? { userIdentifiers } : {}),
      consent: { adUserData: "GRANTED" },
    },
  };
}

/**
 * Requête Data Manager API pour une conversion : Google impose cette API aux nouvelles intégrations d'import de clics
 * (ConversionUploadService refusé depuis le 15 juin 2026). Le compte « operating » est le propriétaire de l'action ;
 * le compte administrateur, s'il y en a un, sert de compte de connexion.
 */
export function dataManagerRequest(input: { event: Record<string, unknown>; action: string; manager: string | null }) {
  const match = input.action.match(ACTION_RESOURCE);
  if (!match) return null;
  const [, owner, actionId] = match;
  return {
    destinations: [{
      operatingAccount: { accountType: "GOOGLE_ADS", accountId: owner },
      ...(input.manager && input.manager !== owner ? { loginAccount: { accountType: "GOOGLE_ADS", accountId: input.manager } } : {}),
      productDestinationId: actionId,
    }],
    encoding: "HEX", events: [input.event], validateOnly: false,
  };
}

/** Accès Data Manager absent (API non activée, jeton sans le scope datamanager) : on attend sans consommer d'essai. */
export const DATA_MANAGER_ACCESS_CODES = new Set(["PERMISSION_DENIED", "UNAUTHENTICATED", "SERVICE_DISABLED", "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "missing_scope", "unauthorized"]);
export const DATA_MANAGER_ACCESS_MISSING = "datamanager_access_missing";

/** Erreur de la réponse (partialFailureError, un seul envoi par appel) → code court, sans aucune donnée du prospect. */
export function uploadErrorCode(response: unknown): string | null {
  const failure = response && typeof response === "object" ? (response as { partialFailureError?: { message?: unknown; details?: unknown } }).partialFailureError : null;
  if (!failure) return null;
  const details = JSON.stringify(failure.details ?? "");
  const code = details.match(/"(conversionUploadError|conversionActionError|collectionSizeError|authorizationError|requestError)"\s*:\s*"([A-Z_]+)"/);
  if (code) return code[2].slice(0, 80);
  return (typeof failure.message === "string" ? failure.message : "upload_failed").replace(/[^\w .:-]/g, "").slice(0, 120) || "upload_failed";
}

/** Erreurs définitives : inutile de réessayer (clic introuvable, trop ancien, déjà importé…). */
export const PERMANENT_UPLOAD_ERRORS = new Set([
  "EXPIRED_EVENT", "CLICK_NOT_FOUND", "UNPARSEABLE_GCLID", "CONVERSION_PRECEDES_EVENT", "INVALID_CONVERSION_ACTION",
  "CLICK_CONVERSION_ALREADY_EXISTS", "DUPLICATE_CLICK_CONVERSION_IN_REQUEST", "CUSTOMER_NOT_ACCEPTED_CUSTOMER_DATA_TERMS",
  "UNAUTHORIZED_CUSTOMER", "INVALID_CUSTOMER_FOR_CLICK", "CONVERSION_TRACKING_NOT_ENABLED_AT_IMPRESSION_TIME",
  "EXTERNAL_ATTRIBUTION_DATA_SET_FOR_NON_EXTERNALLY_ATTRIBUTED_CONVERSION_ACTION", "GBRAID_WBRAID_BOTH_SET", "ORDER_ID_ALREADY_IN_USE",
]);
/** « Déjà importée » vaut succès : la conversion est bien chez Google. */
export const ALREADY_UPLOADED = new Set(["CLICK_CONVERSION_ALREADY_EXISTS", "ORDER_ID_ALREADY_IN_USE"]);
/** « Trop récent » : Google ne connaît pas encore le clic (quelques heures) ; on réessaie plus tard sans compter l'essai. */
export const RETRY_LATER = new Set(["TOO_RECENT_EVENT", "TOO_RECENT_CONVERSION_ACTION"]);

export const UPLOAD_REASON_LABELS: Record<string, string> = {
  no_ad_consent: "Cookies publicitaires refusés ou non choisis sur le site",
  no_identifier: "Ni identifiant de clic, ni e-mail ou téléphone exploitable",
  click_too_old: "Demande de plus de 90 jours",
  no_amount: "Signature sans montant",
  action_missing: "Action de conversion non créée",
  spam: "Indésirable",
  CLICK_NOT_FOUND: "Clic inconnu de Google Ads (visiteur venu d'ailleurs)",
  EXPIRED_EVENT: "Clic de plus de 90 jours",
  CUSTOMER_NOT_ACCEPTED_CUSTOMER_DATA_TERMS: "Conditions des données client à accepter dans Google Ads",
  datamanager_access_missing: "Accès Data Manager API à donner (API à activer et jeton avec le scope datamanager)",
};
