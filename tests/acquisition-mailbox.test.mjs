// Prospection depuis une vraie boîte (Infomaniak) : envoi SMTP, lecture IMAP des réponses, « STOP » et avis de non-remise.
import test from "node:test";
import assert from "node:assert/strict";
import { load, src, json } from "./helpers/ts-load.mjs";

const mailbox = load("lib/acquisition/mailbox.ts");
const sender = load("lib/acquisition/prospecting-sender.ts");
const env = { ACQUISITION_SMTP_HOST: "mail.infomaniak.com", ACQUISITION_SMTP_PORT: "465", ACQUISITION_SMTP_USERNAME: "Contact@Agence-CodeV.fr", ACQUISITION_SMTP_PASSWORD: "x",
  ACQUISITION_IMAP_HOST: "mail.infomaniak.com", ACQUISITION_IMAP_PORT: "993", ACQUISITION_IMAP_USERNAME: "contact@agence-codev.fr", ACQUISITION_IMAP_PASSWORD: "x" };

test("configuration de la boîte : complète ou ignorée, TLS selon le port, fournisseur actif", () => {
  assert.deepEqual(json(mailbox.smtpServer(env)), { host: "mail.infomaniak.com", port: 465, secure: true, username: "Contact@Agence-CodeV.fr", password: "x" });
  assert.equal(mailbox.smtpServer({ ...env, ACQUISITION_SMTP_PORT: "587" }).secure, false, "587 = STARTTLS");
  assert.equal(mailbox.imapServer(env).secure, true);
  for (const patch of [{ ACQUISITION_SMTP_PASSWORD: "" }, { ACQUISITION_SMTP_PORT: "abc" }, { ACQUISITION_SMTP_HOST: "pas un hôte" }, { ACQUISITION_SMTP_USERNAME: undefined }])
    assert.equal(mailbox.smtpServer({ ...env, ...patch }), null, JSON.stringify(patch));
  assert.equal(mailbox.prospectingTransport(env), "smtp");
  assert.equal(mailbox.prospectingTransport({}), "resend");
  assert.equal(mailbox.smtpMailbox(env), "contact@agence-codev.fr");
  assert.equal(mailbox.smtpSendingStatus(env).enabled, false, "EMAIL_SENDING_ENABLED requis");
  assert.equal(mailbox.smtpSendingStatus({ ...env, EMAIL_SENDING_ENABLED: "true" }).enabled, true);
  assert.equal(mailbox.prospectingMessageId("0f0e-11", "agence-codev.fr"), "acq.0f0e-11@agence-codev.fr");
  assert.equal(mailbox.inboundEventId("<abc@x.fr>", 7n, 3), "mid:abc@x.fr");
  assert.equal(mailbox.inboundEventId(undefined, 7n, 3), "uid:7:3");
});

test("expéditeur Infomaniak : utilisable seulement avec la boîte SMTP active et exactement son adresse", () => {
  const row = { id: "s1", workspace_id: "w1", provider: "infomaniak", address: "contact@agence-codev.fr", status: "ready", daily_limit: 0, sending_domain: "agence-codev.fr", from_name: "Adrien de CODE-V",
    reply_to: null, legal_name: "CODE-V SAS", legal_address: "1 rue X, 67000 Strasbourg", privacy_url: null, provider_domain_id: null, domain_status: "verified", dns_records: [], domain_checked_at: null, warmup_started_at: null };
  const parsed = sender.prospectingSenderFromRow(row);
  const smtp = { kind: "smtp", mailbox: "contact@agence-codev.fr" };
  assert.equal(sender.resolveProspectingSender(parsed, ["code-v.fr"], smtp).provider, "infomaniak");
  assert.equal(sender.resolveProspectingSender(parsed, ["code-v.fr"], { kind: "smtp", mailbox: "autre@agence-codev.fr" }), null, "adresse ≠ boîte");
  assert.equal(sender.resolveProspectingSender(parsed, ["code-v.fr"]), null, "boîte SMTP retirée : plus d'envoi");
  assert.equal(sender.resolveProspectingSender(sender.prospectingSenderFromRow({ ...row, provider: "resend" }), ["code-v.fr"], smtp), null, "ancien expéditeur Resend : à réenregistrer");
  assert.equal(sender.resolveProspectingSender(parsed, ["agence-codev.fr"], smtp), null, "domaine protégé");
});

