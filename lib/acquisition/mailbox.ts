import { normalizeEmail } from "@/lib/emailing/policy";
import type { DnsRecord } from "@/lib/emailing/sender";
import { mailboxEnvSuffix } from "./prospecting-sender";
export { mailboxEnvNames, mailboxEnvSuffix } from "./prospecting-sender";

// Boîte de prospection (Infomaniak ou autre hébergeur) : fonctions pures, aucun accès réseau.
// Quand une boîte est configurée (ACQUISITION_SMTP_*, ou une boîte par client, voir plus bas), la prospection part de cette vraie boîte en SMTP (et plus de
// Resend, dont les règles interdisent les e-mails non sollicités) ; les réponses, les « STOP » et les rebonds sont lus
// dans la même boîte en IMAP (variables ACQUISITION_IMAP_*). Resend reste réservé aux rapports.

type Env = Record<string, string | undefined>;
export type MailServer = { host: string; port: number; secure: boolean; username: string; password: string };
/** Boîte de prospection : envoi (SMTP), lecture des réponses (IMAP, null si non configurée) et adresse d'envoi. */
export type Mailbox = { key: string | null; address: string; domain: string; smtp: MailServer; imap: MailServer | null };

const HOST = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;
/** Serveur Infomaniak, utilisé quand une boîte par client ne précise ni hôte ni port. */
const INFOMANIAK_HOST = "mail.infomaniak.com";

function build(host: string | undefined, portRaw: string | undefined, username: string | undefined, password: string | undefined, tlsPort: number): MailServer | null {
  const h = host?.trim(), port = Number(portRaw), user = username?.trim();
  if (!h || !HOST.test(h) || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !password) return null;
  return { host: h.toLowerCase(), port, secure: port === tlsPort, username: user, password };
}

function server(env: Env, prefix: "ACQUISITION_SMTP" | "ACQUISITION_IMAP", tlsPort: number): MailServer | null {
  return build(env[`${prefix}_HOST`], env[`${prefix}_PORT`], env[`${prefix}_USERNAME`], env[`${prefix}_PASSWORD`], tlsPort);
}

/** Serveur d'envoi (SMTP, port 465 = TLS direct, 587 = STARTTLS) de la boîte commune ; null si incomplet. */
export const smtpServer = (env: Env = process.env) => server(env, "ACQUISITION_SMTP", 465);
/** Serveur de lecture des réponses (IMAP, port 993 = TLS direct) de la boîte commune ; null si incomplet. */
export const imapServer = (env: Env = process.env) => server(env, "ACQUISITION_IMAP", 993);

// ---------------------------------------------------------------------------------------------------------------
// Boîtes par client. Chaque client prospecte depuis SA boîte, sur SON domaine dédié (ex. jrenov-pro.fr pour Jrenov) :
// les variables portent le domaine en suffixe, en majuscules, chaque caractère hors lettre/chiffre devenant « _ ».
//   ACQUISITION_SMTP_USERNAME_JRENOV_PRO_FR et ACQUISITION_SMTP_PASSWORD_JRENOV_PRO_FR (obligatoires)
//   ACQUISITION_SMTP_HOST_…, _PORT_…, ACQUISITION_IMAP_HOST_…, _PORT_…, _USERNAME_…, _PASSWORD_… (facultatifs)
// Par défaut : hôte de la boîte commune sinon mail.infomaniak.com, ports 465 (SMTP) et 993 (IMAP), et l'IMAP reprend
// l'identifiant et le mot de passe SMTP (une boîte Infomaniak a les mêmes). Aucun secret en base.

function mailboxFromServers(key: string | null, smtp: MailServer | null, imap: MailServer | null): Mailbox | null {
  const address = smtp ? normalizeEmail(smtp.username) : null;
  if (!smtp || !address) return null;
  return { key, address, domain: address.split("@")[1], smtp, imap };
}

function keyedMailbox(env: Env, suffix: string): Mailbox | null {
  const v = (name: string) => env[`ACQUISITION_${name}_${suffix}`];
  const smtp = build(v("SMTP_HOST") ?? env.ACQUISITION_SMTP_HOST ?? INFOMANIAK_HOST, v("SMTP_PORT") ?? "465", v("SMTP_USERNAME"), v("SMTP_PASSWORD"), 465);
  if (!smtp) return null;
  const imap = build(v("IMAP_HOST") ?? env.ACQUISITION_IMAP_HOST ?? INFOMANIAK_HOST, v("IMAP_PORT") ?? "993", v("IMAP_USERNAME") ?? smtp.username, v("IMAP_PASSWORD") ?? smtp.password, 993);
  return mailboxFromServers(suffix, smtp, imap);
}

