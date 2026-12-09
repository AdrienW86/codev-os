// Carte des annonces Google : recherches posées depuis une grille de points de la zone du client (DataForSEO, file
// standard), qui affiche une annonce et où ; jamais de point inventé, plafond par client, dépôt puis récupération.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const lc = loadTs("lib/local-competition/model.ts");
const g = loadTs("lib/local-geogrid/model.ts");
const ranks = loadTs("lib/competitor-ranks/model.ts", { "@/lib/local-competition/model": lc });
const m = loadTs("lib/ads-map/model.ts", { "@/lib/local-geogrid/model": g, "@/lib/local-competition/model": lc, "@/lib/competitor-ranks/model": ranks });
const now = new Date("2026-12-09T10:00:00.000Z");
const plain = (v) => JSON.parse(JSON.stringify(v));
const ID = (n) => `11111111-2222-3333-4444-${String(n).padStart(12, "0")}`;
const serpBody = (items) => ({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items }] }] });
const zone = { lat: 42.698, lng: 2.895, origin: "zone" };

test("centre: customer zone first, then listing, then competitors; keywords: manual ones, else map searches, 3 max", () => {
  assert.deepEqual(plain(m.adsMapCenter([{ lat: 45, lng: 4, origin: "competitors" }, { lat: 42.7, lng: 2.9, origin: "listing" }, zone])), zone);
  assert.equal(m.adsMapCenter([{ lat: "x" }]), null);
  assert.deepEqual(plain(m.adsMapKeywords(["Dératisation", "dératisation", "désinsectisation", "nid de guêpes", "cafards"], ["x y"])), ["dératisation", "désinsectisation", "nid de guêpes"]);
  assert.deepEqual(plain(m.adsMapKeywords([], ["couvreur", "couvreur meyzieu"])), ["couvreur", "couvreur meyzieu"]);
  const jobs = m.adsMapJobs(zone, ["a b", "c d", "e f"]);
  assert.equal(jobs.length, 75);
  assert.deepEqual(plain(jobs[12]), { keyword: "a b", lat: zone.lat, lng: zone.lng, k: 0, p: 12 }, "centre point = middle of the 5 × 5 grid");
});

test("cadence: every 28 days, 24 h after a failure, 3 maps max per 30 days", () => {
  assert.equal(m.adsMapDue({ lastAt: null, lastFailureAt: null, runs30d: 0 }, now), true);
  assert.equal(m.adsMapDue({ lastAt: "2026-11-20T10:00:00Z", lastFailureAt: null, runs30d: 1 }, now), false);
  assert.equal(m.adsMapDue({ lastAt: "2026-11-10T10:00:00Z", lastFailureAt: null, runs30d: 1 }, now), true);
  assert.equal(m.adsMapDue({ lastAt: null, lastFailureAt: "2026-12-09T02:00:00Z", runs30d: 0 }, now), false);
  assert.equal(m.adsMapDue({ lastAt: null, lastFailureAt: null, runs30d: 3 }, now), false);
});

