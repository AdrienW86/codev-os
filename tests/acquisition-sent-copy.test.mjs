// Copie des e-mails de prospection envoyés en SMTP dans « Envoyés » de la boîte (le SMTP seul ne la fait pas).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { load, src } from "./helpers/ts-load.mjs";

const require = createRequire(import.meta.url);
const MailComposer = require("nodemailer/lib/mail-composer");
const config = { host: "mail.infomaniak.com", port: 465, secure: true, username: "contact@jrenov-pro.fr", password: "x" };
const message = { from: "Jrenov <contact@jrenov-pro.fr>", to: "contact@exemple.fr", subject: "Couvreur à Lyon", text: "Bonjour,\nTexte.", messageId: "acq.abc@jrenov-pro.fr", headers: { "List-Unsubscribe": "<https://exemple.fr/u>" } };

test("envoi SMTP : la copie brute reprend exactement le message envoyé (Message-ID, date, en-têtes)", async () => {
  const sentMails = [];
  const smtp = load("lib/providers/smtp.ts", {
    nodemailer: { createTransport: () => ({ sendMail: async (mail) => { sentMails.push(mail); return { rejected: [] }; } }) },
    "nodemailer/lib/mail-composer": MailComposer,
  });
  const result = await smtp.sendSmtpEmail(message, config, { EMAIL_SENDING_ENABLED: "true", ACQUISITION_SMTP_HOST: "mail.infomaniak.com", ACQUISITION_SMTP_PORT: "465", ACQUISITION_SMTP_USERNAME: "contact@jrenov-pro.fr", ACQUISITION_SMTP_PASSWORD: "x" });
  assert.equal(result.id, "acq.abc@jrenov-pro.fr");
  const raw = result.raw.toString("utf8");
  assert.match(raw, /Message-ID: <acq\.abc@jrenov-pro\.fr>/i);
  assert.match(raw, /List-Unsubscribe: <https:\/\/exemple\.fr\/u>/);
  assert.match(raw, new RegExp(`Date: ${sentMails[0].date.toUTCString().slice(0, 16)}`));
});

test("dossier « Envoyés » : attribut \\Sent d'abord, sinon nom courant, sinon rien", () => {
  const sync = load("lib/acquisition/mailbox-sync.ts", { imapflow: { ImapFlow: class {} }, mailparser: {}, "@/lib/supabase/server": {}, "@/lib/emailing/service": {}, "./reply-service": {} });
  assert.equal(sync.sentFolderPath([{ path: "INBOX" }, { path: "INBOX.Sent", specialUse: "\\Sent" }, { path: "Sent" }]), "INBOX.Sent");
  assert.equal(sync.sentFolderPath([{ path: "INBOX" }, { path: "Envoyés", name: "Envoyés" }]), "Envoyés");
  assert.equal(sync.sentFolderPath([{ path: "INBOX" }, { path: "Drafts" }]), null);
});

test("le passage d'envoi dépose la copie après l'envoi SMTP réussi, sans bloquer en cas d'échec", () => {
  const code = src("lib/acquisition/send-service.ts");
  const sentAt = code.indexOf('state: "sent", sent_at');
  const copy = code.indexOf("copyToSentFolder(");
  assert.ok(sentAt > 0 && copy > sentAt);
  assert.match(code.slice(copy, copy + 200), /\.catch\(\(\) => false\)/);
});
