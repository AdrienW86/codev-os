// Agent Mesure des conversions : règles pures. Une balise trouvée n'est pas une conversion qui fonctionne ; un contrôle
// qui n'a pas pu tourner est « non vérifié » et ne ferme jamais d'incident.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/conversion-tracking/model.ts");
const charter = loadTs("lib/harness/charter.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const tags = (over = {}) => ({ ads: ["18401022050"], ga4: ["G-REMJP2W0BK"], gtm: [], consentDefaultDenied: false, clickIdCapture: true, ...over });
const base = (over = {}) => ({
  site: { url: "https://exemple.fr/", reachable: true, tags: tags() },
  ads: { readable: true, trackingId: "18401022050", crossAccountId: null, enabledActions: 2, clicks30: 120, conversions30: 6 },
  leads: { readable: true, settings: true, received30: 8, withClickId30: 3, qualified30: 5, importEnabled: true },
  ga4: { propertyLinked: true },
  ...over,
});
const codes = (r) => plain(r.findings.map((f) => f.code));
const state = (r, key) => r.checks.find((c) => c.key === key)?.state;

test("readTags finds Ads, GA4, GTM ids, denied consent default and gclid reading", () => {
  const html = `<script>gtag('consent','default',{'ad_storage':'denied','analytics_storage':'denied'});gtag('config','AW-18366446985');gtag('config','G-RHCSZBBE3P');</script>
    <script src="https://www.googletagmanager.com/gtm.js?id=GTM-ABC123"></script><script>const p=new URLSearchParams(location.search).get("gclid")</script>`;
  assert.deepEqual(plain(m.readTags(html)), { ads: ["18366446985"], ga4: ["G-RHCSZBBE3P"], gtm: ["GTM-ABC123"], consentDefaultDenied: true, clickIdCapture: true });
  assert.deepEqual(plain(m.readTags("<html>rien</html>")), { ads: [], ga4: [], gtm: [], consentDefaultDenied: false, clickIdCapture: false });
});

test("scriptSources keeps same-site scripts only, bounded", () => {
  const html = `<script src="/_next/static/chunks/a.js"></script><script src="https://www.exemple.fr/b.js?x=1&amp;y=2"></script><script src="https://cdn.other.com/c.js"></script><script src="/_next/static/chunks/a.js"></script>`;
  assert.deepEqual(plain(m.scriptSources(html, "https://exemple.fr/")), ["https://exemple.fr/_next/static/chunks/a.js", "https://www.exemple.fr/b.js?x=1&y=2"]);
  assert.equal(m.scriptSources(html, "https://exemple.fr/", 1).length, 1);
});

test("healthy tracking: no finding, score 100", () => {
  const r = m.evaluateTracking(base());
  assert.deepEqual(codes(r), []);
  assert.equal(r.score, 100);
  for (const c of r.checks) assert.equal(c.state, "ok", c.key);
});

test("missing and foreign Ads tag", () => {
  assert.deepEqual(codes(m.evaluateTracking(base({ site: { url: "u", reachable: true, tags: tags({ ads: [] }) } }))), ["ads_tag_missing"]);
  const foreign = m.evaluateTracking(base({ site: { url: "u", reachable: true, tags: tags({ ads: ["999999999"] }) } }));
  assert.deepEqual(codes(foreign), ["ads_tag_foreign"]);
  assert.match(foreign.findings[0].detail, /AW-999999999/);
  // Suivi multicompte : la balise du compte administrateur est la bonne.
  const cross = m.evaluateTracking(base({ site: { url: "u", reachable: true, tags: tags({ ads: ["18366446985"] }) }, ads: { ...base().ads, crossAccountId: "18366446985" } }));
  assert.deepEqual(codes(cross), []);
});

test("zero conversions with real leads, with consent hint", () => {
  const r = m.evaluateTracking(base({ site: { url: "u", reachable: true, tags: tags({ consentDefaultDenied: true }) }, ads: { ...base().ads, conversions30: 0 } }));
  assert.deepEqual(codes(r), ["ads_zero_conversions"]);
  assert.match(r.findings[0].detail, /consentement/);
  assert.match(r.findings[0].fix, /avancé/);
  // Trop peu de clics ou de demandes : pas de conclusion.
  assert.deepEqual(codes(m.evaluateTracking(base({ ads: { ...base().ads, conversions30: 0, clicks30: 10 } }))), []);
  assert.deepEqual(codes(m.evaluateTracking(base({ ads: { ...base().ads, conversions30: 0 }, leads: { ...base().leads, received30: 2, withClickId30: 0 } }))), []);
});

test("no lead reaches CODE-V OS despite paid clicks", () => {
  const r = m.evaluateTracking(base({ leads: { readable: true, settings: true, received30: 0, withClickId30: 0, qualified30: 0, importEnabled: false } }));
  assert.deepEqual(codes(r), ["leads_not_received"]);
});

test("click id, offline import and GA4 findings", () => {
  assert.deepEqual(codes(m.evaluateTracking(base({ leads: { ...base().leads, withClickId30: 0 } }))), ["click_id_not_captured"]);
  assert.deepEqual(codes(m.evaluateTracking(base({ leads: { ...base().leads, importEnabled: false } }))), ["offline_import_off"]);
  assert.deepEqual(codes(m.evaluateTracking(base({ site: { url: "u", reachable: true, tags: tags({ ga4: [] }) } }))), ["ga4_tag_missing"]);
  const unlinked = m.evaluateTracking(base({ ga4: { propertyLinked: false } }));
  assert.deepEqual(codes(unlinked), ["ga4_not_linked"]);
  assert.equal(m.opensIncident(unlinked.findings[0]), false, "low severity: shown, no incident");
});

test("unreachable site or unread Ads account: unverified, never ok, nothing invented", () => {
  const r = m.evaluateTracking(base({ site: { url: "u", reachable: false, tags: null }, ads: { readable: false, trackingId: null, crossAccountId: null, enabledActions: null, clicks30: null, conversions30: null } }));
  assert.deepEqual(codes(r), []);
  for (const key of ["site", "ads_tag", "ads_account", "ads_results"]) assert.equal(state(r, key), "unverified", key);
  assert.equal(state(r, "ga4"), undefined);
  // Sans Google Ads : seul GA4 est contrôlé.
  const noAds = m.evaluateTracking(base({ ads: null }));
  assert.deepEqual(plain(noAds.checks.map((c) => c.key)), ["site", "ga4"]);
});

test("due once a day, 6 h retry after a failure; wiring", () => {
  const now = new Date("2026-12-10T10:00:00Z");
  const ago = (h) => new Date(now.getTime() - h * 3_600_000).toISOString();
  assert.equal(m.trackingDue({ lastCheckAt: null, lastFailureAt: null }, now), true);
  assert.equal(m.trackingDue({ lastCheckAt: ago(10), lastFailureAt: null }, now), false);
  assert.equal(m.trackingDue({ lastCheckAt: ago(25), lastFailureAt: ago(2) }, now), false);
  assert.equal(m.trackingDue({ lastCheckAt: ago(25), lastFailureAt: ago(7) }, now), true);
  assert.equal(m.trackingFingerprint("c", "ads_tag_missing"), "conversion-tracking:c:ads_tag_missing");
  for (const code of m.TRACKING_CODES) assert.ok(m.CHECK_OF[code], code);
  const agent = charter.getCharter("conversion-tracking");
  assert.equal(agent.team, "publicite");
  assert.ok(agent.never.some((rule) => /Ne modifie jamais/.test(rule)));
  const service = readFileSync("lib/conversion-tracking/service.ts", "utf8");
  assert.doesNotMatch(service, /structuredResponse|withCharter|mutate/, "no AI, no write to Google Ads");
  assert.match(service, /verified\.has\(CHECK_OF\[code\]\)/, "an unverified check never resolves an incident");
  const route = readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8");
  assert.match(route, /step\("conversion_tracking"/);
});
