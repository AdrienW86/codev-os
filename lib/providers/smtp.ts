import "server-only";
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { ProviderError } from "@/lib/providers/errors";
import { smtpSendingStatus, type MailServer } from "@/lib/acquisition/mailbox";

// Envoi SMTP depuis la boîte de prospection d'un espace (Infomaniak ou autre ; boîte commune ou boîte du client, voir
// lib/acquisition/mailbox.ts). Double verrou comme Resend : boîte configurée ET EMAIL_SENDING_ENABLED=true. Le mot de passe ne quitte jamais le serveur et n'est jamais journalisé.

const address = /^[^\s@<>()",;:]{1,64}@[^\s@<>()",;:]{1,253}\.[a-z]{2,}$/i;

function transport(config: MailServer) {
  return nodemailer.createTransport({
    host: config.host, port: config.port, secure: config.secure, requireTLS: !config.secure,
    auth: { user: config.username, pass: config.password },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000, logger: false, debug: false,
  });
}

/** Erreur SMTP → catégorie commune (réessai seulement si temporaire). */
function providerError(error: unknown): ProviderError {
  const e = error as { code?: unknown; responseCode?: unknown };
  const code = typeof e?.responseCode === "number" ? e.responseCode : null;
  if (e?.code === "EAUTH") return new ProviderError("smtp", "unauthorized");
  if (e?.code === "ETIMEDOUT" || e?.code === "ESOCKET" || e?.code === "ECONNECTION" || e?.code === "EDNS") return new ProviderError("smtp", "unavailable");
  if (code !== null && code >= 400 && code < 500) return new ProviderError("smtp", code === 421 || code === 450 || code === 451 ? "rate_limited" : "unavailable");
  if (code !== null && code >= 500) return new ProviderError("smtp", "rejected");
  return new ProviderError("smtp", "unavailable");
}

/** Vérifie la connexion et l'identification SMTP (aucun message envoyé). */
export async function verifySmtp(config: MailServer | null): Promise<{ ok: true } | { ok: false; kind: string }> {
  if (!config) return { ok: false, kind: "not_configured" };
  try { await transport(config).verify(); return { ok: true }; }
  catch (error) { return { ok: false, kind: providerError(error).kind }; }
}

export async function sendSmtpEmail(message: { from: string; to: string; subject: string; text: string; replyTo?: string | null; headers?: Record<string, string>; messageId: string }, config: MailServer | null, env = process.env): Promise<{ id: string; raw: Buffer | null }> {
  if (!config || !smtpSendingStatus(env).enabled) throw new ProviderError("smtp", "not_configured");
  if (!address.test(message.to) || (message.replyTo != null && !address.test(message.replyTo)) || /[\r\n\x00]/.test(message.from + message.subject)
    || !/^[^<>]{1,80} <[^<>]+>$/.test(message.from) || !/^[A-Za-z0-9._-]{1,120}@[A-Za-z0-9.-]{3,253}$/.test(message.messageId))
    throw new ProviderError("smtp", "malformed");
  const headers = message.headers ?? {};
  if (Object.entries(headers).some(([name, value]) => !["List-Unsubscribe", "List-Unsubscribe-Post"].includes(name) || /[\r\n\x00]/.test(value) || value.length > 2000))
    throw new ProviderError("smtp", "malformed");
  // Mêmes champs (date comprise) pour l'envoi et pour la copie déposée ensuite dans « Envoyés » de la boîte.
  const mail = {
    from: message.from, to: message.to, subject: message.subject.slice(0, 200), text: message.text.slice(0, 100_000),
    ...(message.replyTo ? { replyTo: message.replyTo } : {}), messageId: `<${message.messageId}>`, headers, date: new Date(),
  };
  try {
    const info = await transport(config).sendMail(mail);
    if (Array.isArray(info.rejected) && info.rejected.length) throw new ProviderError("smtp", "rejected");
    // Copie du message tel qu'envoyé (format brut) ; si sa construction échoue, l'envoi reste valide.
    const raw = await new MailComposer(mail).compile().build().catch(() => null);
    return { id: message.messageId, raw };
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw providerError(error);
  }
}