test("avis de non-remise : rebond définitif (5.x.x), retard ignoré, réponse ordinaire non prise pour un rebond", () => {
  const dsn = { from: "mailer-daemon@infomaniak.ch", subject: "Undelivered Mail Returned to Sender", contentType: "multipart/report",
    deliveryStatus: "Reporting-MTA: dns; mta.infomaniak.ch\n\nFinal-Recipient: rfc822; Contact@Prospect.fr\nAction: failed\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 user unknown",
    text: "Votre message n'a pas pu être remis.", originalHeaders: "From: x\nMessage-ID: <acq.123@agence-codev.fr>\nSubject: Bonjour" };
  assert.deepEqual(json(mailbox.readDeliveryFailure(dsn)), { recipient: "contact@prospect.fr", status: "5.1.1", permanent: true, originalMessageId: "acq.123@agence-codev.fr" });
  const delayed = mailbox.readDeliveryFailure({ ...dsn, deliveryStatus: dsn.deliveryStatus.replace("Action: failed", "Action: delayed").replace("5.1.1", "4.4.1") });
  assert.equal(delayed, null);
  const soft = mailbox.readDeliveryFailure({ ...dsn, deliveryStatus: dsn.deliveryStatus.replace(/5\.1\.1/g, "4.2.2") });
  assert.equal(soft.permanent, false, "boîte pleine : pas d'exclusion");
  const plain = mailbox.readDeliveryFailure({ from: "mailer-daemon@x.fr", subject: "Delivery Status Notification (Failure)", contentType: "text/plain", deliveryStatus: null, text: "Message to <a@b.fr> failed: 550 5.7.1 rejected", originalHeaders: null });
  assert.equal(plain.recipient, "a@b.fr"); assert.equal(plain.permanent, true);
  assert.equal(mailbox.readDeliveryFailure({ from: "jean@prospect.fr", subject: "Re: Bonjour", contentType: "text/plain", deliveryStatus: null, text: "Merci, rappelez-moi. 5.1.1", originalHeaders: null }), null);
});

test("DNS Infomaniak : SPF et MX contrôlés, DKIM et DMARC affichés", () => {
  assert.equal(mailbox.spfAllowsInfomaniak(["v=spf1 include:spf.infomaniak.ch -all"]), true);
  assert.equal(mailbox.spfAllowsInfomaniak(["google-site-verification=x", "v=spf1 include:_spf.google.com ~all"]), false);
  const records = mailbox.infomaniakDnsRecords("agence-codev.fr", { txt: ["v=spf1 include:spf.infomaniak.ch -all"], mx: [], dmarc: [] });
  assert.deepEqual(json(records.map((r) => [r.record, r.status])), [["SPF", "verified"], ["Reception", "pending"], ["DKIM", "not_started"], ["DMARC", "pending"]]);
  const sanitized = load("lib/emailing/sender.ts").readDnsRecords(json(records));
  assert.equal(sanitized.length, 4, "affichables tels quels");
});

test("envoi et lecture : verrous et garde-fous dans le code", () => {
  const send = src("lib/acquisition/send-service.ts");
  assert.match(send, /sender\.provider === "infomaniak"[\s\S]*sendSmtpEmail/);
  assert.match(send, /prospectingTransport\(\) === "smtp" \? \{ state: "failed", last_error: "interrupted_unknown" \}/, "SMTP : jamais de renvoi d'un envoi interrompu");
  assert.match(send, /syncProspectingMailbox\(now\)/);
  const smtp = src("lib/providers/smtp.ts");
  assert.match(smtp, /smtpSendingStatus\(env\)\.enabled/);
  assert.doesNotMatch(smtp, /console\.(log|error)\([^)]*password/i);
  const sync = src("lib/acquisition/mailbox-sync.ts");
  assert.match(sync, /readOnly: true/, "la boîte n'est jamais modifiée");
  assert.match(sync, /eq\("provider", "imap"\)/, "chaque message traité une seule fois");
  assert.match(sync, /suppress: failure\.permanent \? "hard_bounce" : null/);
  const migration = src("supabase/migrations/20261230000000_email_events_imap.sql");
  assert.match(migration, /check \(provider in \('resend','imap'\)\)/);
  assert.doesNotMatch(migration, /\b(delete|truncate|drop table)\b/i);
  assert.doesNotMatch(src("components/acquisition/prospecting-sender-panel.tsx"), /PASSWORD/);
});

