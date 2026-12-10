import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/signatures/model.ts");
const t = loadTs("lib/signatures/templates.ts");
const reportsPdf = loadTs("lib/reports/pdf.ts", { "./email-preview": { reportClientContentSchema: { parse: (v) => v } } });
const pdf = loadTs("lib/signatures/pdf.ts", { "@/lib/reports/pdf": reportsPdf });
const json = (value) => JSON.parse(JSON.stringify(value));
const ENV = { PUBLICATION_CREDENTIALS_KEY: Buffer.alloc(32, 7).toString("base64") };
const ID = "11111111-2222-4333-8444-555555555555";

test("modèle : champs agence, signataire et réglages reconnus dans l’ordre, sans doublon", () => {
  const parsed = m.parseTemplate("Entre {{@agence_nom}} et {{?Raison sociale du client}} (SIRET {{?SIRET du client}}), prix {{Prix mensuel HT}} dès le {{Date de début}}. Rappel : {{?Raison sociale du client}}.");
  assert.equal(parsed.ok, true);
  assert.deepEqual(json(parsed.fields), [
    { key: "agence_nom", label: "Raison sociale de l’agence", by: "settings", kind: "text" },
    { key: "raison_sociale_du_client", label: "Raison sociale du client", by: "signer", kind: "text" },
    { key: "siret_du_client", label: "SIRET du client", by: "signer", kind: "siret" },
    { key: "prix_mensuel_ht", label: "Prix mensuel HT", by: "agency", kind: "text" },
    { key: "date_de_debut", label: "Date de début", by: "agency", kind: "date" },
  ]);
  assert.equal(m.parseTemplate("{{@inconnu}} texte assez long").ok, false);
  assert.equal(m.parseTemplate("{{Prix}} puis {{?Prix}} texte").ok, false, "un champ ne peut pas appartenir aux deux parties");
  assert.equal(m.parseTemplate("{{Prix texte non fermé").ok, false);
  assert.equal(m.parseTemplate("{{agence nom}} texte").ok, false, "libellé réservé aux réglages");
});

test("modèles fournis : tous valides, identité de l’agence reprise des réglages, engagements remplis par l’agence", () => {
  assert.ok(t.BUILTIN_TEMPLATES.length >= 3);
  for (const template of t.BUILTIN_TEMPLATES) {
    const parsed = m.parseTemplate(template.body);
    assert.equal(parsed.ok, true, template.key);
    const by = (key) => parsed.fields.find((f) => f.key === key)?.by;
    assert.equal(by("agence_siret"), "settings");
    assert.ok(parsed.fields.some((f) => f.by === "signer" && f.kind === "siret"), `${template.key} : SIRET complété par le signataire`);
    assert.ok(parsed.fields.some((f) => f.by === "agency"), `${template.key} : au moins un engagement rempli par l’agence`);
    assert.match(template.body, /1366 et 1367 du Code civil/);
  }
});

test("pouvoir INPI : entreprise individuelle, trois modifications à cocher, rien d’autre", () => {
  const template = t.builtinTemplate("pouvoir-inpi-ei");
  const { fields } = m.parseTemplate(template.body);
  assert.deepEqual(json(fields.filter((f) => f.kind === "yesno").map((f) => f.key)), ["changement_de_nom_commercial_oui_non", "modification_de_l_activite_oui_non", "changement_d_adresse_oui_non"]);
  assert.ok(fields.filter((f) => f.kind === "yesno").every((f) => f.by === "agency"), "l’étendue du pouvoir est fixée par l’agence");
  assert.match(template.body, /n’est autorisé à accomplir aucune autre formalité/);
  assert.deepEqual(json(m.cleanValue("yesno", "Oui")), { ok: true, value: "oui" });
  assert.equal(m.cleanValue("yesno", "peut-être").ok, false);
  const f = fields.find((x) => x.key === "changement_d_adresse_oui_non");
  assert.equal(m.renderDocument("{{Changement d’adresse (oui/non)}}", [f], { [f.key]: "non" }), "NON");
});

test("valeurs : dates, SIRET (clé de Luhn), e-mails et caractères de contrôle", () => {
  assert.deepEqual(json(m.cleanValue("date", "05/01/2027")), { ok: true, value: "2027-01-05" });
  assert.deepEqual(json(m.cleanValue("date", "2027-02-30")), { ok: false, error: "date invalide." });
  assert.deepEqual(json(m.cleanValue("siret", "732 829 320 00074")), { ok: true, value: "73282932000074" });
  assert.equal(m.cleanValue("siret", "73282932000075").ok, false);
  assert.deepEqual(json(m.cleanValue("email", " Contact@Exemple.FR ")), { ok: true, value: "contact@exemple.fr" });
  assert.deepEqual(json(m.cleanValue("text", "  Société‮  Martin\n ")), { ok: true, value: "Société Martin" });
  assert.deepEqual(json(m.cleanValue("text", "   ")), { ok: true, value: null });
  assert.equal(m.cleanValue("text", "x".repeat(601)).ok, false);
});