/** Toutes les boîtes configurées : la boîte commune (variables sans suffixe) puis une par domaine de client. */
export function listMailboxes(env: Env = process.env): Mailbox[] {
  const list: Mailbox[] = [];
  const common = mailboxFromServers(null, smtpServer(env), imapServer(env));
  if (common) list.push(common);
  for (const name of Object.keys(env).sort()) {
    const suffix = /^ACQUISITION_SMTP_USERNAME_([A-Z0-9_]{3,120})$/.exec(name)?.[1];
    const box = suffix ? keyedMailbox(env, suffix) : null;
    if (box && !list.some((b) => b.address === box.address)) list.push(box);
  }
  return list;
}

/**
 * Boîte d'un domaine d'envoi : celle de ses variables suffixées, sinon la boîte commune si son adresse est sur ce
 * domaine. Une boîte suffixée dont l'adresse n'est pas sur ce domaine est ignorée (variables mal recopiées).
 */
export function mailboxForDomain(domain: string | null | undefined, env: Env = process.env): Mailbox | null {
  const d = (domain ?? "").trim().toLowerCase();
  const suffix = mailboxEnvSuffix(d);
  if (!suffix) return null;
  const keyed = keyedMailbox(env, suffix);
  if (keyed) return keyed.domain === d ? keyed : null;
  const common = mailboxFromServers(null, smtpServer(env), imapServer(env));
  return common && common.domain === d ? common : null;
}

/** Fournisseur d'envoi de la prospection : SMTP dès qu'une boîte (commune ou d'un client) est configurée, sinon Resend (historique). */
export const prospectingTransport = (env: Env = process.env): "smtp" | "resend" => (listMailboxes(env).length ? "smtp" : "resend");

/** Adresse de la boîte commune (identifiant de connexion). */
export const smtpMailbox = (env: Env = process.env): string | null => { const s = smtpServer(env); return s ? normalizeEmail(s.username) : null; };

/** Envoi de prospection autorisé côté serveur : au moins une boîte SMTP complète ET EMAIL_SENDING_ENABLED=true. */
export function smtpSendingStatus(env: Env = process.env): { enabled: true } | { enabled: false; reason: string } {
  if (!listMailboxes(env).length) return { enabled: false, reason: "Boîte d'envoi incomplète (ACQUISITION_SMTP_HOST, _PORT, _USERNAME, _PASSWORD, ou ACQUISITION_SMTP_USERNAME_<DOMAINE> et _PASSWORD_<DOMAINE>)." };
  if (env.EMAIL_SENDING_ENABLED !== "true") return { enabled: false, reason: "Envoi e-mail désactivé côté serveur (EMAIL_SENDING_ENABLED=true)." };
  return { enabled: true };
}

/** Message-ID stable d'un e-mail de prospection : sert d'identifiant fournisseur et permet de relier un rebond. */
export const prospectingMessageId = (messageId: string, domain: string) => `acq.${messageId.replace(/[^a-z0-9-]/gi, "")}@${domain}`;

/** Identifiant d'événement d'un e-mail reçu (Message-ID, sinon validité+UID), borné à 200 caractères. */
export function inboundEventId(messageId: string | null | undefined, uidValidity: string | number | bigint, uid: number): string {
  const id = (messageId ?? "").replace(/^\s*<|>\s*$/g, "").replace(/[\s\x00-\x1f]/g, "");
  return (id ? `mid:${id}` : `uid:${String(uidValidity)}:${uid}`).slice(0, 200);
}

export type DeliveryFailure = { recipient: string; status: string; permanent: boolean; originalMessageId: string | null };

/**
 * Lit un avis de non-remise (RFC 3464 « message/delivery-status », ou texte d'un MAILER-DAEMON) : destinataire, code
 * d'état et caractère définitif (5.x.x). null si ce n'est pas un échec lisible. Un retard (4.x.x) n'est pas définitif.
 */
