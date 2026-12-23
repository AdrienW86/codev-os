import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";
import { createFakeSupabase } from "./helpers/fake-supabase.mjs";

const CLIENT = "11111111-2222-4333-8444-555555555555";
const LEAD = "22222222-3333-4444-8555-666666666666";
const LEAD2 = "33333333-4444-4555-8666-777777777777";
const KEY = "0123456789abcdef0123456789abcdef";
const ADMIN = { kind: "admin", userId: "user_admin" };
const ACTION_LEAD = "customers/1234567890/conversionActions/111";
const ACTION_WON = "customers/1234567890/conversionActions/222";
const plain = (v) => JSON.parse(JSON.stringify(v));

function leadsService(fake, audits = []) {
  const model = loadTs("lib/leads/model.ts");
  return loadTs("lib/leads/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => fake.client },
    "@/lib/core/audit": { writeAudit: async (_actor, entry) => { audits.push(entry); } },
    "@/lib/ai/models": { agentsAiConfigured: () => false },
    "@/lib/ai/metered": { withAiScope: (_s, w) => w(), structuredResponse: async () => ({ value: null }) },
    "@/lib/visual-agent/service": { clientBrandContext: async () => ({ client: { name: "Jrenov", activity: "Couvreur", zone: "Lyon" }, services: [], facts: "", exclusions: [], guidelines: "" }) },
    "@/lib/providers/email": { emailSendingStatus: () => ({ enabled: false, reason: "off" }), sendEmail: async () => ({ id: "x" }) },
    "@/lib/providers/api": { providerJson: async () => ({}) },
    "@/lib/integrations/publications-oauth/config": { oauthBaseUrl: () => "https://os.example.fr" },
    "@/lib/emailing/policy": { isBlockedBy: () => false },
    "@/lib/emailing/sender": { normalizeDomain: (v) => v ?? null, senderFromRow: () => null },
    "@/lib/acquisition/replies": { classifyReply: () => "reply", newReplyText: (t) => t },
    "./model": model,
    "./attribution": loadTs("lib/leads/attribution.ts"),
  });
}

test("formulaire : origine enregistrée avec la demande ; colonne absente → demande enregistrée quand même", async () => {
  const fake = createFakeSupabase({ lead_settings: [{ client_id: CLIENT, enabled: true, form_key: KEY, allowed_origins: ["https://www.jrenov.com"], auto_reply: false, followups: 0 }], leads: [] });
  const service = leadsService(fake);
  const body = { name: "Paul", phone: "0612345678", message: "Toiture à refaire, fuite au salon.", attribution: { gclid: "Cj0KCQiA_abc-123", ad_consent: "granted", landing_url: "https://www.jrenov.com/couverture?gclid=Cj0KCQiA_abc-123" } };
  const r = await service.intakeFormLead({ clientId: CLIENT, key: KEY, origin: "https://www.jrenov.com", ipHash: null, body });
  assert.equal(r.ok, true);
  const row = fake.tables.leads[0];
  assert.equal(row.channel, "google_ads"); assert.equal(row.gclid, "Cj0KCQiA_abc-123"); assert.equal(row.ad_consent, "granted"); assert.equal(row.landing_url, "https://www.jrenov.com/couverture");

  // Base sans la migration 20261241000000 : l'insert avec origine échoue (colonne inconnue), la demande passe sans elle.
  const old = createFakeSupabase({ lead_settings: [{ client_id: CLIENT, enabled: true, form_key: KEY, allowed_origins: ["https://www.jrenov.com"], auto_reply: false, followups: 0 }], leads: [] });
  const insert = old.client.from.bind(old.client);
  old.client.from = (table) => {
    const b = insert(table);
    if (table !== "leads") return b;
    const original = b.insert.bind(b);
    b.insert = (payload) => "channel" in payload ? { select: () => ({ single: async () => ({ data: null, error: { code: "PGRST204", message: "Could not find the 'channel' column" } }) }) } : original(payload);
    return b;
  };
  const r2 = await leadsService(old).intakeFormLead({ clientId: CLIENT, key: KEY, origin: "https://www.jrenov.com", ipHash: null, body });
  assert.equal(r2.ok, true);
  assert.equal(old.tables.leads.length, 1); assert.equal(old.tables.leads[0].channel, undefined);
});

