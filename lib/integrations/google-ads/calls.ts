// Appels venus de Google Ads : lecture des lignes renvoyées par l'API (fonctions PURES, aucun accès réseau).
// Rien n'est estimé : une valeur absente de la réponse reste null, jamais zéro.

type Row = Record<string, Record<string, unknown> | undefined>;
const num = (value: unknown): number | null => {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
};

/** Appels depuis le bouton des annonces (metrics.phone_calls) ; null si l'API ne renvoie pas l'indicateur. */
export function readAdCalls(rows: readonly Row[]): number | null {
  if (!rows.length) return 0;
  let total: number | null = null;
  for (const row of rows) { const v = num(row.metrics?.phoneCalls); if (v !== null) total = (total ?? 0) + v; }
  // Requête sans segment : Google renvoie une ligne pour le compte et omet les indicateurs à zéro (parfois tout le bloc
  // metrics). Une ligne reçue sans phone_calls veut donc dire 0 appel, pas une lecture manquée.
  return total ?? 0;
}

const SITE_CALL_TYPES = new Set(["WEBSITE_CALL", "CLICK_TO_CALL"]);
const CALL_NAME = /\b(appel|appels|t[ée]l[ée]phone|phone|call|num[ée]ro)\b/i;
/**
 * Clics sur le numéro du site après une annonce : actions de type appel depuis le site, ou action web de catégorie
 * « appel » ou nommée « appel / téléphone ». Les appels depuis l'annonce elle-même (AD_CALL) sont déjà dans phone_calls.
 */
export function readSiteCalls(rows: readonly Row[]): number {
  let total = 0;
  for (const row of rows) {
    const action = row.conversionAction ?? {};
    const type = typeof action.type === "string" ? action.type : "", category = typeof action.category === "string" ? action.category : "";
    const name = typeof action.name === "string" ? action.name : "";
    if (type === "AD_CALL" || type.startsWith("GOOGLE_HOSTED") || type.startsWith("UPLOAD") || type.startsWith("STORE")) continue;
    const isCall = SITE_CALL_TYPES.has(type) || category === "PHONE_CALL_LEAD" || CALL_NAME.test(name);
    if (isCall) total += num(row.metrics?.allConversions) ?? 0;
  }
  return Math.round(total * 10) / 10;
}

/** Leads Local Services par type (appels, messages, réservations), facturés ou non. */
export function readLsaLeads(rows: readonly Row[]): { available: true; total: number; calls: number; messages: number; bookings: number; charged: number | null } {
  let calls = 0, messages = 0, bookings = 0, charged = 0, chargedKnown = 0;
  for (const row of rows) {
    const lead = row.localServicesLead ?? {};
    if (lead.leadType === "PHONE_CALL") calls++;
    else if (lead.leadType === "MESSAGE") messages++;
    else if (lead.leadType === "BOOKING") bookings++;
    if (typeof lead.leadCharged === "boolean") { chargedKnown++; if (lead.leadCharged) charged++; }
  }
  return { available: true, total: rows.length, calls, messages, bookings, charged: rows.length && !chargedKnown ? null : charged };
}
