import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { normalizeEmail } from "@/lib/emailing/policy";
import { recordEmailEvent } from "@/lib/emailing/service";
import { handleProspectingReply } from "./reply-service";
import { deliveryFailureFromMail, inboundEventId, listMailboxes, type Mailbox, type MailServer } from "./mailbox";

// Lecture des boîtes de prospection en IMAP (boîte commune et boîte de chaque client) (à chaque passage de l'Agent Envoi prospection, toutes les 15 min) :
// réponses (« STOP » → exclusion définitive, vraie réponse → fin de séquence), réponses automatiques (consignées) et
// avis de non-remise (rebond définitif → exclusion globale + compté dans la réputation qui déclenche l'arrêt d'urgence).
// Rien n'est modifié dans la boîte : pas de message marqué lu, déplacé ni supprimé. Chaque message n'est traité qu'une
// fois (journal email_events, fournisseur « imap ») ; un échec de traitement est retenté au passage suivant.
const db = () => getSupabaseServerClient() as unknown as SupabaseClient;
const LOOKBACK_DAYS = 3;
const MAX_PER_RUN = 30;
const MAX_SIZE = 2_000_000;

export type MailboxSyncResult = { disabled: true } | { checked: number; replies: number; stops: number; bounces: number; ignored: number; errors: number };

const headerText = (parsed: ParsedMail, name: string) => { const value = parsed.headers.get(name); return typeof value === "string" ? value.slice(0, 200) : null; };

async function originalMessageId(recipient: string, fromReport: string | null): Promise<string | null> {
  if (fromReport) return fromReport;
  const { data } = await db().from("acquisition_messages").select("provider_message_id").eq("recipient_email", recipient).eq("state", "sent").order("sent_at", { ascending: false }).limit(1);
  return ((data ?? [])[0] as { provider_message_id?: string | null } | undefined)?.provider_message_id ?? null;
}

async function handleMessage(parsed: ParsedMail, eventId: string, own: string, now: Date): Promise<"reply" | "stop" | "bounce" | "ignored"> {
  const from = normalizeEmail(parsed.from?.value?.[0]?.address ?? "");
  const subject = (parsed.subject ?? "").replace(/[\r\n\t]+/g, " ").slice(0, 300);
  const occurredAt = parsed.date && !Number.isNaN(parsed.date.getTime()) ? parsed.date.toISOString() : now.toISOString();
  const failure = deliveryFailureFromMail(parsed);
  if (failure) {
    const providerMessageId = await originalMessageId(failure.recipient, failure.originalMessageId);
    if (failure.permanent) {
      // Plus aucun envoi vers cette adresse : messages en file (relance comprise) annulés.
      await db().from("acquisition_messages").update({ state: "cancelled", cancelled_reason: "hard_bounce", updated_at: now.toISOString() }).eq("recipient_email", failure.recipient).in("state", ["draft", "approved"]);
    }
    await recordEmailEvent("imap", eventId, {
      type: failure.permanent ? "email.bounced" : "email.delivery_delayed", providerMessageId, emails: [failure.recipient], occurredAt,
      detail: `${failure.permanent ? "Permanent" : "Transient"} / ${failure.status}`, suppress: failure.permanent ? "hard_bounce" : null,
    });
    return "bounce";
  }
  if (!from || from === own) { await recordEmailEvent("imap", eventId, { type: "email.received", providerMessageId: null, emails: [], occurredAt, detail: "ignored", suppress: null }); return "ignored"; }
  const to = (Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : []).flatMap((group) => group.value.map((v) => normalizeEmail(v.address ?? ""))).filter((v): v is string => Boolean(v)).slice(0, 10);
  // Rattachée seulement aux messages partis de CETTE boîte : une réponse à Jrenov n'arrête jamais la séquence d'un autre client.
  const outcome = await handleProspectingReply({ emailId: null, from, to, subject }, now, { text: parsed.text?.slice(0, 50_000) ?? null, autoSubmitted: headerText(parsed, "auto-submitted") }, own);
  // Une adresse inconnue (courrier sans lien avec la prospection) n'est pas conservée.
  await recordEmailEvent("imap", eventId, { type: "email.received", providerMessageId: null, emails: outcome.matched ? [from] : [], occurredAt, detail: outcome.matched ? outcome.kind : "unmatched", suppress: null });
  return outcome.matched ? (outcome.kind === "stop" ? "stop" : outcome.kind === "reply" ? "reply" : "ignored") : "ignored";
}

type Counts = { checked: number; replies: number; stops: number; bounces: number; ignored: number; errors: number };

