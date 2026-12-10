import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { emailSendingStatus, sendEmail } from "@/lib/providers/email";
import { oauthBaseUrl } from "@/lib/integrations/publications-oauth/config";
import { domainOfAddress } from "@/lib/acquisition/prospecting-sender";
import { normalizeEmail } from "@/lib/emailing/policy";
import {
  LINK_DAYS, OTP_MAX_ATTEMPTS, OTP_MAX_SENDS, OTP_MINUTES, SETTINGS_FIELDS, SIGN_PATH,
  documentFingerprint, invitationEmail, isExpired, missingFields, newOtp, otpEmail, otpHash, otpMatches, parseTemplate, pdfFilename,
  readFieldForm, reminderDue, renderDocument, settingsValues, sha256, signedEmail, signingToken,
  type AgencyIdentity, type FieldDef, type FieldValues, type SignatureStatus,
} from "./model";
import { BUILTIN_TEMPLATES, builtinTemplate } from "./templates";
import { renderSignedPdf } from "./pdf";

// Agent Documents à signer : modèles, demandes de signature, page publique du signataire, preuve et PDF scellé,
// relances. Tables de la migration 20261245000000_signature_documents.sql (client non typé, comme les modules récents).
const db = () => getSupabaseServerClient() as unknown as SupabaseClient;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MIGRATION = "Migration 20261245000000_signature_documents à appliquer.";
const SYSTEM: Actor = { kind: "system", worker: "signature-agent" };
const missingTable = (error: unknown) => {
  const e = error as { code?: string; message?: string } | null;
  return e?.code === "42P01" || e?.code === "PGRST205" || /could not find the table|does not exist/i.test(e?.message ?? "");
};
type Outcome = { ok: boolean; message: string; id?: string };
type Admin = Actor & { kind: "admin" };

export type SignatureSettings = AgencyIdentity & { from_name: string | null; from_address: string | null; reply_to: string | null; notify_email: string | null };
export type TemplateRow = { id: string; title: string; description: string | null; body: string; archived: boolean; updated_at: string };
export type TemplateChoice = { ref: string; title: string; description: string; body: string; builtin: boolean };
export type RequestRow = {
  id: string; client_id: string | null; template_ref: string; title: string; body: string; field_values: FieldValues; signer_name: string; signer_email: string;
  message: string | null; status: SignatureStatus; sent_at: string | null; opened_at: string | null; expires_at: string | null; reminders_sent: number;
  last_reminder_at: string | null; signed_at: string | null; signed_name: string | null; document_sha256: string | null; declined_reason: string | null; created_at: string;
};
const REQUEST_COLUMNS = "id,client_id,template_ref,title,body,field_values,signer_name,signer_email,message,status,sent_at,opened_at,expires_at,reminders_sent,last_reminder_at,signed_at,signed_name,document_sha256,declined_reason,created_at";
const SETTINGS_COLUMNS = "agency_name,agency_legal_form,agency_siret,agency_address,agency_representative,from_name,from_address,reply_to,notify_email";

async function event(requestId: string, kind: string, meta: { ip?: string | null; ua?: string | null; detail?: Record<string, unknown> } = {}) {
  const { error } = await db().from("signature_events").insert({ request_id: requestId, kind, ip: meta.ip?.slice(0, 64) ?? null, user_agent: meta.ua?.slice(0, 400) ?? null, detail: meta.detail ?? {} });
  if (error) console.error("[signatures] Journal de preuve non écrit.");
}

async function readSettings(): Promise<SignatureSettings | null> {
  const { data, error } = await db().from("signature_settings").select(SETTINGS_COLUMNS).eq("id", true).maybeSingle();
  if (error) throw Object.assign(new Error("signature_settings_unavailable"), { missing: missingTable(error) });
  return data as SignatureSettings | null;
}