export function readDeliveryFailure(input: { from: string | null; subject: string; contentType: string | null; deliveryStatus: string | null; text: string | null; originalHeaders: string | null }): DeliveryFailure | null {
  const report = /multipart\/report/i.test(input.contentType ?? "") || Boolean(input.deliveryStatus);
  const daemon = /^(mailer-daemon|postmaster|mail-daemon)@/i.test(input.from ?? "") || /(undeliver|non remis|non distribu|delivery status notification|returned mail|échec de (la )?remise|delivery (has )?failed|failure notice)/i.test(input.subject);
  if (!report && !daemon) return null;
  const source = input.deliveryStatus ?? input.text ?? "";
  const recipientRaw = /^\s*(?:final|original)-recipient\s*:\s*(?:rfc822\s*;)?\s*<?([^\s<>;]+@[^\s<>;]+)>?/im.exec(source)?.[1]
    ?? (input.deliveryStatus ? null : /<([^\s<>]+@[^\s<>]+)>/.exec(input.text ?? "")?.[1] ?? null);
  const recipient = recipientRaw ? normalizeEmail(recipientRaw) : null;
  if (!recipient) return null;
  const action = /^\s*action\s*:\s*([a-z]+)/im.exec(source)?.[1]?.toLowerCase() ?? null;
  if (action && action !== "failed") return null; // delayed, delivered, relayed… : pas un échec
  const status = /^\s*status\s*:\s*([245]\.\d{1,3}\.\d{1,3})/im.exec(source)?.[1] ?? /\b([45]\.\d{1,3}\.\d{1,3})\b/.exec(source)?.[1] ?? /\b(5\d\d)[ -]/.exec(source)?.[1] ?? "unknown";
  const permanent = status.startsWith("5");
  const originalMessageId = /^message-id\s*:\s*<?([^\s<>]+)>?/im.exec(input.originalHeaders ?? "")?.[1]?.slice(0, 200) ?? null;
  return { recipient, status, permanent, originalMessageId };
}

type ParsedLike = { from?: { value?: { address?: string }[] }; subject?: string; text?: string; headers: Map<string, unknown>; attachments: { contentType: string; content: Buffer | Uint8Array }[] };

/** Avis de non-remise lu dans un e-mail analysé par mailparser (partie delivery-status fusionnée au texte ou jointe). */
export function deliveryFailureFromMail(parsed: ParsedLike): DeliveryFailure | null {
  const part = (pattern: RegExp) => { const found = parsed.attachments.find((a) => pattern.test(a.contentType)); return found ? Buffer.from(found.content).toString("utf8").slice(0, 20_000) : null; };
  const contentType = parsed.headers.get("content-type") as { value?: unknown } | undefined;
  return readDeliveryFailure({
    from: normalizeEmail(parsed.from?.value?.[0]?.address ?? ""), subject: (parsed.subject ?? "").replace(/[\r\n\t]+/g, " ").slice(0, 300),
    contentType: typeof contentType?.value === "string" ? contentType.value : null, deliveryStatus: part(/^message\/(global-)?delivery-status$/i),
    text: parsed.text?.slice(0, 20_000) ?? null, originalHeaders: part(/^(text\/rfc822-headers|message\/rfc822|message\/global)$/i),
  });
}

/** Une entrée TXT est un SPF qui autorise Infomaniak. */
export const spfAllowsInfomaniak = (txt: string[]) => txt.some((value) => /^v=spf1\b/i.test(value) && /include:spf\.infomaniak\.ch\b/i.test(value));

/**
 * Enregistrements DNS attendus pour une boîte Infomaniak, avec l'état constaté : SPF (contrôlé), MX de réception
 * (contrôlé), DKIM (à activer dans le Manager Infomaniak, non contrôlable sans son sélecteur), DMARC (conseillé).
 */
export function infomaniakDnsRecords(domain: string, found: { txt: string[]; mx: string[]; dmarc: string[] }): DnsRecord[] {
  const status = (ok: boolean) => (ok ? "verified" as const : "pending" as const);
  return [
    { record: "SPF", type: "TXT", name: domain, value: "v=spf1 include:spf.infomaniak.ch -all", priority: null, status: status(spfAllowsInfomaniak(found.txt)) },
    { record: "Reception", type: "MX", name: domain, value: "mta-gw.infomaniak.ch", priority: 5, status: status(found.mx.length > 0) },
    { record: "DKIM", type: "TXT", name: `(sélecteur)._domainkey.${domain}`, value: "Manager Infomaniak : Service Mail, puis Signature DKIM, puis Activer", priority: null, status: "not_started" },
    { record: "DMARC", type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none; adkim=s; aspf=s;", priority: null, status: status(found.dmarc.some((v) => /^v=DMARC1\b/i.test(v))) },
  ];
}