/** Lit chaque boîte de prospection (messages des 3 derniers jours encore non traités). Aucune boîte lisible : rien. */
export async function syncProspectingMailbox(now = new Date(), env = process.env): Promise<MailboxSyncResult> {
  const boxes = listMailboxes(env).filter((box) => box.imap);
  if (!boxes.length) return { disabled: true };
  const result: Counts = { checked: 0, replies: 0, stops: 0, bounces: 0, ignored: 0, errors: 0 };
  // Une boîte injoignable n'empêche pas de lire les autres (elle sera relue au passage suivant).
  for (const box of boxes) await syncOneMailbox(box, box.imap!, result, now).catch(() => { result.errors++; console.error("[acquisition] Lecture d'une boîte de prospection impossible."); });
  return result;
}

async function syncOneMailbox(box: Mailbox, config: MailServer, result: Counts, now: Date): Promise<void> {
  const client = new ImapFlow({ host: config.host, port: config.port, secure: config.secure, auth: { user: config.username, pass: config.password }, logger: false, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000 });
  client.on("error", () => { /* coupure réseau : le passage suivant reprendra */ });
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      const uidValidity = client.mailbox ? client.mailbox.uidValidity : BigInt(0);
      const found = await client.search({ since: new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000) }, { uid: true });
      const uids = (found || []).slice(-200);
      if (!uids.length) return;
      const candidates: { uid: number; eventId: string; size: number }[] = [];
      for await (const msg of client.fetch(uids, { uid: true, envelope: true, size: true }, { uid: true })) candidates.push({ uid: msg.uid, eventId: inboundEventId(msg.envelope?.messageId, uidValidity, msg.uid), size: msg.size ?? 0 });
      const done = new Set<string>();
      for (let i = 0; i < candidates.length; i += 100) {
        const { data, error } = await db().from("email_events").select("provider_event_id").eq("provider", "imap").in("provider_event_id", candidates.slice(i, i + 100).map((c) => c.eventId));
        if (error) throw new Error("email_events_unavailable");
        for (const row of (data ?? []) as { provider_event_id: string }[]) done.add(row.provider_event_id);
      }
      const own = box.address;
      for (const candidate of candidates.filter((c) => !done.has(c.eventId) && c.size <= MAX_SIZE).slice(0, MAX_PER_RUN)) {
        result.checked++;
        try {
          const msg = await client.fetchOne(String(candidate.uid), { uid: true, source: true }, { uid: true });
          if (!msg || !msg.source) { result.errors++; continue; }
          const kind = await handleMessage(await simpleParser(msg.source, { skipHtmlToText: false, skipTextLinks: true }), candidate.eventId, own, now);
          if (kind === "reply") result.replies++; else if (kind === "stop") result.stops++; else if (kind === "bounce") result.bounces++; else result.ignored++;
        } catch { result.errors++; } // retenté au passage suivant (rien n'est enregistré)
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => undefined); }
}

/** Vérifie la connexion et l'identification IMAP (aucun message lu ni modifié). */
export async function verifyImap(config: MailServer | null): Promise<{ ok: true } | { ok: false; kind: "not_configured" | "unauthorized" | "unavailable" }> {
  if (!config) return { ok: false, kind: "not_configured" };
  const client = new ImapFlow({ host: config.host, port: config.port, secure: config.secure, auth: { user: config.username, pass: config.password }, logger: false, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });
  client.on("error", () => undefined);
  try { await client.connect(); await client.logout().catch(() => undefined); return { ok: true }; }
  catch (error) { return { ok: false, kind: (error as { authenticationFailed?: unknown })?.authenticationFailed ? "unauthorized" : "unavailable" }; }
}

/** Dossier des messages envoyés de la boîte : attribut IMAP \\Sent, sinon un nom courant (« Sent », « Envoyés »…). */
export function sentFolderPath(folders: { path: string; specialUse?: string | null; name?: string }[]): string | null {
  const special = folders.find((f) => f.specialUse === "\\Sent");
  if (special) return special.path;
  const named = folders.find((f) => /^(sent|sent items|sent messages|envoy[ée]s|[ée]l[ée]ments envoy[ée]s)$/i.test((f.name ?? f.path.split(/[./]/).pop() ?? "").trim()));
  return named?.path ?? null;
}

/**
 * Dépose une copie d'un e-mail de prospection envoyé en SMTP dans le dossier « Envoyés » de la boîte (IMAP APPEND),
 * comme le ferait un logiciel de messagerie : le client voit ses envois dans sa boîte. Marqué lu. Échec sans effet
 * sur l'envoi (best effort) ; rien n'est journalisé.
 */
export async function copyToSentFolder(config: MailServer | null, raw: Buffer | null): Promise<boolean> {
  if (!config || !raw?.length) return false;
  const client = new ImapFlow({ host: config.host, port: config.port, secure: config.secure, auth: { user: config.username, pass: config.password }, logger: false, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });
  client.on("error", () => undefined);
  try {
    await client.connect();
    const path = sentFolderPath(await client.list()) ?? "Sent";
    await client.append(path, raw, ["\\Seen"]);
    return true;
  } catch { return false; }
  finally { await client.logout().catch(() => undefined); }
}