test("report: client ad vs competitors only, unmeasured points stay unknown, advertisers ranked by presence", () => {
  const ad = (domain, title = null) => ({ domain, title, description: null, url: null, position: "top" });
  const results = [
    { k: 0, p: 0, serp: { organic: [], paid: [ad("express-nuisibles66.fr", "Dératisation 24h"), ad("protection-nuisibles.fr")] } },
    { k: 0, p: 1, serp: { organic: [], paid: [ad("express-nuisibles66.fr"), ad("adn66.fr")] } },
    { k: 0, p: 2, serp: { organic: [], paid: [] } },
    { k: 0, p: 3, serp: null },
    { k: 1, p: 0, serp: { organic: [], paid: [ad("www.protection-nuisibles.fr")] } },
  ];
  const report = m.readAdsMap(plain(m.buildAdsMap({ postedAt: now.toISOString(), now, center: zone, size: 5, spacingKm: 6, keywords: ["dératisation", "désinsectisation"], clientDomain: "protection-nuisibles.fr", results })));
  assert.deepEqual(report.advertisers.map((a) => [a.domain, a.points]), [["express-nuisibles66.fr", 2], ["adn66.fr", 1]]);
  assert.equal(report.advertisers[0].title, "Dératisation 24h");
  const [k0, k1] = report.keywords;
  assert.deepEqual(plain(k0.cells.slice(0, 4)), [{ ads: [0], client: 2 }, { ads: [0, 1], client: null }, { ads: [], client: null }, null]);
  assert.equal(k0.cells[10], null, "never measured = unknown, not 'no ad'");
  assert.deepEqual([k0.measured, k0.withAds, k0.client, k0.competitorsOnly], [3, 2, 1, 1]);
  assert.deepEqual([k1.measured, k1.client], [1, 1], "www. prefix still the client's ad");
  assert.deepEqual(plain(report.totals), { measured: 4, withAds: 3, client: 2, competitorsOnly: 1 });
  assert.match(m.adsMapSentence(k0, report, "Protection Nuisibles"), /annonces vues sur 2 des 3 points relevés · annonce de Protection Nuisibles sur 1 point · 1 point où seuls des concurrents s'affichent · concurrent le plus présent : express-nuisibles66\.fr \(2 points\)/);
});

function service(audits = []) {
  return loadTs("lib/ads-map/service.ts", {
    "@/lib/core/audit": { writeAudit: async (_a, entry) => { audits.push(entry); } },
    "@/lib/competitor-ranks/model": ranks,
    "./model": m,
  });
}

test("service: monthly post only for Google Ads clients, one map in flight, collected when ready, archived", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const fake = createFakeSupabase({
    metric_snapshots: [{ id: "g1", client_id: "pn", provider: "local-geogrid", metric_key: "k:deratisation", fetched_at: now.toISOString(), data: { keyword: "dératisation", center: zone } }],
    audit_logs: [], client_connections: [{ client_id: "pn", provider: "google_ads", status: "connected" }],
  }, { unique: { metric_snapshots: [["client_id", "provider", "metric_key", "period_start", "period_end"]] } });
  const audits = [], svc = service(audits), posts = [];
  let ready = false;
  const transport = {
    postAt: async (jobs) => { posts.push(jobs); return { status: 200, body: { status_code: 20000, tasks: jobs.map((_, i) => ({ id: ID(i + 1), status_code: 20100 })) } }; },
    get: async (id) => ({ status: 200, body: ready ? serpBody(id === ID(13) ? [{ type: "paid", domain: "express-nuisibles66.fr", title: "Dératisation" }] : []) : { status_code: 20000, tasks: [{ status_code: 40602 }] } }),
  };
  const target = (id) => ({ clientId: id, company: id === "pn" ? "Protection Nuisibles" : "Autre", activity: "Dératisation", city: "Perpignan", domain: id === "pn" ? "protection-nuisibles.fr" : "autre.fr" });
  const context = { targets: [target("other"), target("pn")], settingsOf: () => ({ enabled: true, competitors: [], mapKeywords: ["dératisation", "désinsectisation", "nid de guêpes"] }) };
  const deps = { db: fake.client, transport };
  const first = await svc.runAdsMapTick(now, deps, context);
  assert.equal(first.posted, 1); assert.equal(first.searches, 75);
  assert.equal(posts[0].length, 75); assert.equal(posts[0][0].keyword, "dératisation");
  const waiting = await svc.runAdsMapTick(new Date(now.getTime() + 900_000), deps, context);
  assert.equal(waiting.waiting, 1); assert.equal(waiting.posted, 0, "the client without Google Ads is not posted on schedule");
  ready = true;
  const done = await svc.runAdsMapTick(new Date(now.getTime() + 1_800_000), deps, context);
  assert.equal(done.collected, 1); assert.equal(done.posted, 0);
  const saved = fake.tables.metric_snapshots.filter((r) => r.provider === "ads-map");
  assert.deepEqual(saved.map((r) => r.metric_key), ["monthly"]);
  assert.equal(saved[0].data.keywords[0].cells[12].ads.length, 1); assert.equal(saved[0].data.advertisers[0].domain, "express-nuisibles66.fr");
  assert.equal(audits.at(-1).action, "ads_map.collected");
});

