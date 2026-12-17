import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";

// Agent Documents à signer : règles pures (aucun accès réseau ni base). Modèles à champs, rendu du texte final,
// liens signés, code à usage unique, relances et contrôles. Utilisé par le service, la page publique de signature et
// le PDF scellé.
//
// Syntaxe des champs dans le texte d'un modèle :
//   {{Libellé}}       rempli par l'agence avant l'envoi (prix, prestations, durée…) ; jamais modifiable par le client ;
//   {{?Libellé}}      rempli par le signataire (son identité : raison sociale, SIRET, adresse, nom et qualité) ;
//   {{@agence_nom}}   repris des réglages de l'agence (agence_nom, agence_forme, agence_siret, agence_adresse, agence_representant).
// Un libellé qui contient « date » attend une date ; « (oui/non) », une case oui ou non. Mise en forme : « # Titre », « ## Sous-titre », « - puce ».

type Env = Record<string, string | undefined>;

export type FieldBy = "agency" | "signer" | "settings";
export type FieldKind = "text" | "date" | "siret" | "email" | "yesno";
export type FieldDef = { key: string; label: string; by: FieldBy; kind: FieldKind };
export type FieldValues = Record<string, string>;
export type SignatureStatus = "draft" | "sent" | "signed" | "declined" | "expired" | "cancelled";

export const STATUS_LABELS: Record<SignatureStatus, string> = {
  draft: "Brouillon", sent: "Envoyé, en attente de signature", signed: "Signé", declined: "Refusé", expired: "Expiré", cancelled: "Annulé",
};

export const SETTINGS_FIELDS = {
  agence_nom: { label: "Raison sociale de l’agence", column: "agency_name" },
  agence_forme: { label: "Forme juridique de l’agence", column: "agency_legal_form" },
  agence_siret: { label: "SIRET de l’agence", column: "agency_siret" },
  agence_adresse: { label: "Adresse de l’agence", column: "agency_address" },
  agence_representant: { label: "Représentant de l’agence", column: "agency_representative" },
} as const;
export type SettingsKey = keyof typeof SETTINGS_FIELDS;
export type AgencyIdentity = Partial<Record<(typeof SETTINGS_FIELDS)[SettingsKey]["column"], string | null>>;

/** Délais : validité du lien, relances (jours après l'envoi), code à usage unique. */
export const LINK_DAYS = 30;
export const REMINDER_DAYS = [3, 7] as const;
export const OTP_MINUTES = 15;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_SENDS = 6;
export const MAX_FIELDS = 60;
export const MAX_VALUE = 600;

const TOKEN = /\{\{\s*([?@]?)([^{}]{1,90}?)\s*\}\}/g;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g;

export function fieldKey(label: string): string {
  return label.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 60);
}
function kindOf(label: string): FieldKind {
  const l = label.toLowerCase();
  if (/\(oui\s*\/\s*non\)/.test(l)) return "yesno";
  if (/\bdate\b/.test(l)) return "date";
  if (/\bsiret\b/.test(l)) return "siret";
  if (/e-?mail/.test(l)) return "email";
  return "text";
}