test("résultat : devis puis signature avec montant obligatoire ; bilan par canal avec la dépense Google Ads", async () => {
  const fake = createFakeSupabase({
    leads: [
      { id: LEAD, client_id: CLIENT, state: "contacted", channel: "google_ads", received_at: "2026-12-02T10:00:00Z", won_amount_eur: null },
      { id: LEAD2, client_id: CLIENT, state: "spam", channel: "google_ads", received_at: "2026-12-03T10:00:00Z", won_amount_eur: null },
    ],
    lead_messages: [{ id: "m1", lead_id: LEAD, state: "draft" }],
    metric_snapshots: [
      { client_id: CLIENT, provider: "google-ads", metric_key: "weekly_summary", period_start: "2026-11-29", period_end: "2026-12-05", data: { cost: 250 } },
      { client_id: CLIENT, provider: "google-ads", metric_key: "weekly_summary", period_start: "2026-11-28", period_end: "2026-12-04", data: { cost: 999 } },
      { client_id: CLIENT, provider: "google-ads", metric_key: "weekly_summary", period_start: "2026-11-22", period_end: "2026-11-28", data: { cost: 300 } },
    ],
  });
  const audits = [];
  const service = leadsService(fake, audits);
  assert.equal((await service.setLeadOutcome(ADMIN, LEAD, "won", "")).ok, false, "signature sans montant refusée");
  assert.equal((await service.setLeadOutcome(ADMIN, LEAD, "quote", "3 200")).ok, true);
  assert.equal(fake.tables.leads[0].quote_amount_eur, 3200);
  assert.equal(fake.tables.lead_messages[0].state, "draft", "un devis n'annule pas les échanges");
  assert.equal((await service.setLeadOutcome(ADMIN, LEAD, "won", "3 000,50")).ok, true);
  assert.equal(fake.tables.leads[0].state, "won"); assert.equal(fake.tables.leads[0].won_amount_eur, 3000.5);
  assert.equal(fake.tables.lead_messages[0].state, "cancelled");
  assert.equal((await service.setLeadOutcome(ADMIN, LEAD2, "won", "100")).ok, false, "indésirable : pas de signature");
  assert.deepEqual(audits.map((a) => a.action), ["lead.outcome_quote", "lead.outcome_won"]);
  const results = await service.getLeadResults(CLIENT, 14, new Date("2026-12-06T12:00:00Z"));
  assert.deepEqual(plain(results.rows), [{ channel: "google_ads", leads: 1, quotes: 1, won: 1, revenue: 3000.5, spend: 550, costPerLead: 550, costPerWon: 550 }]);
});

const errors = loadTs("lib/providers/errors.ts");
function offline(fake, { providerJson, env } = {}) {
  const audits = [], calls = [];
  const service = loadTs("lib/ads/offline-conversions-service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => fake.client },
    "@/lib/providers/api": { googleAccessToken: async () => "token", providerJson: async (_p, url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return providerJson ? providerJson(url, JSON.parse(init.body)) : { results: [{}] }; } },
    "@/lib/core/audit": { writeAudit: async (_a, e) => { audits.push(e.action); } },
    "@/lib/providers/errors": errors,
    "./offline-conversions": loadTs("lib/ads/offline-conversions.ts"),
  });
  return { service, audits, calls, env: { CODEV_GOOGLE_ADS_WRITES_ENABLED: "true", CODEV_GOOGLE_ADS_OFFLINE_CONVERSIONS: "true", GOOGLE_ADS_CLIENT_ID: "id", GOOGLE_ADS_CLIENT_SECRET: "s", GOOGLE_ADS_REFRESH_TOKEN: "r", GOOGLE_ADS_DEVELOPER_TOKEN: "d", ...env } };
}
const tables = (over = {}) => ({
  lead_settings: [{ client_id: CLIENT, ads_conversions_enabled: true, ads_lead_action: ACTION_LEAD, ads_won_action: ACTION_WON }],
  client_connections: [{ id: "c1", client_id: CLIENT, provider: "google_ads", status: "connected", external_account_id: "123-456-7890", metadata: { manager_customer_id: "999-888-7777" } }],
  leads: [
    { id: LEAD, client_id: CLIENT, state: "won", received_at: "2026-12-04T09:00:00Z", won_at: "2026-12-05T09:00:00Z", won_amount_eur: "4500", contact_email: "a@b.fr", contact_phone: null, gclid: "Cj0KCQiA_abc-123", gbraid: null, wbraid: null, ad_consent: "granted" },
    { id: LEAD2, client_id: CLIENT, state: "ready", received_at: "2026-12-04T10:00:00Z", won_at: null, won_amount_eur: null, contact_email: "c@d.fr", contact_phone: null, gclid: null, gbraid: null, wbraid: null, ad_consent: "denied" },
    { id: "44444444-5555-4666-8777-888888888888", client_id: CLIENT, state: "new", received_at: "2026-12-06T10:00:00Z", ad_consent: "granted" },
  ],
  lead_ads_conversions: [], ...over,
});