test("service: manual launch for a client without Google Ads; refused without zone; 3 maps per 30 days", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const posts = [];
  const transport = { postAt: async (jobs) => { posts.push(jobs); return { status: 200, body: { status_code: 20000, tasks: jobs.map((_, i) => ({ id: ID(i + 1), status_code: 20100 })) } }; }, get: async () => ({ status: 200, body: null }) };
  const context = { targets: [{ clientId: "c1", company: "X", activity: "Couvreur", city: "Lyon", domain: "x.fr" }], settingsOf: () => ({ enabled: true, competitors: [], mapKeywords: [] }), clientId: "c1" };
  const empty = createFakeSupabase({ metric_snapshots: [], audit_logs: [], client_connections: [] });
  const noZone = await service().runAdsMapTick(now, { db: empty.client, transport }, context);
  assert.equal(noZone.problem, "no_zone"); assert.equal(posts.length, 0);
  const full = createFakeSupabase({ metric_snapshots: [{ id: "g", client_id: "c1", provider: "local-geogrid", metric_key: "k:couvreur", fetched_at: now.toISOString(), data: { keyword: "couvreur", center: { lat: 45.78, lng: 4.96, origin: "listing" } } }], audit_logs: [], client_connections: [] });
  const launched = await service().runAdsMapTick(now, { db: full.client, transport }, context);
  assert.equal(launched.posted, 1); assert.equal(launched.searches, 25, "map searches used when none chosen");
  // Fiche loin de la zone : la carte Maps en file (centre « zone ») l'emporte sur les anciennes grilles centrées sur la fiche.
  const zoned = createFakeSupabase({ metric_snapshots: [{ id: "g", client_id: "c2", provider: "local-geogrid", metric_key: "k:x", fetched_at: now.toISOString(), data: { keyword: "dératisation", center: { lat: 42.785, lng: 2.453, origin: "listing" } } }],
    audit_logs: [{ id: "a", action: "local_geogrid.queued", resource_id: "c2", created_at: now.toISOString(), metadata: { center: { lat: 42.685, lng: 2.909, origin: "zone", listingKm: 37.6 } } }], client_connections: [] });
  const z = await service().runAdsMapTick(now, { db: zoned.client, transport }, { ...context, targets: [{ ...context.targets[0], clientId: "c2" }], clientId: "c2" });
  assert.equal(z.posted, 1);
  assert.equal(posts.at(-1)[12].lat, 42.685); assert.equal(zoned.tables.metric_snapshots.find((r) => r.provider === "ads-map").data.center.listingKm, 37.6);
  const capped = createFakeSupabase({ metric_snapshots: [1, 2, 3].map((i) => ({ id: `m${i}`, client_id: "c1", provider: "ads-map", metric_key: "monthly", fetched_at: new Date(now.getTime() - i * 86_400_000).toISOString(), data: {} })), audit_logs: [], client_connections: [] });
  const limit = await service().runAdsMapTick(now, { db: capped.client, transport }, context);
  assert.equal(limit.problem, "limit"); assert.equal(posts.length, 2);
});

test("wiring: launch entry, result anchor, panel in the Concurrence tab, PDF pages", () => {
  const catalog = loadTs("lib/launch/catalog.ts");
  assert.ok(catalog.launchTask("ads-map").paid);
  assert.match(readFileSync("lib/launch/service.ts", "utf8"), /case "ads-map"/);
  assert.match(readFileSync("components/analytics/competitor-watch.tsx", "utf8"), /<AdsMapPanel /);
  assert.match(readFileSync("lib/competitor-watch/service.ts", "utf8"), /runAdsMapTick\(now,deps\.adsMap/);
  assert.match(readFileSync("app/api/analytics/competitor-map/pdf/route.ts", "utf8"), /adsMap: adsMap\.error \? null : readAdsMap/);
});

test("PDF: ads map page drawn from the archived map only", () => {
  const pdfLib = loadTs("lib/reports/pdf.ts", { "./email-preview": loadTs("lib/reports/email-preview.ts", { "./recipient": loadTs("lib/reports/recipient.ts"), "./documents/model": loadTs("lib/reports/documents/model.ts") }) });
  const pdf = loadTs("lib/local-geogrid/pdf.ts", { "@/lib/reports/pdf": pdfLib, "./model": g, "@/lib/competitor-ranks/model": {}, "@/lib/ads-map/model": m });
  const adsMap = m.buildAdsMap({ postedAt: now.toISOString(), now, center: zone, size: 5, spacingKm: 6, keywords: ["dératisation"], clientDomain: "protection-nuisibles.fr", results: [{ k: 0, p: 0, serp: { organic: [], paid: [{ domain: "adn66.fr", title: null, description: null, url: null, position: "top" }] } }] });
  const out = pdf.renderCompetitorMapPdf({ clientName: "Protection Nuisibles", generatedAt: now, grids: [], located: null, ranks: null, adsMap }).toString("latin1");
  const hex = (s) => Buffer.from(s, "latin1").toString("hex");
  assert.ok(out.includes(hex("adn66.fr")));
  assert.ok(out.includes(hex("QUI FAIT DE LA PUBLICITÉ GOOGLE, ET OÙ")));
});