/** Champs d'un modèle, dans l'ordre d'apparition, sans doublon. Erreurs : champ inconnu, conflit de rôle, trop de champs. */
export function parseTemplate(body: string): { ok: true; fields: FieldDef[] } | { ok: false; error: string } {
  const fields: FieldDef[] = [];
  for (const match of body.matchAll(TOKEN)) {
    const marker = match[1], raw = match[2].trim();
    if (marker === "@") {
      if (!Object.hasOwn(SETTINGS_FIELDS, raw)) return { ok: false, error: `Champ d’agence inconnu : {{@${raw}}}. Disponibles : ${Object.keys(SETTINGS_FIELDS).join(", ")}.` };
      if (!fields.some((f) => f.key === raw)) fields.push({ key: raw, label: SETTINGS_FIELDS[raw as SettingsKey].label, by: "settings", kind: raw === "agence_siret" ? "siret" : "text" });
      continue;
    }
    const key = fieldKey(raw);
    if (!key || key.length < 2) return { ok: false, error: `Libellé de champ invalide : {{${marker}${raw}}}.` };
    if (Object.hasOwn(SETTINGS_FIELDS, key)) return { ok: false, error: `Le libellé « ${raw} » est réservé : écrivez {{@${key}}}.` };
    const by: FieldBy = marker === "?" ? "signer" : "agency";
    const existing = fields.find((f) => f.key === key);
    if (existing) {
      if (existing.by !== by) return { ok: false, error: `Le champ « ${raw} » est à la fois rempli par l’agence et par le signataire.` };
      continue;
    }
    fields.push({ key, label: raw, by, kind: kindOf(raw) });
  }
  if (fields.length > MAX_FIELDS) return { ok: false, error: `Trop de champs (${fields.length}, ${MAX_FIELDS} au plus).` };
  if (/\{\{|\}\}/.test(body.replace(TOKEN, ""))) return { ok: false, error: "Accolades {{ }} mal fermées dans le texte." };
  return { ok: true, fields };
}

/** Valeur saisie nettoyée et contrôlée ; null si vide. Les dates sont stockées AAAA-MM-JJ. */
export function cleanValue(kind: FieldKind, raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: true, value: null };
  const value = raw.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (!value) return { ok: true, value: null };
  if (value.length > MAX_VALUE) return { ok: false, error: `${MAX_VALUE} caractères au plus.` };
  if (kind === "yesno") {
    const answer = value.toLowerCase();
    if (answer !== "oui" && answer !== "non") return { ok: false, error: "répondre oui ou non." };
    return { ok: true, value: answer };
  }
  if (kind === "date") {
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) ?? (() => { const fr = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value); return fr ? [value, fr[3], fr[2], fr[1]] : null; })();
    if (!iso) return { ok: false, error: "date attendue (JJ/MM/AAAA)." };
    const day = `${iso[1]}-${iso[2]}-${iso[3]}`;
    if (Number.isNaN(Date.parse(day + "T00:00:00Z")) || new Date(day + "T00:00:00Z").toISOString().slice(0, 10) !== day) return { ok: false, error: "date invalide." };
    return { ok: true, value: day };
  }
  if (kind === "siret") {
    const digits = value.replace(/[\s.]/g, "");
    if (!/^\d{14}$/.test(digits) || !luhn(digits)) return { ok: false, error: "SIRET invalide (14 chiffres)." };
    return { ok: true, value: digits };
  }
  if (kind === "email") {
    const email = value.toLowerCase();
    if (!/^[^\s@<>()",;:]{1,64}@[^\s@<>()",;:]{1,253}\.[a-z]{2,}$/.test(email)) return { ok: false, error: "adresse e-mail invalide." };
    return { ok: true, value: email };
  }
  return { ok: true, value };
}
function luhn(digits: string): boolean {
  // La Poste (356 000 000) déroge à la clé de Luhn : ses établissements sont acceptés par la somme des chiffres.
  if (digits.startsWith("356000000")) return [...digits].reduce((s, d) => s + Number(d), 0) % 5 === 0;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}

const frDate = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : day;
const display = (field: FieldDef, value: string) => field.kind === "date" ? frDate(value) : field.kind === "yesno" ? (value === "oui" ? "OUI" : "NON")
  : field.kind === "siret" ? value.replace(/^(\d{3})(\d{3})(\d{3})(\d{5})$/, "$1 $2 $3 $4") : value;

/** Valeurs de l'agence reprises des réglages ({{@agence_…}}). */
export function settingsValues(identity: AgencyIdentity | null): FieldValues {
  const values: FieldValues = {};
  for (const [key, def] of Object.entries(SETTINGS_FIELDS)) {
    const value = identity?.[def.column];
    if (typeof value === "string" && value.trim()) values[key] = value.trim();
  }
  return values;
}