/** Expéditeur : adresse choisie si elle est sur le domaine déjà vérifié (celui d'EMAIL_FROM), sinon EMAIL_FROM. */
export function senderOf(settings: SignatureSettings | null, env: Record<string, string | undefined> = process.env): { from?: string; replyTo: string | null; label: string } {
  const verified = domainOfAddress(env.EMAIL_FROM);
  const name = (settings?.from_name || settings?.agency_name || "CODE-V").replace(/[<>"\r\n]/g, "").slice(0, 80);
  const address = settings?.from_address && verified && domainOfAddress(settings.from_address) === verified ? settings.from_address : null;
  return { ...(address ? { from: `${name} <${address}>` } : {}), replyTo: settings?.reply_to ?? null, label: address ?? (env.EMAIL_FROM ?? "").replace(/^.*<|>$/g, "") };
}
const agencyNameOf = (settings: SignatureSettings | null) => settings?.agency_name || settings?.from_name || "CODE-V";

// --- Vue de l'écran ----------------------------------------------------------------------------------------------------

export type SignaturesView = {
  ready: boolean; settings: SignatureSettings | null; templates: TemplateChoice[]; customTemplates: TemplateRow[]; requests: RequestRow[];
  sending: { enabled: boolean; reason: string | null }; sender: string; linkBase: string | null; verifiedDomain: string | null;
};

export async function getSignaturesView(filter: { clientId?: string } = {}): Promise<SignaturesView> {
  const sending = emailSendingStatus();
  const base = { sending: { enabled: sending.enabled, reason: sending.enabled ? null : sending.reason }, linkBase: oauthBaseUrl(), verifiedDomain: domainOfAddress(process.env.EMAIL_FROM) };
  const builtins: TemplateChoice[] = BUILTIN_TEMPLATES.map((t) => ({ ref: t.key, title: t.title, description: t.description, body: t.body, builtin: true }));
  let settings: SignatureSettings | null;
  try { settings = await readSettings(); }
  catch (error) {
    if ((error as { missing?: boolean }).missing) return { ...base, ready: false, settings: null, templates: builtins, customTemplates: [], requests: [], sender: "" };
    throw error;
  }
  let query = db().from("signature_requests").select(REQUEST_COLUMNS).order("created_at", { ascending: false }).limit(100);
  if (filter.clientId && UUID.test(filter.clientId)) query = query.eq("client_id", filter.clientId);
  const [templates, requests] = await Promise.all([db().from("signature_templates").select("id,title,description,body,archived,updated_at").order("updated_at", { ascending: false }).limit(100), query]);
  if (templates.error || requests.error) throw new Error("signatures_unavailable");
  const custom = (templates.data ?? []) as TemplateRow[];
  return {
    ...base, ready: true, settings, customTemplates: custom, requests: (requests.data ?? []) as RequestRow[], sender: senderOf(settings).label,
    templates: [...builtins, ...custom.filter((t) => !t.archived).map((t) => ({ ref: t.id, title: t.title, description: t.description ?? "", body: t.body, builtin: false }))],
  };
}

export async function getRequestEvents(requestId: string) {
  if (!UUID.test(requestId)) return [];
  const { data } = await db().from("signature_events").select("kind,at,ip").eq("request_id", requestId).order("at").limit(200);
  return (data ?? []) as { kind: string; at: string; ip: string | null }[];
}

// --- Réglages et modèles -----------------------------------------------------------------------------------------------

const text = (raw: unknown, max: number) => typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) || null : null;

export async function saveSignatureSettings(actor: Admin, raw: Record<string, unknown>): Promise<Outcome> {
  const siret = text(raw.agency_siret, 30)?.replace(/[\s.]/g, "") ?? null;
  if (siret && !/^\d{14}$/.test(siret)) return { ok: false, message: "SIRET de l’agence : 14 chiffres." };
  const emails = { from_address: null as string | null, reply_to: null as string | null, notify_email: null as string | null };
  for (const name of ["from_address", "reply_to", "notify_email"] as const) {
    const value = text(raw[name], 254);
    if (value && !normalizeEmail(value)) return { ok: false, message: `Adresse e-mail invalide : ${value}.` };
    emails[name] = value ? normalizeEmail(value) : null;
  }
  const verified = domainOfAddress(process.env.EMAIL_FROM);
  if (emails.from_address && verified && domainOfAddress(emails.from_address) !== verified)
    return { ok: false, message: `L’adresse d’envoi doit être sur le domaine déjà vérifié pour les e-mails (${verified}), par exemple signature@${verified}.` };
  const row = {
    id: true, agency_name: text(raw.agency_name, 160), agency_legal_form: text(raw.agency_legal_form, 120), agency_siret: siret,
    agency_address: text(raw.agency_address, 300), agency_representative: text(raw.agency_representative, 160), from_name: text(raw.from_name, 80),
    ...emails, updated_at: new Date().toISOString(), updated_by: actor.userId.slice(0, 120),
  };
  const { error } = await db().from("signature_settings").upsert(row, { onConflict: "id" });
  if (error) return { ok: false, message: missingTable(error) ? MIGRATION : "Enregistrement impossible (vérifiez les longueurs)." };
  await writeAudit(actor, { action: "signatures.settings_saved", resource_type: "signature_settings", resource_id: null, metadata: { from: row.from_address ?? null } });
  return { ok: true, message: "Réglages des documents à signer enregistrés." };
}

export async function saveTemplate(actor: Admin, raw: { id?: string; title: unknown; description: unknown; body: unknown }): Promise<Outcome> {
  const title = text(raw.title, 160), description = text(raw.description, 400);
  const body = typeof raw.body === "string" ? raw.body.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim() : "";
  if (!title || title.length < 3) return { ok: false, message: "Titre du modèle requis." };
  if (body.length < 20 || body.length > 40000) return { ok: false, message: "Texte du modèle : 20 à 40 000 caractères." };
  const parsed = parseTemplate(body);
  if (!parsed.ok) return { ok: false, message: parsed.error };
  const row = { title, description, body, updated_at: new Date().toISOString(), updated_by: actor.userId.slice(0, 120) };
  const result = raw.id && UUID.test(raw.id)
    ? await db().from("signature_templates").update(row).eq("id", raw.id).select("id").maybeSingle()
    : await db().from("signature_templates").insert(row).select("id").single();
  if (result.error || !result.data) return { ok: false, message: missingTable(result.error) ? MIGRATION : "Enregistrement du modèle impossible." };
  const id = (result.data as { id: string }).id;
  await writeAudit(actor, { action: "signatures.template_saved", resource_type: "signature_template", resource_id: id, metadata: { fields: parsed.fields.length } });
  return { ok: true, message: `Modèle enregistré (${parsed.fields.length} champ(s)). Les documents déjà envoyés ne changent pas.`, id };
}

export async function archiveTemplate(actor: Admin, id: string): Promise<Outcome> {
  if (!UUID.test(id)) return { ok: false, message: "Modèle invalide." };
  const { error } = await db().from("signature_templates").update({ archived: true, updated_at: new Date().toISOString(), updated_by: actor.userId.slice(0, 120) }).eq("id", id);
  if (error) return { ok: false, message: "Archivage impossible." };
  await writeAudit(actor, { action: "signatures.template_archived", resource_type: "signature_template", resource_id: id, metadata: {} });
  return { ok: true, message: "Modèle archivé." };
}

async function templateByRef(ref: string): Promise<{ ref: string; title: string; body: string } | null> {
  const builtin = builtinTemplate(ref);
  if (builtin) return { ref: builtin.key, title: builtin.title, body: builtin.body };
  if (!UUID.test(ref)) return null;
  const { data } = await db().from("signature_templates").select("id,title,body,archived").eq("id", ref).maybeSingle();
  const row = data as { id: string; title: string; body: string; archived: boolean } | null;
  return row && !row.archived ? { ref: row.id, title: row.title, body: row.body } : null;
}

// --- Demandes : préparation et envoi ------------------------------------------------------------------------------------

export function fieldsOf(body: string): FieldDef[] {
  const parsed = parseTemplate(body);
  return parsed.ok ? parsed.fields : [];
}

/** Brouillon créé ou mis à jour : texte du modèle copié, valeurs de l'agence et des réglages figées dans la demande. */
export async function saveDraft(actor: Admin, raw: { id?: string; templateRef: string; clientId: string; title: unknown; signerName: unknown; signerEmail: unknown; message: unknown; form: (key: string) => unknown }): Promise<Outcome> {
  let current: RequestRow | null = null;
  if (raw.id) {
    if (!UUID.test(raw.id)) return { ok: false, message: "Document invalide." };
    const { data } = await db().from("signature_requests").select(REQUEST_COLUMNS).eq("id", raw.id).maybeSingle();
    current = data as RequestRow | null;
    if (!current || current.status !== "draft") return { ok: false, message: "Seul un brouillon se modifie. Annulez et recréez un document déjà envoyé." };
  }
  const template = current ? { ref: current.template_ref, title: current.title, body: current.body } : await templateByRef(raw.templateRef);
  if (!template) return { ok: false, message: "Modèle introuvable." };
  const parsed = parseTemplate(template.body);
  if (!parsed.ok) return { ok: false, message: parsed.error };
  const signerName = text(raw.signerName, 120), signerEmail = normalizeEmail(text(raw.signerEmail, 254) ?? "");
  if (!signerName || signerName.length < 2) return { ok: false, message: "Nom du signataire requis." };
  if (!signerEmail) return { ok: false, message: "Adresse e-mail du signataire invalide." };
  const agency = readFieldForm(parsed.fields, "agency", raw.form);
  // Le signataire complète son identité ; l'agence peut la pré-remplir (il pourra la corriger avant de signer).
  const signer = readFieldForm(parsed.fields, "signer", raw.form);
  const errors = [...agency.errors, ...signer.errors];
  if (errors.length) return { ok: false, message: errors.slice(0, 3).join(" ; ") };
  let settings: SignatureSettings | null;
  try { settings = await readSettings(); } catch (error) { return { ok: false, message: (error as { missing?: boolean }).missing ? MIGRATION : "Lecture des réglages impossible." }; }
  const values = { ...settingsValues(settings), ...agency.values, ...signer.values };
  const clientId = UUID.test(raw.clientId) ? raw.clientId : null;
  const row = {
    client_id: clientId, template_ref: template.ref, title: text(raw.title, 160) ?? template.title, body: template.body, field_values: values,
    signer_name: signerName, signer_email: signerEmail, message: typeof raw.message === "string" ? raw.message.replace(/\r\n?/g, "\n").trim().slice(0, 2000) || null : null,
    updated_at: new Date().toISOString(),
  };
  const result = current
    ? await db().from("signature_requests").update(row).eq("id", current.id).eq("status", "draft").select("id").maybeSingle()
    : await db().from("signature_requests").insert({ ...row, status: "draft", created_by: actor.userId.slice(0, 120) }).select("id").single();
  if (result.error || !result.data) return { ok: false, message: missingTable(result.error) ? MIGRATION : "Enregistrement du document impossible." };
  const id = (result.data as { id: string }).id;
  if (!current) await event(id, "created", { detail: { template: template.ref } });
  await writeAudit(actor, { action: "signatures.draft_saved", resource_type: "signature_request", resource_id: id, metadata: { template: template.ref, client_id: clientId } });
  const missing = missingFields(parsed.fields, values).filter((f) => f.by !== "signer");
  return { ok: true, id, message: missing.length ? `Brouillon enregistré. À compléter avant l’envoi : ${missing.map((f) => f.label).join(", ")}.` : "Brouillon enregistré : relisez l’aperçu puis envoyez." };
}

function linkFor(id: string): string | null {
  const base = oauthBaseUrl(), token = signingToken(id);
  return base && token ? `${base}${SIGN_PATH}/${token}` : null;
}

export async function sendRequest(actor: Admin, id: string): Promise<Outcome> {
  if (!UUID.test(id)) return { ok: false, message: "Document invalide." };
  const sending = emailSendingStatus();
  if (!sending.enabled) return { ok: false, message: sending.reason };
  const link = linkFor(id);
  if (!link) return { ok: false, message: "Lien de signature impossible : PUBLICATIONS_OAUTH_BASE_URL ou PUBLICATION_CREDENTIALS_KEY manquant." };
  const { data } = await db().from("signature_requests").select(REQUEST_COLUMNS).eq("id", id).maybeSingle();
  const row = data as RequestRow | null;
  if (!row || row.status !== "draft") return { ok: false, message: "Seul un brouillon peut être envoyé." };
  const fields = fieldsOf(row.body);
  const missing = missingFields(fields, row.field_values).filter((f) => f.by !== "signer");
  if (missing.length) return { ok: false, message: `À compléter avant l’envoi : ${missing.map((f) => f.label).join(", ")}.` };
  const settings = await readSettings().catch(() => null);
  const sender = senderOf(settings);
  const sentAt = new Date(), expiresAt = new Date(sentAt.getTime() + LINK_DAYS * 86_400_000).toISOString();
  // Statut posé avant l'envoi (jamais deux invitations pour un même clic) ; remis en brouillon si l'envoi échoue.
  const { data: claimed } = await db().from("signature_requests").update({ status: "sent", sent_at: sentAt.toISOString(), expires_at: expiresAt, updated_at: sentAt.toISOString() }).eq("id", id).eq("status", "draft").select("id");
  if (!claimed?.length) return { ok: false, message: "Document déjà envoyé." };
  const mail = invitationEmail({ title: row.title, signerName: row.signer_name, agencyName: agencyNameOf(settings), link, message: row.message, expiresAt });
  try {
    await sendEmail({ to: row.signer_email, subject: mail.subject, text: mail.text, idempotencyKey: `signature-invite-${id}`, ...(sender.from ? { from: sender.from } : {}), replyTo: sender.replyTo });
  } catch {
    await db().from("signature_requests").update({ status: "draft", sent_at: null, expires_at: null }).eq("id", id).eq("status", "sent");
    return { ok: false, message: "Envoi de l’e-mail impossible : le document reste en brouillon." };
  }
  await event(id, "sent", { detail: { to: row.signer_email } });
  await writeAudit(actor, { action: "signatures.sent", resource_type: "signature_request", resource_id: id, metadata: { client_id: row.client_id } });
  return { ok: true, message: `Document envoyé à ${row.signer_email}. Relances automatiques à J+3 et J+7, lien valable ${LINK_DAYS} jours.` };
}

export async function cancelRequest(actor: Admin, id: string): Promise<Outcome> {
  if (!UUID.test(id)) return { ok: false, message: "Document invalide." };
  const { data } = await db().from("signature_requests").update({ status: "cancelled", closed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id).in("status", ["draft", "sent"]).select("id");
  if (!data?.length) return { ok: false, message: "Ce document ne peut plus être annulé." };
  await event(id, "cancelled");
  await writeAudit(actor, { action: "signatures.cancelled", resource_type: "signature_request", resource_id: id, metadata: {} });
  return { ok: true, message: "Document annulé : le lien de signature ne fonctionne plus." };
}

export async function adminSignedPdf(id: string): Promise<{ filename: string; pdf: Buffer } | null> {
  if (!UUID.test(id)) return null;
  const { data } = await db().from("signature_requests").select("title,signed_at,signed_pdf_base64,status").eq("id", id).maybeSingle();
  const row = data as { title: string; signed_at: string | null; signed_pdf_base64: string | null; status: string } | null;
  return row?.status === "signed" && row.signed_pdf_base64 && row.signed_at ? { filename: pdfFilename(row.title, row.signed_at), pdf: Buffer.from(row.signed_pdf_base64, "base64") } : null;
}

// --- Page publique du signataire -----------------------------------------------------------------------------------------

export type PublicRequest = {
  id: string; title: string; status: SignatureStatus; expired: boolean; signerName: string; signerEmail: string; agencyName: string;
  fields: FieldDef[]; values: FieldValues; text: string; codePending: boolean; signedAt: string | null; documentSha: string | null;
};
type FullRow = RequestRow & { otp_hash: string | null; otp_document_sha256: string | null; otp_expires_at: string | null; otp_attempts: number; otp_sent_count: number };
const FULL_COLUMNS = `${REQUEST_COLUMNS},otp_hash,otp_document_sha256,otp_expires_at,otp_attempts,otp_sent_count`;

async function readFull(id: string): Promise<FullRow | null> {
  const { data, error } = await db().from("signature_requests").select(FULL_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error("signature_unavailable");
  return data as FullRow | null;
}

function publicOf(row: FullRow, settings: SignatureSettings | null, now: Date): PublicRequest {
  const fields = fieldsOf(row.body);
  return {
    id: row.id, title: row.title, status: row.status, expired: isExpired(row, now), signerName: row.signer_name, signerEmail: row.signer_email,
    agencyName: agencyNameOf(settings), fields, values: row.field_values, text: renderDocument(row.body, fields, row.field_values),
    codePending: !!row.otp_hash && !!row.otp_expires_at && Date.parse(row.otp_expires_at) > now.getTime() && row.otp_attempts < OTP_MAX_ATTEMPTS,
    signedAt: row.signed_at, documentSha: row.document_sha256,
  };
}

/** Ouverture du lien : la demande (sans brouillon ni secret) ; la première ouverture est journalisée. */
export async function openForSigner(id: string, meta: { ip: string | null; ua: string | null }): Promise<PublicRequest | null> {
  const row = await readFull(id);
  if (!row || row.status === "draft") return null;
  const now = new Date();
  if (row.status === "sent" && !row.opened_at) {
    const { data } = await db().from("signature_requests").update({ opened_at: now.toISOString() }).eq("id", id).is("opened_at", null).select("id");
    if (data?.length) await event(id, "opened", meta);
  }
  return publicOf(row, await readSettings().catch(() => null), now);
}

export type SignerStep = { ok: true; request: PublicRequest; notice?: string } | { ok: false; error: string; request: PublicRequest | null };

/** Le signataire valide ses informations : texte final figé, empreinte calculée, code envoyé par e-mail. */
export async function submitSignerFields(id: string, form: (key: string) => unknown, meta: { ip: string | null; ua: string | null }): Promise<SignerStep> {
  const row = await readFull(id);
  const settings = await readSettings().catch(() => null);
  const now = new Date();
  if (!row || row.status === "draft") return { ok: false, error: "Document introuvable.", request: null };
  const current = publicOf(row, settings, now);
  if (row.status !== "sent" || current.expired) return { ok: false, error: "Ce document n’est plus à signer.", request: current };
  if (row.otp_sent_count >= OTP_MAX_SENDS) return { ok: false, error: "Trop de codes demandés. Contactez l’expéditeur pour recevoir un nouveau lien.", request: current };
  const fields = fieldsOf(row.body);
  const signer = readFieldForm(fields, "signer", form);
  if (signer.errors.length) return { ok: false, error: signer.errors.slice(0, 3).join(" ; "), request: current };
  const values: FieldValues = { ...row.field_values };
  for (const field of fields.filter((f) => f.by === "signer")) { if (signer.values[field.key]) values[field.key] = signer.values[field.key]; else delete values[field.key]; }
  const missing = missingFields(fields, values);
  if (missing.length) return { ok: false, error: `À compléter : ${missing.map((f) => f.label).join(", ")}.`, request: { ...current, values } };
  const sending = emailSendingStatus();
  if (!sending.enabled) return { ok: false, error: "Envoi du code momentanément indisponible. Réessayez plus tard.", request: current };
  const finalText = renderDocument(row.body, fields, values);
  const docSha = documentFingerprint({ title: row.title, text: finalText, signerEmail: row.signer_email });
  const code = newOtp(), hash = otpHash(code, id, docSha);
  if (!hash) return { ok: false, error: "Signature momentanément indisponible.", request: current };
  const { data: updated } = await db().from("signature_requests").update({
    field_values: values, otp_hash: hash, otp_document_sha256: docSha, otp_expires_at: new Date(now.getTime() + OTP_MINUTES * 60_000).toISOString(),
    otp_attempts: 0, otp_sent_count: row.otp_sent_count + 1, updated_at: now.toISOString(),
  }).eq("id", id).eq("status", "sent").eq("otp_sent_count", row.otp_sent_count).select("id");
  if (!updated?.length) return { ok: false, error: "Une autre demande de code est en cours. Rechargez la page.", request: current };
  await event(id, "fields_completed", { ...meta, detail: { document_sha256: docSha } });
  const mail = otpEmail({ title: row.title, code, documentSha: docSha });
  const sender = senderOf(settings);
  try {
    await sendEmail({ to: row.signer_email, subject: mail.subject, text: mail.text, idempotencyKey: `signature-otp-${id}-${row.otp_sent_count + 1}`, ...(sender.from ? { from: sender.from } : {}), replyTo: sender.replyTo });
  } catch {
    await db().from("signature_requests").update({ otp_hash: null, otp_expires_at: null }).eq("id", id).eq("status", "sent");
    return { ok: false, error: "Le code n’a pas pu être envoyé. Réessayez dans quelques minutes.", request: { ...current, values, text: finalText } };
  }
  await event(id, "code_sent", { ...meta, detail: { to: row.signer_email } });
  return { ok: true, request: { ...current, values, text: finalText, codePending: true }, notice: `Code envoyé à ${row.signer_email}. Il est valable ${OTP_MINUTES} minutes.` };
}

/** Signature : code vérifié, consentement coché, nom saisi ; PDF scellé, empreintes, copies envoyées. */
export async function signWithCode(id: string, input: { code: unknown; name: unknown; consent: boolean }, meta: { ip: string | null; ua: string | null }): Promise<SignerStep> {
  const row = await readFull(id);
  const settings = await readSettings().catch(() => null);
  const now = new Date();
  if (!row || row.status === "draft") return { ok: false, error: "Document introuvable.", request: null };
  const current = publicOf(row, settings, now);
  if (row.status !== "sent" || current.expired) return { ok: false, error: "Ce document n’est plus à signer.", request: current };
  if (!current.codePending || !row.otp_document_sha256) return { ok: false, error: "Code expiré ou trop d’essais : demandez un nouveau code.", request: { ...current, codePending: false } };
  const signedName = text(input.name, 120);
  if (!input.consent) return { ok: false, error: "Cochez la case pour confirmer que vous signez ce document.", request: current };
  if (!signedName || signedName.length < 2) return { ok: false, error: "Saisissez vos nom et prénom.", request: current };
  const fields = fieldsOf(row.body);
  const finalText = renderDocument(row.body, fields, row.field_values);
  const docSha = documentFingerprint({ title: row.title, text: finalText, signerEmail: row.signer_email });
  // Le texte signé doit être exactement celui pour lequel le code a été envoyé.
  if (docSha !== row.otp_document_sha256 || missingFields(fields, row.field_values).length) return { ok: false, error: "Le document a changé depuis l’envoi du code : demandez un nouveau code.", request: { ...current, codePending: false } };
  if (!otpMatches(input.code, row.otp_hash, id, docSha)) {
    await db().from("signature_requests").update({ otp_attempts: row.otp_attempts + 1 }).eq("id", id).eq("status", "sent");
    await event(id, "code_failed", meta);
    const left = OTP_MAX_ATTEMPTS - row.otp_attempts - 1;
    return { ok: false, error: left > 0 ? `Code incorrect. ${left} essai(s) restant(s).` : "Code incorrect. Demandez un nouveau code.", request: { ...current, codePending: left > 0 } };
  }
  const events = [...await getRequestEvents(id), { kind: "signed", at: now.toISOString(), ip: meta.ip }];
  const pdf = renderSignedPdf({
    title: row.title, text: finalText, agencyName: agencyNameOf(settings), requestId: id, signerName: row.signer_name, signerEmail: row.signer_email,
    signedName, signedAt: now.toISOString(), ip: meta.ip, userAgent: meta.ua, documentSha: docSha, events,
  });
  const { data: signed } = await db().from("signature_requests").update({
    status: "signed", final_text: finalText, document_sha256: docSha, signed_at: now.toISOString(), signed_name: signedName,
    signer_ip: meta.ip?.slice(0, 64) ?? null, signer_user_agent: meta.ua?.slice(0, 400) ?? null, signed_pdf_base64: pdf.toString("base64"), pdf_sha256: sha256(pdf),
    otp_hash: null, closed_at: now.toISOString(), updated_at: now.toISOString(),
  }).eq("id", id).eq("status", "sent").eq("otp_hash", row.otp_hash!).select("id");
  if (!signed?.length) return { ok: false, error: "Signature non enregistrée (déjà signée ou code remplacé). Rechargez la page.", request: current };
  await event(id, "signed", { ...meta, detail: { document_sha256: docSha, pdf_sha256: sha256(pdf), signed_name: signedName } });
  await sendCopies(row, settings, { signedAt: now.toISOString(), docSha, pdf, signerName: row.signer_name });
  return { ok: true, request: { ...current, status: "signed", text: finalText, codePending: false, signedAt: now.toISOString(), documentSha: docSha }, notice: "Document signé. Une copie PDF vous a été envoyée par e-mail." };
}

async function sendCopies(row: RequestRow, settings: SignatureSettings | null, s: { signedAt: string; docSha: string; pdf: Buffer; signerName: string }) {
  const sender = senderOf(settings);
  const attachment = { filename: pdfFilename(row.title, s.signedAt), base64: s.pdf.toString("base64") };
  const agencyCopy = settings?.notify_email ?? settings?.reply_to ?? null;
  const targets = [{ to: row.signer_email, toAgency: false }, ...(agencyCopy ? [{ to: agencyCopy, toAgency: true }] : [])];
  for (const target of targets) {
    const mail = signedEmail({ title: row.title, signerName: s.signerName, agencyName: agencyNameOf(settings), signedAt: s.signedAt, documentSha: s.docSha, toAgency: target.toAgency });
    try {
      await sendEmail({ to: target.to, subject: mail.subject, text: mail.text, attachment, idempotencyKey: `signature-copy-${row.id}-${target.toAgency ? "agency" : "signer"}`, ...(sender.from ? { from: sender.from } : {}), replyTo: sender.replyTo });
      await event(row.id, "copy_sent", { detail: { to: target.to } });
    } catch { await event(row.id, "copy_failed", { detail: { to: target.to } }); }
  }
}

export async function declineBySigner(id: string, reason: unknown, meta: { ip: string | null; ua: string | null }): Promise<SignerStep> {
  const row = await readFull(id);
  const settings = await readSettings().catch(() => null);
  if (!row || row.status === "draft") return { ok: false, error: "Document introuvable.", request: null };
  const now = new Date();
  const why = typeof reason === "string" ? reason.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 500) || null : null;
  const { data } = await db().from("signature_requests").update({ status: "declined", declined_reason: why, otp_hash: null, closed_at: now.toISOString(), updated_at: now.toISOString() }).eq("id", id).eq("status", "sent").select("id");
  if (!data?.length) return { ok: false, error: "Ce document n’est plus à signer.", request: publicOf(row, settings, now) };
  await event(id, "declined", { ...meta, detail: why ? { reason: why } : {} });
  const notify = settings?.notify_email ?? settings?.reply_to ?? null;
  if (notify && emailSendingStatus().enabled) {
    const sender = senderOf(settings);
    await sendEmail({ to: notify, subject: `Refusé : ${row.title} (${row.signer_name})`.slice(0, 200), text: `${row.signer_name} a refusé de signer « ${row.title} ».${why ? `\n\nMotif indiqué : ${why}` : ""}`, idempotencyKey: `signature-declined-${id}`, ...(sender.from ? { from: sender.from } : {}) }).catch(() => undefined);
  }
  return { ok: true, request: { ...publicOf(row, settings, now), status: "declined" }, notice: "Votre refus a été transmis à l’expéditeur." };
}

export async function signerPdf(id: string): Promise<{ filename: string; pdf: Buffer } | null> {
  return adminSignedPdf(id);
}

// --- Passage planifié : relances et expiration ------------------------------------------------------------------------------

export async function runSignaturesTick(now: Date): Promise<{ disabled?: true; reminded: number; expired: number; failed: number }> {
  const { data, error } = await db().from("signature_requests").select(REQUEST_COLUMNS).eq("status", "sent").order("sent_at").limit(200);
  if (error) {
    if (missingTable(error)) return { disabled: true, reminded: 0, expired: 0, failed: 0 };
    throw new Error("signatures_unavailable");
  }
  const rows = (data ?? []) as RequestRow[];
  if (!rows.length) return { reminded: 0, expired: 0, failed: 0 };
  const settings = await readSettings().catch(() => null);
  const sender = senderOf(settings);
  let reminded = 0, expired = 0, failed = 0;
  for (const row of rows) {
    if (isExpired(row, now)) {
      const { data: done } = await db().from("signature_requests").update({ status: "expired", otp_hash: null, closed_at: now.toISOString(), updated_at: now.toISOString() }).eq("id", row.id).eq("status", "sent").select("id");
      if (done?.length) { expired++; await event(row.id, "expired"); }
      continue;
    }
    if (!reminderDue(row, now) || !emailSendingStatus().enabled) continue;
    const link = linkFor(row.id);
    if (!link || !row.expires_at) continue;
    const step = row.reminders_sent + 1;
    const { data: claimed } = await db().from("signature_requests").update({ reminders_sent: step, last_reminder_at: now.toISOString() }).eq("id", row.id).eq("status", "sent").eq("reminders_sent", row.reminders_sent).select("id");
    if (!claimed?.length) continue;
    const mail = invitationEmail({ title: row.title, signerName: row.signer_name, agencyName: agencyNameOf(settings), link, message: null, expiresAt: row.expires_at, reminder: step });
    try {
      await sendEmail({ to: row.signer_email, subject: mail.subject, text: mail.text, idempotencyKey: `signature-reminder-${row.id}-${step}`, ...(sender.from ? { from: sender.from } : {}), replyTo: sender.replyTo });
      reminded++;
      await event(row.id, "reminder", { detail: { step } });
    } catch {
      failed++;
      await db().from("signature_requests").update({ reminders_sent: row.reminders_sent, last_reminder_at: row.last_reminder_at }).eq("id", row.id).eq("status", "sent");
    }
  }
  if (reminded || expired) await writeAudit(SYSTEM, { action: "signatures.tick", resource_type: "signature_request", resource_id: null, metadata: { reminded, expired, failed } }).catch(() => undefined);
  return { reminded, expired, failed };
}

export const SIGNATURE_SETTINGS_FIELDS = SETTINGS_FIELDS;
