import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

function load(path) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, Intl, Date, Map, Set, Math, Number, Array, Object, require: (name) => { throw new Error(`Unexpected import: ${name}`); } });
  return exports;
}
const m = load("lib/clients/overview-model.ts");

test("abonnement : contrats actifs Finance (annuel ramené au mois, ponctuel à part)", () => {
  const sub = m.subscriptionOf([
    { name: "Accompagnement", billing_frequency: "mensuel", unit_price_cents: 60000, quantity: "1.00", status: "active" },
    { name: "Hébergement", billing_frequency: "annuel", unit_price_cents: 12000, quantity: 1, status: "active" },
    { name: "Site", billing_frequency: "ponctuel", unit_price_cents: 150000, quantity: 1, status: "active" },
    { name: "Ancien", billing_frequency: "mensuel", unit_price_cents: 99900, quantity: 1, status: "ended" },
  ], [{ service_type: "Google Ads", status: "Actif", monthly_fee_eur: "800.00" }]);
  assert.equal(sub.source, "contracts");
  assert.equal(sub.monthlyCents, 61000);
  assert.equal(sub.lines.length, 2);
  assert.equal(sub.oneOffCount, 1);
});

test("abonnement : repli sur les montants des services, sinon aucun tarif inventé", () => {
  const sub = m.subscriptionOf([], [{ service_type: "Google Ads", status: "Actif", monthly_fee_eur: "800.00" }, { service_type: "SEO", status: "Actif", monthly_fee_eur: null }, { service_type: "Old", status: "Terminé", monthly_fee_eur: 50 }]);
  assert.equal(sub.source, "services");
  assert.equal(sub.monthlyCents, 80000);
  const none = m.subscriptionOf([], [{ service_type: "SEO", status: "Actif", monthly_fee_eur: null }]);
  assert.equal(none.monthlyCents, null);
  assert.equal(none.source, null);
});

test("site : relevé d'un mois préféré au relevé hebdomadaire plus récent", () => {
  const trend = (n) => Array.from({ length: n }, (_, i) => ({ timestamp: new Date(Date.UTC(2026, 10, 8 + i)).toISOString(), visitors: i, pageviews: i * 2 }));
  const site = m.siteOverviewOf([
    { period_start: "2026-11-30", period_end: "2026-12-06", fetched_at: "2026-12-07T07:01:00Z", data: { visitors: 10, trend: trend(7) } },
    { period_start: "2026-11-08", period_end: "2026-12-07", fetched_at: "2026-12-07T06:01:00Z", data: { visitors: 120, pageviews: 300, previous: { visitors: 100 }, trend: trend(30) } },
  ]);
  assert.equal(site.visitors, 120);
  assert.equal(site.points.length, 30);
  assert.equal(m.changePercent(site.visitors, site.previousVisitors), 20);
  assert.equal(m.siteOverviewOf([]), null);
  assert.equal(m.changePercent(5, 0), null);
});

test("Google Ads : une semaine par période, la plus récente l'emporte, ordre chronologique", () => {
  const ads = m.adsOverviewOf([
    { period_start: "2026-11-30", period_end: "2026-12-06", fetched_at: "2026-12-07T06:00:00Z", data: { cost: 191.38, clicks: 47, conversions: 0, campaigns: 1 } },
    { period_start: "2026-11-30", period_end: "2026-12-06", fetched_at: "2026-12-06T06:00:00Z", data: { cost: 1, clicks: 1 } },
    { period_start: "2026-11-23", period_end: "2026-11-29", fetched_at: "2026-11-30T06:00:00Z", data: { cost: 150, clicks: 40 } },
  ]);
  assert.deepEqual([...ads.weeks.map((w) => w.start)], ["2026-11-23", "2026-11-30"]);
  assert.equal(ads.latest.cost, 191.38);
  assert.equal(ads.previous.clicks, 40);
  assert.equal(ads.latest.impressions, null);
});

test("publications : regroupées par publication, un échec reste visible", () => {
  const items = m.recentPublicationsOf([
    { publication_id: "a", platform: "facebook", status: "published", published_at: "2026-12-05T10:00:00Z", updated_at: "2026-12-05T10:00:00Z" },
    { publication_id: "a", platform: "instagram", status: "failed", published_at: null, updated_at: "2026-12-05T10:05:00Z" },
    { publication_id: "b", platform: "facebook", status: "published", published_at: "2026-12-06T10:00:00Z", updated_at: "2026-12-06T10:00:00Z" },
  ], new Map([["a", "Toiture"], ["b", null]]));
  assert.deepEqual([...items.map((i) => i.publicationId)], ["b", "a"]);
  assert.equal(items[1].status, "failed");
  assert.deepEqual([...items[1].platforms], ["facebook", "instagram"]);
  assert.equal(items[1].subject, "Toiture");
});
