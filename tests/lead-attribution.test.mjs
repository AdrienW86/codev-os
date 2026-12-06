import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { loadTs } from "./helpers/load-ts.mjs";

const a = loadTs("lib/leads/attribution.ts");
const oc = loadTs("lib/ads/offline-conversions.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const OWN = ["jrenov.com"];

test("origine : champs à plat, objet attribution ou paramètres de la page d'arrivée ; page gardée sans paramètres", () => {
  const nested = a.readAttribution({ attribution: { gclid: "Cj0KCQiA_abc-123", utm_source: "Google", utm_medium: "CPC", landing_url: "https://www.jrenov.com/couverture?gclid=x&email=a@b.fr", referrer: "https://www.google.fr/search?q=x", ad_consent: "granted" } });
  assert.equal(nested.gclid, "Cj0KCQiA_abc-123");
  assert.equal(nested.utm_source, "google");
  assert.equal(nested.landing_url, "https://www.jrenov.com/couverture");
  assert.equal(nested.referrer_host, "google.fr");
  assert.equal(nested.ad_consent, "granted");
  const fromPage = a.readAttribution({ page_url: "https://www.jrenov.com/devis?utm_source=gbp&utm_medium=organic&wbraid=WBRAID_0123456789" });
  assert.equal(fromPage.utm_source, "gbp");
  assert.equal(fromPage.wbraid, "WBRAID_0123456789");
  const junk = a.readAttribution({ gclid: "<script>", referrer: "javascript:alert(1)", ad_consent: "yes", utm_source: "x".repeat(500) });
  assert.equal(junk.gclid, null); assert.equal(junk.referrer_host, null); assert.equal(junk.ad_consent, "unknown"); assert.equal(junk.utm_source.length, 120);
  assert.deepEqual(plain(a.readAttribution(null)), plain(a.EMPTY_ATTRIBUTION));
});

test("canal : clic Ads, fiche Google, réseaux, naturel, e-mail, autre site, direct, inconnu", () => {
  const c = (raw, source = "form") => a.classifyChannel(a.readAttribution(raw), source, OWN);
  assert.equal(c({ gclid: "Cj0KCQiA_abc-123" }), "google_ads");
  assert.equal(c({ utm_source: "google", utm_medium: "cpc" }), "google_ads");
  assert.equal(c({ utm_source: "google", utm_medium: "organic", utm_campaign: "gbp" }), "google_business");
  assert.equal(c({ referrer: "https://maps.google.com/" }), "google_business");
  assert.equal(c({ utm_source: "facebook", utm_medium: "social" }), "social");
  assert.equal(c({ referrer: "https://l.facebook.com/" }), "social");
  assert.equal(c({ referrer: "https://www.google.fr/" }), "organic");
  assert.equal(c({ utm_source: "newsletter", utm_medium: "email" }), "email");
  assert.equal(c({ referrer: "https://www.pagesjaunes.fr/" }), "referral");
  assert.equal(c({ referrer: "https://www.jrenov.com/blog", landing_url: "https://www.jrenov.com/" }), "direct", "passage interne au site : pas une origine");
  assert.equal(c({ message: "x" }), "unknown", "site qui n'envoie aucun relevé : inconnu, jamais deviné");
  assert.equal(c({}, "manual"), "manual");
  assert.equal(c({}, "email"), "email");
});

test("montant saisi : formats français, vide autorisé, illisible refusé", () => {
  assert.deepEqual(plain(a.parseAmount("2 450,50 €")), { ok: true, value: 2450.5 });
  assert.deepEqual(plain(a.parseAmount("")), { ok: true, value: null });
  assert.equal(a.parseAmount("12abc").ok, false);
  assert.equal(a.parseAmount("-5").ok, false);
});

test("bilan par canal : indésirables écartés, coût par demande et par client gagné quand la dépense est connue", () => {
  const rows = a.resultsByChannel([
    { channel: "google_ads", state: "won", won_amount_eur: "3000", quote_sent_at: "2026-12-01" },
    { channel: "google_ads", state: "contacted", won_amount_eur: null, quote_sent_at: "2026-12-02" },
    { channel: "google_ads", state: "ready", won_amount_eur: null },
    { channel: "google_ads", state: "spam", won_amount_eur: null },
    { channel: "organic", state: "won", won_amount_eur: 1200 },
    { channel: null, state: "ready", won_amount_eur: null },
  ], { google_ads: 900 });
  const ads = rows.find((r) => r.channel === "google_ads");
  assert.deepEqual(plain(ads), { channel: "google_ads", leads: 3, quotes: 2, won: 1, revenue: 3000, spend: 900, costPerLead: 300, costPerWon: 900 });
  assert.equal(rows.find((r) => r.channel === "organic").costPerWon, null);
  assert.equal(rows.find((r) => r.channel === "unknown").leads, 1);
  const spendOnly = a.resultsByChannel([], { google_ads: 250 });
  assert.deepEqual(plain(spendOnly[0]), { channel: "google_ads", leads: 0, quotes: 0, won: 0, revenue: 0, spend: 250, costPerLead: null, costPerWon: null });
});

const ACTION = "customers/1234567890/conversionActions/987654";
const NOW = new Date("2026-12-06T12:00:00Z");
const lead = (over = {}) => ({ id: "11111111-2222-4333-8444-555555555555", state: "contacted", received_at: "2026-12-04T09:15:00Z", won_at: null, won_amount_eur: null,
  contact_email: " Marie.Durand@GMail.com ", contact_phone: "06 12 34 56 78", gclid: null, gbraid: null, wbraid: null, ad_consent: "granted", ...over });
const sha = (v) => createHash("sha256").update(v).digest("hex");

test("conversion hors ligne : consentement exigé, identifiant de clic prioritaire, e-mail et téléphone hachés et normalisés", () => {
  assert.equal(oc.buildClickConversion({ lead: lead({ ad_consent: "unknown" }), kind: "lead", action: ACTION, now: NOW }).reason, "no_ad_consent");
  assert.equal(oc.buildClickConversion({ lead: lead({ state: "spam" }), kind: "lead", action: ACTION, now: NOW }).reason, "spam");
  assert.equal(oc.buildClickConversion({ lead: lead(), kind: "lead", action: "customers/1/conversionActions/x", now: NOW }).reason, "action_missing");
  assert.equal(oc.buildClickConversion({ lead: lead({ received_at: "2026-08-01T00:00:00Z" }), kind: "lead", action: ACTION, now: NOW }).reason, "click_too_old");
  assert.equal(oc.buildClickConversion({ lead: lead({ contact_email: null, contact_phone: null }), kind: "lead", action: ACTION, now: NOW }).reason, "no_identifier");
  const byUser = oc.buildClickConversion({ lead: lead(), kind: "lead", action: ACTION, now: NOW });
  assert.equal(byUser.matchedBy, "user_data");
  assert.equal(byUser.conversion.conversionDateTime, "2026-12-04 10:15:00+01:00");
  assert.equal(byUser.conversion.orderId, "11111111-2222-4333-8444-555555555555:lead");
  assert.deepEqual(plain(byUser.conversion.userIdentifiers), [
    { hashedEmail: sha("mariedurand@gmail.com"), userIdentifierSource: "FIRST_PARTY" },
    { hashedPhoneNumber: sha("+33612345678"), userIdentifierSource: "FIRST_PARTY" },
  ]);
  assert.deepEqual(plain(byUser.conversion.consent), { adUserData: "GRANTED" });
  assert.equal(byUser.conversion.conversionValue, undefined);
  assert.doesNotMatch(JSON.stringify(byUser.conversion), /Marie|06 12|gmail/i, "aucune donnée en clair");
  const byClick = oc.buildClickConversion({ lead: lead({ gclid: "Cj0KCQiA_abc-123", gbraid: "GBRAID_0123456789" }), kind: "lead", action: ACTION, now: NOW });
  assert.equal(byClick.matchedBy, "click_id");
  assert.equal(byClick.conversion.gclid, "Cj0KCQiA_abc-123");
  assert.equal(byClick.conversion.gbraid, undefined, "un seul identifiant de clic");
});

test("signature : montant obligatoire, valeur en euros, date de signature (heure d'été gérée)", () => {
  assert.equal(oc.buildClickConversion({ lead: lead({ state: "won", won_at: "2026-12-05T08:00:00Z" }), kind: "won", action: ACTION, now: NOW }).reason, "no_amount");
  const won = oc.buildClickConversion({ lead: lead({ state: "won", won_at: "2026-12-05T08:00:00Z", won_amount_eur: "4500.00" }), kind: "won", action: ACTION, now: NOW });
  assert.equal(won.conversion.conversionValue, 4500);
  assert.equal(won.conversion.currencyCode, "EUR");
  assert.equal(won.conversion.orderId.endsWith(":won"), true);
  assert.equal(oc.adsDateTime(new Date("2026-07-01T10:00:00Z")), "2026-07-01 12:00:00+02:00");
});

test("réponse Google : erreur partielle lue en code court ; « déjà importée » vaut succès ; actions d'import figées", () => {
  assert.equal(oc.uploadErrorCode({ results: [{}] }), null);
  assert.equal(oc.uploadErrorCode({ partialFailureError: { message: "x", details: [{ errors: [{ errorCode: { conversionUploadError: "CLICK_NOT_FOUND" } }] }] } }), "CLICK_NOT_FOUND");
  assert.ok(oc.ALREADY_UPLOADED.has("CLICK_CONVERSION_ALREADY_EXISTS"));
  assert.ok(!oc.PERMANENT_UPLOAD_ERRORS.has("TOO_RECENT_EVENT"));
  assert.equal(oc.normalizeEmailForAds("Jean.Dupont@orange.fr"), "jean.dupont@orange.fr");
  assert.equal(oc.phoneE164("+33 6 12 34 56 78"), "+33612345678");
  assert.equal(oc.phoneE164("12"), null);
  const create = oc.importActionCreate(oc.IMPORT_ACTION_TEMPLATES[1]);
  assert.equal(create.type, "UPLOAD_CLICKS"); assert.equal(create.category, "CONVERTED_LEAD"); assert.equal(create.valueSettings.alwaysUseDefaultValue, false);
});