/** Texte du document. Un champ vide apparaît « [à compléter : Libellé] » (aperçu) ; le texte signé n'en contient aucun. */
export function renderDocument(body: string, fields: readonly FieldDef[], values: FieldValues): string {
  return body.replace(TOKEN, (_whole, marker: string, raw: string) => {
    const key = marker === "@" ? raw.trim() : fieldKey(raw.trim());
    const field = fields.find((f) => f.key === key);
    const value = values[key];
    if (!field) return `[${raw.trim()}]`;
    return value ? display(field, value) : `[à compléter : ${field.label}]`;
  }).replace(/\r\n?/g, "\n");
}

/** Champs encore vides, par rôle. */
export function missingFields(fields: readonly FieldDef[], values: FieldValues, by?: FieldBy): FieldDef[] {
  return fields.filter((f) => (!by || f.by === by) && !values[f.key]);
}

/** Valeurs d'un formulaire pour les champs d'un rôle ; erreurs par libellé. */
export function readFieldForm(fields: readonly FieldDef[], by: FieldBy, form: (key: string) => unknown): { values: FieldValues; errors: string[] } {
  const values: FieldValues = {}, errors: string[] = [];
  for (const field of fields.filter((f) => f.by === by)) {
    const result = cleanValue(field.kind, form(`f_${field.key}`));
    if (!result.ok) errors.push(`${field.label} : ${result.error}`);
    else if (result.value) values[field.key] = result.value;
  }
  return { values, errors };
}

export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

/** Empreinte du document présenté : titre, texte final et identité du signataire désigné. */
export function documentFingerprint(doc: { title: string; text: string; signerEmail: string }): string {
  return sha256(JSON.stringify({ v: 1, title: doc.title, text: doc.text, signer: doc.signerEmail }));
}

// ---------------------------------------------------------------------------------------------------------------
// Lien de signature : identifiant de la demande + HMAC dérivé de PUBLICATION_CREDENTIALS_KEY (aucune nouvelle variable,
// aucun jeton stocké). Une demande annulée, expirée ou refusée n'est plus signable même avec un lien valide.
export const SIGN_PATH = "/signer";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function linkKey(env: Env, label: string): Buffer | null {
  const raw = env.PUBLICATION_CREDENTIALS_KEY;
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === 32 ? createHmac("sha256", key).update(label).digest() : null;
}
export function signingToken(requestId: string, env: Env = process.env): string | null {
  const key = linkKey(env, "codev:signature-link:v1");
  if (!key || !UUID.test(requestId)) return null;
  return `${requestId}.${createHmac("sha256", key).update(requestId).digest("base64url")}`;
}
export function readSigningToken(token: unknown, env: Env = process.env): string | null {
  const match = typeof token === "string" ? /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(token) : null;
  if (!match || !UUID.test(match[1])) return null;
  const expected = signingToken(match[1], env);
  if (!expected) return null;
  const a = Buffer.from(expected), b = Buffer.from(token as string);
  return a.length === b.length && timingSafeEqual(a, b) ? match[1] : null;
}