test("rendu : champ vide signalé dans l’aperçu, valeurs mises en forme, texte final sans trou", () => {
  const body = "{{?Raison sociale du client}} · {{?SIRET du client}} · {{Date de début}} · {{@agence_nom}}";
  const { fields } = m.parseTemplate(body);
  assert.equal(m.renderDocument(body, fields, {}), "[à compléter : Raison sociale du client] · [à compléter : SIRET du client] · [à compléter : Date de début] · [à compléter : Raison sociale de l’agence]");
  const values = { raison_sociale_du_client: "Toitures Martin", siret_du_client: "73282932000074", date_de_debut: "2027-01-05", ...m.settingsValues({ agency_name: "CODE-V" }) };
  assert.equal(m.renderDocument(body, fields, values), "Toitures Martin · 732 829 320 00074 · 05/01/2027 · CODE-V");
  assert.deepEqual(m.missingFields(fields, values).length, 0);
  assert.deepEqual(json(m.missingFields(fields, { raison_sociale_du_client: "X" }, "signer").map((f) => f.key)), ["siret_du_client"]);
  const form = { f_raison_sociale_du_client: "Toitures Martin", f_siret_du_client: "123" };
  const read = m.readFieldForm(fields, "signer", (k) => form[k]);
  assert.deepEqual(json(read.values), { raison_sociale_du_client: "Toitures Martin" });
  assert.equal(read.errors.length, 1);
});

test("empreinte : change dès qu’un caractère du texte, le titre ou le signataire change", () => {
  const a = m.documentFingerprint({ title: "Mandat", text: "Texte", signerEmail: "a@b.fr" });
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.equal(a, m.documentFingerprint({ title: "Mandat", text: "Texte", signerEmail: "a@b.fr" }));
  assert.notEqual(a, m.documentFingerprint({ title: "Mandat", text: "Texte.", signerEmail: "a@b.fr" }));
  assert.notEqual(a, m.documentFingerprint({ title: "Mandat", text: "Texte", signerEmail: "c@b.fr" }));
});