test("boîte par client : variables suffixées par le domaine dédié, défauts Infomaniak, jamais la boîte d'un autre domaine", () => {
  assert.equal(mailbox.mailboxEnvSuffix("Jrenov-Pro.fr"), "JRENOV_PRO_FR");
  assert.equal(mailbox.mailboxEnvSuffix("pas un domaine"), null);
  assert.deepEqual(json(mailbox.mailboxEnvNames("jrenov-pro.fr").required), ["ACQUISITION_SMTP_USERNAME_JRENOV_PRO_FR", "ACQUISITION_SMTP_PASSWORD_JRENOV_PRO_FR"]);
  const jrenov = { ACQUISITION_SMTP_USERNAME_JRENOV_PRO_FR: "Contact@Jrenov-Pro.fr", ACQUISITION_SMTP_PASSWORD_JRENOV_PRO_FR: "y" };
  const both = { ...env, ...jrenov };
  const box = mailbox.mailboxForDomain("jrenov-pro.fr", both);
  assert.equal(box.address, "contact@jrenov-pro.fr");
  assert.deepEqual(json([box.smtp.host, box.smtp.port, box.smtp.secure, box.imap.port, box.imap.username, box.imap.password]), ["mail.infomaniak.com", 465, true, 993, "Contact@Jrenov-Pro.fr", "y"], "IMAP reprend les identifiants SMTP");
  assert.equal(mailbox.mailboxForDomain("agence-codev.fr", both).address, "contact@agence-codev.fr", "boîte commune pour son propre domaine");
  assert.equal(mailbox.mailboxForDomain("jrenov.com", both), null, "aucune boîte pour un autre domaine");
  assert.equal(mailbox.mailboxForDomain("jrenov-pro.fr", env), null, "la boîte commune ne sert jamais un autre domaine");
  assert.equal(mailbox.mailboxForDomain("jrenov-pro.fr", { ACQUISITION_SMTP_USERNAME_JRENOV_PRO_FR: "contact@autre.fr", ACQUISITION_SMTP_PASSWORD_JRENOV_PRO_FR: "y" }), null, "variables mal recopiées : ignorées");
  assert.equal(mailbox.mailboxForDomain("jrenov-pro.fr", { ACQUISITION_SMTP_USERNAME_JRENOV_PRO_FR: "contact@jrenov-pro.fr" }), null, "mot de passe requis");
  assert.deepEqual(json(mailbox.listMailboxes(both).map((b) => b.address)), ["contact@agence-codev.fr", "contact@jrenov-pro.fr"]);
  assert.equal(mailbox.prospectingTransport(jrenov), "smtp", "une boîte de client suffit");
  assert.equal(mailbox.smtpSendingStatus({ ...jrenov, EMAIL_SENDING_ENABLED: "true" }).enabled, true);
  const row = { id: "s", workspace_id: "w", provider: "infomaniak", address: "contact@jrenov-pro.fr", status: "ready", daily_limit: 10, sending_domain: "jrenov-pro.fr", from_name: "Jrenov", legal_name: "Jrenov", legal_address: "Lyon", domain_status: "verified", dns_records: [] };
  const parsed = sender.prospectingSenderFromRow(row);
  const protectedList = ["code-v.fr", "jrenov.com"];
  assert.equal(sender.resolveProspectingSender(parsed, protectedList, { kind: "smtp", mailbox: box.address }).from, "Jrenov <contact@jrenov-pro.fr>");
  assert.equal(sender.resolveProspectingSender(parsed, protectedList, { kind: "smtp", mailbox: null }), null, "sans boîte branchée : aucun envoi");
  assert.equal(sender.resolveProspectingSender(sender.prospectingSenderFromRow({ ...row, address: "contact@jrenov.com", sending_domain: "jrenov.com" }), protectedList, { kind: "smtp", mailbox: "contact@jrenov.com" }), null, "jamais depuis le domaine principal du client");
  const sync = src("lib/acquisition/mailbox-sync.ts");
  assert.match(sync, /listMailboxes\(env\)/, "toutes les boîtes sont lues");
  assert.match(sync, /handleProspectingReply\([^;]*, own\)/, "réponse rattachée à la boîte qui l'a reçue");
  assert.match(src("lib/acquisition/reply-service.ts"), /in\("sender_id", ids\)/);
});

test("avis de non-remise réel analysé par mailparser : destinataire, code et Message-ID d'origine retrouvés", async () => {
  const { simpleParser } = await import("mailparser");
  const raw = ["From: MAILER-DAEMON@mta.infomaniak.ch", "To: contact@agence-codev.fr", "Subject: Undelivered Mail Returned to Sender", "Message-ID: <dsn1@mta>",
    'Content-Type: multipart/report; report-type=delivery-status; boundary="B"', "MIME-Version: 1.0", "", "--B", "Content-Type: text/plain", "", "Your message could not be delivered.", "",
    "--B", "Content-Type: message/delivery-status", "", "Reporting-MTA: dns; mta.infomaniak.ch", "", "Final-Recipient: rfc822; contact@prospect.fr", "Action: failed", "Status: 5.1.1", "",
    "--B", "Content-Type: text/rfc822-headers", "", "From: CODE-V <contact@agence-codev.fr>", "Message-ID: <acq.abc-1@agence-codev.fr>", "Subject: Bonjour", "", "--B--", ""].join("\r\n");
  const failure = mailbox.deliveryFailureFromMail(await simpleParser(Buffer.from(raw)));
  assert.deepEqual(json(failure), { recipient: "contact@prospect.fr", status: "5.1.1", permanent: true, originalMessageId: "acq.abc-1@agence-codev.fr" });
  const reply = await simpleParser(Buffer.from("From: Jean <jean@prospect.fr>\r\nTo: contact@agence-codev.fr\r\nSubject: Re: Bonjour\r\n\r\nSTOP merci\r\n"));
  assert.equal(mailbox.deliveryFailureFromMail(reply), null, "une réponse n'est pas un rebond");
});
