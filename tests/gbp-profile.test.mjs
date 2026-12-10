// Agent Fiche Google : règles pures. Épingle éloignée de l'adresse, NAP incohérent, fiche incomplète ; une lecture ratée
// ou un géocodage incertain ne conclut rien.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/gbp-profile/model.ts");
const charter = loadTs("lib/harness/charter.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const location = (over = {}) => ({
  name: "locations/123", title: "Protection Nuisibles",
  storefrontAddress: { addressLines: ["88 chemin des Charettes"], postalCode: "66380", locality: "Pia" },
  latlng: { latitude: 42.744, longitude: 2.919 },
  phoneNumbers: { primaryPhone: "+33 6 12 34 56 78" }, websiteUri: "https://www.exemple.fr/",
  categories: { primaryCategory: { displayName: "Service de dératisation" }, additionalCategories: [{ displayName: "Désinsectisation" }] },
  regularHours: { periods: [{ openDay: "MONDAY" }] }, profile: { description: "x".repeat(400) },
  serviceItems: [{}], openInfo: { status: "OPEN" }, metadata: { hasGoogleUpdated: false },
  ...over,
});
const geocode = { lat: 42.7445, lng: 2.9195, label: "88 Chemin des Charettes 66380 Pia" };
const client = { phone: "06 12 34 56 78", website: "exemple.fr" };
const codes = (r) => plain(r.findings.map((f) => f.code));

test("complete listing: no finding", () => {
  const p = m.readProfile(location());
  const r = m.evaluateProfile({ profile: p, geocode, client });
  assert.deepEqual(codes(r), []);
  assert.equal(r.score, 100);
  assert.ok(r.pinKm < 0.2);
  assert.equal(m.geocodeQuery(p), "88 chemin des Charettes 66380 Pia");
});

test("pin pinned 39 km away is a high finding", () => {
  const p = m.readProfile(location({ latlng: { latitude: 42.78, longitude: 2.44 } }));
  const r = m.evaluateProfile({ profile: p, geocode, client });
  assert.deepEqual(codes(r), ["pin_far"]);
  assert.ok(r.pinKm > 35 && r.pinKm < 45, String(r.pinKm));
  assert.equal(r.findings[0].severity, "high");
  // Géocodage incertain ou injoignable : épingle non vérifiée, aucune conclusion.
  assert.equal(m.evaluateProfile({ profile: p, geocode: null, client }).pinKm, null);
  assert.equal(m.readGeocode({ features: [{ geometry: { coordinates: [2.9, 42.7] }, properties: { score: 0.3, label: "x" } }] }), null);
  assert.deepEqual(plain(m.readGeocode({ features: [{ geometry: { coordinates: [2.9, 42.7] }, properties: { score: 0.9, label: "Pia" } }] })), { lng: 2.9, lat: 42.7, label: "Pia" });
});

test("NAP mismatches and missing fields", () => {
  const r = m.evaluateProfile({ profile: m.readProfile(location({ phoneNumbers: { primaryPhone: "04 68 00 00 00" }, websiteUri: "https://autre-site.fr" })), geocode, client });
  assert.deepEqual(codes(r), ["phone_mismatch", "website_mismatch"]);
  assert.equal(m.phoneDigits("+33 6 12 34 56 78"), "0612345678");
  const empty = m.evaluateProfile({ profile: m.readProfile({ name: "locations/1", openInfo: { status: "CLOSED_TEMPORARILY" }, metadata: { hasGoogleUpdated: true } }), geocode: null, client });
  assert.deepEqual(codes(empty), ["closed", "phone_missing", "website_missing", "hours_missing", "description_short", "services_missing", "google_updated"]);
  assert.equal(m.profileOpensIncident({ severity: "low" }), false);
});

test("unreadable listing is null; due weekly; wiring", () => {
  assert.equal(m.readProfile(null), null);
  assert.equal(m.readProfile({ title: "sans nom" }), null);
  const now = new Date("2026-12-10T10:00:00Z");
  const ago = (d) => new Date(now.getTime() - d * 86_400_000).toISOString();
  assert.equal(m.profileDue({ lastAt: ago(8), lastFailureAt: null }, now), true);
  assert.equal(m.profileDue({ lastAt: ago(3), lastFailureAt: null }, now), false);
  assert.equal(m.profileDue({ lastAt: ago(8), lastFailureAt: ago(0.5) }, now), false);
  assert.equal(charter.getCharter("gbp-profile").team, "site");
  const service = readFileSync("lib/gbp-profile/service.ts", "utf8");
  assert.doesNotMatch(service, /structuredResponse|withCharter|method:\s*["'](PATCH|POST|PUT)/, "no AI, no write to the listing");
  assert.match(service, /data\.geopf\.fr\/geocodage\/search/);
  assert.match(readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8"), /step\("gbp_profile"/);
});