test("lien signé : propre à la demande, refusé s’il est altéré ou sans clé serveur", () => {
  const token = m.signingToken(ID, ENV);
  assert.match(token, /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
  assert.equal(m.readSigningToken(token, ENV), ID);
  assert.equal(m.readSigningToken(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"), ENV), null);
  assert.equal(m.readSigningToken(token.replace(ID, "11111111-2222-4333-8444-555555555556"), ENV), null);
  assert.equal(m.readSigningToken(token, {}), null);
  assert.equal(m.signingToken("pas-un-uuid", ENV), null);
  // Le chemin public exempté de connexion correspond exactement à ces liens.
  const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
  const rule = new RegExp(/\/\^\\\/signer\\\/(.+?)\$\//.exec(proxy)[0].slice(1, -1));
  assert.ok(rule.test(`/signer/${token}`) && rule.test(`/signer/${token}/pdf`));
  assert.ok(!rule.test(`/signer/${token}/autre`) && !rule.test("/signer/x"));
});

test("code à usage unique : six chiffres, lié au document présenté", () => {
  const code = m.newOtp();
  assert.match(code, /^\d{6}$/);
  const sha = "a".repeat(64), hash = m.otpHash(code, ID, sha, ENV);
  assert.equal(m.otpMatches(code, hash, ID, sha, ENV), true);
  assert.equal(m.otpMatches(`${code.slice(0, 3)} ${code.slice(3)}`, hash, ID, sha, ENV), true, "espace toléré");
  assert.equal(m.otpMatches(code, hash, ID, "b".repeat(64), ENV), false, "autre version du document");
  assert.equal(m.otpMatches("12345", hash, ID, sha, ENV), false);
  assert.equal(m.otpMatches(code, null, ID, sha, ENV), false);
});

test("relances : J+3 puis J+7, heures de bureau, jamais après expiration ni au-delà de deux", () => {
  const sent = "2027-01-04T08:00:00Z"; // lundi
  const row = { status: "sent", sent_at: sent, reminders_sent: 0, last_reminder_at: null, expires_at: "2027-02-03T08:00:00Z" };
  assert.equal(m.reminderDue(row, new Date("2027-01-06T10:00:00Z")), false, "avant J+3");
  assert.equal(m.reminderDue(row, new Date("2027-01-07T10:00:00Z")), true);
  assert.equal(m.reminderDue(row, new Date("2027-01-07T20:00:00Z")), false, "21 h à Paris");
  assert.equal(m.reminderDue(row, new Date("2027-01-10T10:00:00Z")), false, "dimanche");
  assert.equal(m.reminderDue({ ...row, reminders_sent: 1, last_reminder_at: "2027-01-07T10:00:00Z" }, new Date("2027-01-09T10:00:00Z")), false, "avant J+7");
  assert.equal(m.reminderDue({ ...row, reminders_sent: 1, last_reminder_at: "2027-01-07T10:00:00Z" }, new Date("2027-01-11T10:00:00Z")), true);
  assert.equal(m.reminderDue({ ...row, reminders_sent: 2 }, new Date("2027-01-20T10:00:00Z")), false);
  assert.equal(m.reminderDue({ ...row, status: "signed" }, new Date("2027-01-07T10:00:00Z")), false);
  assert.equal(m.isExpired(row, new Date("2027-02-03T08:00:01Z")), true);
  assert.equal(m.isExpired({ ...row, status: "signed" }, new Date("2027-03-01T00:00:00Z")), false);
});

test("e-mails : lien, échéance et empreinte ; aucun code dans l’invitation", () => {
  const invite = m.invitationEmail({ title: "Mandat", signerName: "Jean Martin", agencyName: "CODE-V", link: "https://os.exemple.fr/signer/x", message: "Comme convenu.", expiresAt: "2027-02-03T08:00:00Z" });
  assert.match(invite.subject, /^Document à signer : Mandat$/);
  assert.match(invite.text, /https:\/\/os\.exemple\.fr\/signer\/x/);
  assert.match(invite.text, /Comme convenu\./);
  assert.match(m.invitationEmail({ title: "Mandat", signerName: "J", agencyName: "CODE-V", link: "l", message: "Comme convenu.", expiresAt: "2027-02-03T08:00:00Z", reminder: 1 }).subject, /^Rappel/);
  const otp = m.otpEmail({ title: "Mandat", code: "123456", documentSha: "ab".repeat(32) });
  assert.match(otp.text, /123456/);
  assert.match(otp.text, /abababababababab/);
  assert.equal(m.pdfFilename("Mandat de gestion (Jrenov)", "2027-01-05T10:00:00Z"), "mandat-de-gestion-jrenov-signe-2027-01-05.pdf");
});

test("PDF signé : document puis certificat avec empreinte, journal et IP", () => {
  const { fields } = m.parseTemplate(t.BUILTIN_TEMPLATES[0].body);
  const values = Object.fromEntries(fields.map((f) => [f.key, f.kind === "date" ? "2027-01-05" : f.kind === "siret" ? "73282932000074" : `Valeur ${f.label}`]));
  const text = m.renderDocument(t.BUILTIN_TEMPLATES[0].body, fields, values);
  assert.doesNotMatch(text, /à compléter/);
  const out = pdf.renderSignedPdf({
    title: "Mandat de gestion des comptes en ligne", text, agencyName: "CODE-V", requestId: ID, signerName: "Jean Martin", signerEmail: "jean@exemple.fr",
    signedName: "Jean Martin", signedAt: "2027-01-05T10:00:00Z", ip: "203.0.113.7", userAgent: "Mozilla/5.0", documentSha: "c".repeat(64),
    events: [{ kind: "sent", at: "2027-01-04T08:00:00Z", ip: null }, { kind: "signed", at: "2027-01-05T10:00:00Z", ip: "203.0.113.7" }],
  });
  const raw = out.toString("latin1");
  assert.match(raw, /^%PDF-1\.4/);
  assert.match(raw, /%%EOF\n$/);
  const hex = (s) => Buffer.from(s, "latin1").toString("hex");
  assert.ok(raw.includes(hex("Certificat de signature électronique".replace("é", "\xe9"))), "page de certificat");
  assert.ok(raw.includes(hex("c".repeat(64))), "empreinte complète");
  assert.ok(raw.includes(hex("203.0.113.7")), "adresse IP");
  assert.equal(m.sha256(out), m.sha256(pdf.renderSignedPdf({
    title: "Mandat de gestion des comptes en ligne", text, agencyName: "CODE-V", requestId: ID, signerName: "Jean Martin", signerEmail: "jean@exemple.fr",
    signedName: "Jean Martin", signedAt: "2027-01-05T10:00:00Z", ip: "203.0.113.7", userAgent: "Mozilla/5.0", documentSha: "c".repeat(64),
    events: [{ kind: "sent", at: "2027-01-04T08:00:00Z", ip: null }, { kind: "signed", at: "2027-01-05T10:00:00Z", ip: "203.0.113.7" }],
  })), "rendu déterministe");
});

test("migration : RLS, aucun accès anonyme, journal en ajout seul, document signé figé", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20261244000000_signature_documents.sql", import.meta.url), "utf8");
  for (const table of ["signature_settings", "signature_templates", "signature_requests", "signature_events"]) assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`));
  assert.match(sql, /revoke all on public\.signature_settings, public\.signature_templates, public\.signature_requests, public\.signature_events from anon, authenticated/);
  assert.match(sql, /before update or delete on public\.signature_events/);
  assert.match(sql, /document signé : contenu figé/);
});
