import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const calls = [];
let responses = [];
const db = { connection: null, saved: null };
const from = () => {
  const chain = {
    select: () => chain, eq: () => chain,
    maybeSingle: async () => ({ data: db.connection, error: null }),
    update: (row) => { db.saved = row; return { eq: async () => ({ error: null }) }; },
  };
  return chain;
};
const mod = loadTs("lib/ads/conversion-setup.ts", {
  "@/lib/providers/api": {
    googleAccessToken: async () => "token",
    providerJson: async (_p, url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return responses.shift(); },
  },
  "@/lib/supabase/server": { getSupabaseServerClient: () => ({ from }) },
  "@/lib/core/audit": { writeAudit: async () => {} },
});
const { sendToFromSnippets, conversionActionCreate, SITE_CONVERSION_TEMPLATES, setupSiteConversionActions } = mod;
const env = { CODEV_GOOGLE_ADS_WRITES_ENABLED: "true", GOOGLE_ADS_CLIENT_ID: "a", GOOGLE_ADS_CLIENT_SECRET: "b", GOOGLE_ADS_REFRESH_TOKEN: "c" };
const actor = { kind: "admin", userId: "u" };
const clientId = "0220448a-4791-4145-9879-f86e93076865";
const snippet = (label) => [{ type: "WEBPAGE", eventSnippet: `<script>gtag('event', 'conversion', {'send_to': 'AW-123456789/${label}'});</script>` }];

test("extrait AW-id/libellé de l'extrait d'événement", () => {
  assert.equal(sendToFromSnippets(snippet("AbC-d_12345")), "AW-123456789/AbC-d_12345");
  assert.equal(sendToFromSnippets([{ eventSnippet: "rien" }]), null);
  assert.equal(sendToFromSnippets(null), null);
});

test("modèles figés : formulaire et téléphone, WEBPAGE, une par clic, principales", () => {
  const [lead, phone] = SITE_CONVERSION_TEMPLATES.map(conversionActionCreate);
  assert.equal(lead.category, "SUBMIT_LEAD_FORM");
  assert.equal(phone.category, "PHONE_CALL_LEAD");
  for (const action of [lead, phone]) {
    assert.equal(action.type, "WEBPAGE");
    assert.equal(action.countingType, "ONE_PER_CLICK");
    assert.equal(action.primaryForGoal, true);
  }
});

test("crée les actions manquantes, lit les étiquettes et les enregistre", async () => {
  calls.length = 0;
  db.connection = { id: "c1", external_account_id: "620-763-2591", status: "connected", metadata: { other: 1 } };
  responses = [
    { results: [{ customer: { conversionTrackingSetting: { conversionTrackingId: "123456789" } } }] },
    { results: [{ conversionAction: { id: "11", name: SITE_CONVERSION_TEMPLATES[0].name } }] },
    { results: [{ resourceName: "customers/6207632591/conversionActions/22" }] },
    { results: [{ conversionAction: { id: "11", tagSnippets: snippet("leadLabel01") } }, { conversionAction: { id: "22", tagSnippets: snippet("phoneLabel1") } }] },
  ];
  const tags = await setupSiteConversionActions(actor, clientId, env);
  assert.equal(tags.conversionId, "AW-123456789");
  assert.equal(tags.lead.sendTo, "AW-123456789/leadLabel01");
  assert.equal(tags.phone.sendTo, "AW-123456789/phoneLabel1");
  assert.equal(JSON.stringify(tags.createdActionIds), JSON.stringify(["22"]));
  const mutate = calls.find((call) => call.url.endsWith("conversionActions:mutate"));
  assert.equal(mutate.body.operations.length, 1, "l'action déjà présente n'est pas recréée");
  assert.equal(mutate.body.operations[0].create.category, "PHONE_CALL_LEAD");
  assert.equal(db.saved.metadata.other, 1);
  assert.equal(db.saved.metadata.site_conversion_tags.phone.actionId, "22");
});

test("refuse sans écriture activée ou compte non connecté", async () => {
  await assert.rejects(setupSiteConversionActions(actor, clientId, { ...env, CODEV_GOOGLE_ADS_WRITES_ENABLED: "false" }), /non activée/);
  db.connection = { id: "c1", external_account_id: "6207632591", status: "error", metadata: {} };
  await assert.rejects(setupSiteConversionActions(actor, clientId, env), /non connecté/);
});

test("compte en suivi multicompte (administrateur) : rien n'est créé", async () => {
  calls.length = 0;
  db.connection = { id: "c1", external_account_id: "6207632591", status: "connected", metadata: {} };
  db.saved = null;
  responses = [{ results: [{ customer: { conversionTrackingSetting: { conversionTrackingId: "18366446985", crossAccountConversionTrackingId: "18366446985" } } }] }];
  await assert.rejects(setupSiteConversionActions(actor, clientId, env), /AW-18366446985/);
  assert.equal(calls.some((call) => call.url.endsWith(":mutate")), false);
  assert.equal(db.saved, null);
});