/** Code à six chiffres et son empreinte (HMAC lié à la demande et au document présenté). */
export function newOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}
export function otpHash(code: string, requestId: string, documentSha: string, env: Env = process.env): string | null {
  const key = linkKey(env, "codev:signature-otp:v1");
  return key ? createHmac("sha256", key).update(`${requestId}:${documentSha}:${code}`).digest("hex") : null;
}
export function otpMatches(code: unknown, expectedHash: string | null, requestId: string, documentSha: string, env: Env = process.env): boolean {
  if (typeof code !== "string" || !/^\d{6}$/.test(code.replace(/\s/g, "")) || !expectedHash) return false;
  const given = otpHash(code.replace(/\s/g, ""), requestId, documentSha, env);
  if (!given) return false;
  const a = Buffer.from(given), b = Buffer.from(expectedHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Relance due : au plus deux, 3 puis 7 jours après l'envoi, jamais deux le même jour. */
export function reminderDue(row: { status: string; sent_at: string | null; reminders_sent: number; last_reminder_at: string | null; expires_at: string | null }, now: Date): boolean {
  if (row.status !== "sent" || !row.sent_at || row.reminders_sent >= REMINDER_DAYS.length) return false;
  if (row.expires_at && Date.parse(row.expires_at) <= now.getTime()) return false;
  const due = Date.parse(row.sent_at) + REMINDER_DAYS[row.reminders_sent] * 86_400_000;
  if (now.getTime() < due) return false;
  if (row.last_reminder_at && now.getTime() - Date.parse(row.last_reminder_at) < 86_400_000) return false;
  // Heures de bureau, heure de Paris (9 h - 19 h, du lundi au samedi).
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0), weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  return hour >= 9 && hour < 19 && !/^dim/.test(weekday);
}
export function isExpired(row: { status: string; expires_at: string | null }, now: Date): boolean {
  return row.status === "sent" && !!row.expires_at && Date.parse(row.expires_at) <= now.getTime();
}

// ---------------------------------------------------------------------------------------------------------------
// E-mails envoyés au signataire. Texte brut uniquement, sans pièce jointe sauf le PDF signé.
const when = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

export function invitationEmail(input: { title: string; signerName: string; agencyName: string; link: string; message: string | null; expiresAt: string; reminder?: number }) {
  const subject = input.reminder ? `Rappel : document à signer, ${input.title}` : `Document à signer : ${input.title}`;
  const text = [
    `Bonjour ${input.signerName},`,
    "",
    input.reminder ? `Le document « ${input.title} » que ${input.agencyName} vous a adressé attend toujours votre signature.` : `${input.agencyName} vous adresse le document « ${input.title} » à signer électroniquement.`,
    ...(input.message && !input.reminder ? ["", input.message] : []),
    "",
    "Pour le lire, compléter vos informations et le signer :",
    input.link,
    "",
    `Un code à usage unique vous sera envoyé à cette adresse au moment de signer. Ce lien est personnel et valable jusqu’au ${when(input.expiresAt)}.`,
    "Une fois signé, vous recevrez le document en PDF avec son certificat de signature.",
    "",
    `${input.agencyName}`,
  ].join("\n");
  return { subject: subject.slice(0, 200), text };
}

export function otpEmail(input: { title: string; code: string; documentSha: string }) {
  return {
    subject: `Votre code de signature : ${input.code}`,
    text: [
      `Votre code pour signer « ${input.title} » : ${input.code}`,
      "",
      `Il est valable ${OTP_MINUTES} minutes et ne sert qu’une fois. Il correspond à la version du document dont l’empreinte commence par ${input.documentSha.slice(0, 16)}.`,
      "Si vous n’êtes pas à l’origine de cette demande, ignorez ce message : rien ne sera signé sans ce code.",
    ].join("\n"),
  };
}

export function signedEmail(input: { title: string; signerName: string; agencyName: string; signedAt: string; documentSha: string; toAgency: boolean }) {
  return {
    subject: input.toAgency ? `Signé : ${input.title} (${input.signerName})` : `Document signé : ${input.title}`,
    text: [
      input.toAgency ? `${input.signerName} a signé « ${input.title} » le ${when(input.signedAt)}.` : `Bonjour ${input.signerName},\n\nVous avez signé « ${input.title} » le ${when(input.signedAt)}.`,
      "",
      "Le document signé et son certificat de signature sont joints en PDF. Conservez-le.",
      `Empreinte SHA-256 du texte signé : ${input.documentSha}`,
      "",
      input.agencyName,
    ].join("\n"),
  };
}

export const pdfFilename = (title: string, signedAt: string) =>
  `${title.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "document"}-signe-${signedAt.slice(0, 10)}.pdf`;