test("envoi Google Ads : verrou serveur fermé → mis en file sans rien envoyer ni consommer", async () => {
  const fake = createFakeSupabase(tables(), { unique: { lead_ads_conversions: [["lead_id", "kind"]] } });
  const { service, calls } = offline(fake);
  const tick = await service.runOfflineConversionsTick(new Date("2026-12-06T12:00:00Z"), { CODEV_GOOGLE_ADS_WRITES_ENABLED: "true" });
  assert.equal(tick.disabled, "server"); assert.equal(tick.queued, 3, "2 demandes qualifiées + 1 signature ; la demande « Reçue » attend");
  assert.equal(calls.length, 0);
  assert.ok(fake.tables.lead_ads_conversions.every((r) => r.status === "pending" && (r.attempts ?? 0) === 0));
  const again = await service.enqueueConversions(new Date("2026-12-06T12:00:00Z"));
  assert.equal(fake.tables.lead_ads_conversions.length, 3, "idempotent"); assert.equal(again.queued, 0);
});

test("envoi Google Ads : une conversion par appel via la Data Manager API, au compte propriétaire de l'action ; refus du visiteur respecté ; erreur", async () => {
  const fake = createFakeSupabase(tables(), { unique: { lead_ads_conversions: [["lead_id", "kind"]] } });
  let n = 0;
  const { service, calls, audits, env } = offline(fake, { providerJson: () => { if (++n === 2) throw new errors.ProviderError("google-ads", "rejected", 400, "INVALID_ARGUMENT"); return { requestId: "req-1" }; } });
  const tick = await service.runOfflineConversionsTick(new Date("2026-12-06T12:00:00Z"), env);
  assert.deepEqual(plain({ uploaded: tick.uploaded, skipped: tick.skipped, failed: tick.failed }), { uploaded: 1, skipped: 1, failed: 1 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://datamanager.googleapis.com/v1/events:ingest");
  const body = calls[0].body;
  assert.equal(body.events.length, 1); assert.equal(body.encoding, "HEX"); assert.equal(body.validateOnly, false);
  assert.deepEqual(plain(body.destinations), [{ operatingAccount: { accountType: "GOOGLE_ADS", accountId: "1234567890" }, loginAccount: { accountType: "GOOGLE_ADS", accountId: "9998887777" }, productDestinationId: String(calls[0].body.destinations[0].productDestinationId) }]);
  assert.ok(["111", "222"].includes(body.destinations[0].productDestinationId));
  const event = body.events[0];
  assert.equal(event.adIdentifiers.gclid, "Cj0KCQiA_abc-123");
  assert.equal(event.consent.adUserData, "CONSENT_GRANTED");
  assert.match(event.userData.userIdentifiers[0].emailAddress, /^[0-9a-f]{64}$/, "e-mail haché, jamais en clair");
  assert.match(event.transactionId, new RegExp(`^${LEAD}:(lead|won)$`));
  const byKind = Object.fromEntries(fake.tables.lead_ads_conversions.map((r) => [`${r.lead_id === LEAD ? "won-lead" : "other"}:${r.kind}`, r]));
  assert.equal(byKind["other:lead"].status, "skipped"); assert.equal(byKind["other:lead"].last_error, "no_ad_consent");
  const errored = fake.tables.lead_ads_conversions.find((r) => r.last_error === "400:INVALID_ARGUMENT");
  assert.ok(errored, "code d'erreur court conservé"); assert.equal(errored.status, "pending", "réessayée plus tard (5 essais au plus)");
  assert.deepEqual(audits, ["ads.offline_conversion.uploaded"]);
});

test("envoi Google Ads : accès Data Manager absent → la conversion attend sans consommer d'essai", async () => {
  const fake = createFakeSupabase(tables(), { unique: { lead_ads_conversions: [["lead_id", "kind"]] } });
  const { service, env } = offline(fake, { providerJson: () => { throw new errors.ProviderError("google-ads", "unauthorized", 403, "PERMISSION_DENIED"); } });
  const tick = await service.runOfflineConversionsTick(new Date("2026-12-06T12:00:00Z"), env);
  assert.equal(tick.uploaded, 0); assert.equal(tick.failed, 0); assert.equal(tick.waiting, 2);
  const waiting = fake.tables.lead_ads_conversions.filter((r) => r.last_error === "datamanager_access_missing");
  assert.equal(waiting.length, 2);
  assert.ok(waiting.every((r) => r.status === "pending" && (r.attempts ?? 0) === 0));
});

test("réglage : activation refusée sans actions d'import ; migration absente signalée", async () => {
  const fake = createFakeSupabase({ lead_settings: [{ client_id: CLIENT, ads_conversions_enabled: false, ads_lead_action: null, ads_won_action: null }] });
  const { service } = offline(fake);
  assert.match((await service.saveAdsConversionsEnabled(ADMIN, CLIENT, true)).message, /Créez d’abord/);
  fake.tables.lead_settings[0].ads_lead_action = ACTION_LEAD; fake.tables.lead_settings[0].ads_won_action = ACTION_WON;
  assert.equal((await service.saveAdsConversionsEnabled(ADMIN, CLIENT, true)).ok, true);
  assert.equal(fake.tables.lead_settings[0].ads_conversions_enabled, true);
});
