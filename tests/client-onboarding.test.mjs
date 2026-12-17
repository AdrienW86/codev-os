// Agent Mise en route : étapes demandées selon les services actifs, bloquantes ou non, incidents limités.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/client-onboarding/model.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const facts = (over = {}) => ({
  createdAt: "2026-01-01T00:00:00Z", services: [], website: "https://x.fr", phone: "0600000000", email: "a@x.fr", activity: "Couvreur", area: "Perpignan",
  gbp: true, searchConsole: true, ga4: true, ads: true, facebook: true, instagram: false, driveFolder: true,
  leadsEnabled: true, leads60d: 3, visualEnabled: false, logo: false, monthlyFee: 0, qontoSynced: false, qontoLinked: false, ...over,
});
const keys = (steps) => plain(steps.map((s) => s.key));

test("steps depend on active services only", () => {
  assert.deepEqual(keys(m.onboardingSteps("c1", facts())), ["contact"]);
  assert.deepEqual(keys(m.onboardingSteps("c1", facts({ services: ["social"] }))), ["contact", "trade", "gbp", "social_accounts", "drive"]);
  assert.deepEqual(keys(m.onboardingSteps("c1", facts({ services: ["google-ads"], visualEnabled: true, monthlyFee: 300, qontoSynced: true }))), ["website", "contact", "trade", "ga4", "ads", "lead_form", "logo", "billing_link"]);
});

test("blocking steps: a paid service that cannot run", () => {
  const steps = m.onboardingSteps("c1", facts({ services: ["seo", "google-ads", "social"], searchConsole: false, ads: false, facebook: false, website: null, ga4: false }));
  const blocking = plain(steps.filter((s) => !s.done && s.blocking).map((s) => s.key));
  assert.deepEqual(blocking, ["website", "search_console", "ads", "social_accounts"]);
  assert.equal(steps.find((s) => s.key === "ga4").blocking, false);
  // Site web souscrit : le Chef de projet signale déjà l'adresse manquante.
  assert.equal(m.onboardingSteps("c1", facts({ services: ["website", "seo"], website: null })).find((s) => s.key === "website").blocking, false);
});

test("lead form: enabled but silent for 60 days is not done", () => {
  const step = (over) => m.onboardingSteps("c1", facts({ services: ["website"], ...over })).find((s) => s.key === "lead_form");
  assert.equal(step({}).done, true);
  assert.equal(step({ leads60d: 0 }).done, false);
  assert.match(step({ leads60d: 0 }).why, /aucune demande reçue/);
  assert.equal(step({ leadsEnabled: null }).done, false);
});

test("incidents: every missing step for a new client, blocking ones only afterwards; progress and daily cadence", () => {
  const now = new Date("2026-12-12T10:00:00Z");
  const steps = m.onboardingSteps("c1", facts({ services: ["social"], facebook: false, driveFolder: false }));
  assert.deepEqual(plain(m.onboardingProgress(steps)), { done: 3, total: 5, percent: 60 });
  assert.equal(m.isNewClient("2026-11-01T00:00:00Z", now), true);
  assert.equal(m.isNewClient("2026-01-01T00:00:00Z", now), false);
  assert.deepEqual(plain(steps.filter((s) => m.opensIncident(s, true)).map((s) => s.key)), ["social_accounts", "drive"]);
  assert.deepEqual(plain(steps.filter((s) => m.opensIncident(s, false)).map((s) => s.key)), ["social_accounts"]);
  assert.equal(m.onboardingFingerprint("c1", "drive"), "onboarding:c1:drive");
  assert.equal(m.onboardingDue(new Date("2026-12-12T06:00:00Z"), null), false, "before 8 h Paris");
  assert.equal(m.onboardingDue(now, null), true);
  assert.equal(m.onboardingDue(now, "2026-12-12T07:30:00Z"), false);
  assert.equal(m.onboardingDue(now, "2026-12-11T07:30:00Z"), true);
});

test("service: database only, no AI, no external call", () => {
  const src = readFileSync("lib/client-onboarding/service.ts", "utf8");
  assert.doesNotMatch(src, /anthropic|structuredResponse|fetch\(|safeGet/);
});
