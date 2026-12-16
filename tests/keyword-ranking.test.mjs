// Classement Google du jour par mot clé Google Ads : mots clés × villes (DataForSEO, file standard, 1re page mobile),
// entreprises dans l'ordre d'affichage (annonces, pack Maps, naturels hors annuaires), client toujours inclus, alertes du jour.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const lc = loadTs("lib/local-competition/model.ts");
const m = loadTs("lib/keyword-ranking/model.ts", { "@/lib/local-competition/model": lc });
const ranks = loadTs("lib/competitor-ranks/model.ts", { "@/lib/local-competition/model": lc });
const plain = (v) => JSON.parse(JSON.stringify(v));
const serp = (items) => ({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items }] }] });
const ad = (rank, domain, title = "Couvreur 24h/24") => ({ type: "paid", rank_absolute: rank, domain, title });
const pack = (rank, title, domain = null, value = 4.8, votes = 50) => ({ type: "local_pack", rank_absolute: rank, title, domain, rating: { value, votes_count: votes } });
const org = (rank, domain) => ({ type: "organic", rank_absolute: rank, rank_group: rank, domain, url: `https://${domain}/` });
const client = { name: "Jrenov", domain: "jrenov.com" };

test("settings: keywords and cities read, cleaned and capped; one search per keyword and city", () => {
  assert.deepEqual(plain(m.readRankingKeywords(["Couvreur Lyon", "couvreur lyon", "ab", 3, "fuite toiture"])), ["couvreur lyon", "fuite toiture"]);
  assert.equal(m.readRankingKeywords(Array.from({ length: 14 }, (_, i) => `mot clé ${i}`)).length, 10);
  assert.deepEqual(plain(m.readRankingCities([{ name: "Lyon", lat: 45.758, lng: 4.835 }, { name: "X", lat: 99, lng: 0 }])), [{ name: "Lyon", lat: 45.758, lng: 4.835 }]);
  assert.deepEqual(plain(m.parseLines("Lyon\nlyon\n\nVienne", "cities")), { ok: true, lines: ["Lyon", "Vienne"] });
  assert.equal(m.parseLines(Array.from({ length: 11 }, (_, i) => `mot ${i}`).join("\n"), "keywords").ok, false);
  const jobs = m.rankingJobs({ keywords: ["a b", "c d"], cities: [{ name: "Lyon", lat: 1, lng: 2 }, { name: "Vienne", lat: 3, lng: 4 }, { name: "Bourgoin", lat: 5, lng: 6 }] });
  assert.equal(jobs.length, 6);
  assert.deepEqual(plain(jobs[4]), { keyword: "c d", lat: 3, lng: 4, k: 1, c: 1 });
  assert.deepEqual(plain(m.readCityGeocode("vienne", { features: [{ geometry: { coordinates: [4.88366, 45.526486] }, properties: { city: "Vienne", score: 0.95 } }] })), { name: "Vienne", lat: 45.52649, lng: 4.88366 });
  assert.equal(m.readCityGeocode("zz", { features: [{ geometry: { coordinates: [1, 2] }, properties: { score: 0.2 } }] }), null);
});

test("cadence: once per Paris day from 6 am, 3 h after a failure", () => {
  assert.equal(m.rankingDue({ lastDay: null, lastFailureAt: null }, new Date("2026-12-17T04:30:00Z")), false, "5:30 in Paris");
  assert.equal(m.rankingDue({ lastDay: "2026-12-16", lastFailureAt: null }, new Date("2026-12-17T05:15:00Z")), true);
  assert.equal(m.rankingDue({ lastDay: "2026-12-17", lastFailureAt: null }, new Date("2026-12-17T10:00:00Z")), false);
  assert.equal(m.rankingDue({ lastDay: "2026-12-16", lastFailureAt: "2026-12-17T08:00:00Z" }, new Date("2026-12-17T09:00:00Z")), false);
  assert.equal(m.rankingDue({ lastDay: "2026-12-16", lastFailureAt: "2026-12-17T05:00:00Z" }, new Date("2026-12-17T09:00:00Z")), true);
  assert.equal(m.parisClock(new Date("2026-12-16T23:30:00Z")).day, "2026-12-17");
});

test("page: page order, directories dropped, a Maps listing and its site are one business, pending and no credit", () => {
  const read = m.readRankingSerp(200, serp([org(9, "pagesjaunes.fr"), org(7, "matray-couverture.fr"), pack(5, "Lopez Couvreur", "lopez-couvreur.fr", 4.9, 271), ad(1, "entreprisekoch.fr", "Couvreur Lyon - Devis gratuit"), ad(2, "jrenov.com"), pack(4, "JRENOV couverture", null, 5, 14), org(8, "lopez-couvreur.fr")]));
  assert.equal(read.state, "ready");
  assert.deepEqual(plain(read.entries.map((e) => `${e.kind}:${e.name}`)), ["ad:entreprisekoch.fr", "ad:jrenov.com", "maps:JRENOV couverture", "maps:Lopez Couvreur", "organic:matray-couverture.fr", "organic:lopez-couvreur.fr"]);
  const places = m.pagePlaces(read.entries, client);
  assert.deepEqual(plain(places.map((p) => [p.name, p.client, p.kinds.join("+")])), [["entreprisekoch.fr", false, "ad"], ["JRENOV couverture", true, "ad+maps"], ["Lopez Couvreur", false, "maps+organic"], ["matray-couverture.fr", false, "organic"]]);
  assert.equal(m.readRankingSerp(200, { status_code: 20000, tasks: [{ status_code: 40602 }] }).state, "pending");
  assert.deepEqual(plain(m.readRankingSerp(200, { status_code: 20000, tasks: [{ status_code: 40210 }] })), { state: "failed", noCredit: true });
  assert.equal(m.isDirectory("annuaire-pro-btp.fr"), true);
  assert.equal(m.isDirectory("mn-couverture.fr"), false);
});

const page = (...names) => names.map((n) => (n.startsWith("ad:") ? { kind: "ad", name: n.slice(3), domain: n.slice(3), rating: null, reviews: null, title: "x" } : { kind: "organic", name: n, domain: n, rating: null, reviews: null, title: null }));

test("ranking: visibility over all cities, top 10, the client always present, unmeasured cities stay unknown", () => {
  const many = Array.from({ length: 12 }, (_, i) => `rival${i}.fr`);
  const r = m.buildKeywordRanking("couvreur lyon", [page("ad:koch.fr", ...many.slice(0, 9), "jrenov.com"), page("ad:koch.fr", "ad:jrenov.com", ...many.slice(3)), null], client);
  assert.equal(r.measured, 2);
  assert.equal(r.top.length, 10);
  assert.equal(r.top[0].name, "koch.fr");
  assert.equal(r.top[0].score, 100);
  assert.equal(r.client.name, "jrenov.com");
  assert.deepEqual(plain(r.client.cities), [{ place: 11, kinds: ["organic"] }, { place: 2, kinds: ["ad"] }, null]);
  assert.equal(r.clientAds, 1);
  const none = m.buildKeywordRanking("fuite toiture", [page("a.fr", "b.fr")], client);
  assert.equal(none.client, null);
});

test("alerts: the client moving, its ad gone, a newcomer, a rival passing ahead; nothing on the first day", () => {
  const day1 = [m.buildKeywordRanking("couvreur lyon", [page("ad:jrenov.com", "koch.fr", "mn.fr", "matray.fr")], client)];
  const day2 = [m.buildKeywordRanking("couvreur lyon", [page("koch.fr", "new-toit.fr", "mn.fr", "jrenov.com")], client)];
  assert.deepEqual(plain(m.rankingAlerts(day1, null, "Jrenov")), []);
  const alerts = m.rankingAlerts(day2, day1, "Jrenov");
  const kinds = alerts.map((a) => a.kind);
  assert.ok(kinds.includes("client_down"));
  assert.ok(kinds.includes("client_ads_lost"));
  assert.ok(kinds.includes("new_rival"));
  assert.ok(kinds.includes("overtaken"));
  assert.equal(alerts[0].severity, "high");
  assert.match(alerts.find((a) => a.kind === "client_down").text, /recule de 1er à 4e/);
  assert.deepEqual(plain(m.rankingAlerts(day1, day1, "Jrenov")), []);
});

test("report and notice: built from the pending batch, read back, push text counts the changes", () => {
  const pending = m.readRankingPending({ version: 1, day: "2026-12-17", postedAt: "2026-12-17T05:15:00Z", keywords: ["couvreur lyon"], cities: [{ name: "Lyon", lat: 45.7, lng: 4.8 }, { name: "Vienne", lat: 45.5, lng: 4.9 }], tasks: [{ id: "11111111-2222-3333-4444-555555555555", k: 0, c: 0 }, { id: "x", k: 0, c: 7 }] });
  assert.equal(pending.tasks.length, 1);
  const report = m.buildRankingReport({ pending, now: new Date("2026-12-17T05:30:00Z"), client, results: [{ k: 0, c: 0, entries: page("ad:jrenov.com", "koch.fr") }], previous: null });
  assert.deepEqual(plain(report.measured), [[true, false]]);
  assert.equal(report.keywords[0].client.rank, 1);
  assert.equal(m.readRankingReport(plain(report)).keywords[0].top.length, 2);
  assert.equal(m.rankingNoticeText(m.rankingNoticeKey("2026-12-17", 3, "11111111-2222-3333-4444-555555555555")), "Classement Google du jour par mot clé : 3 changements à voir.");
  assert.match(m.rankingNoticeText(m.rankingNoticeKey("2026-12-17", 0, "c")), /aucun changement/);
});

test("service: posts once per day per client (mobile, 1st page), collects, archives and notifies", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const CID = "0220448a-4791-4145-9879-f86e93076865";
  const fake = createFakeSupabase({ client_competitor_watch: [{ client_id: CID, enabled: true, ads_keywords: ["couvreur lyon", "fuite toiture"], ads_cities: [{ name: "Lyon", lat: 45.758, lng: 4.835 }, { name: "Vienne", lat: 45.526, lng: 4.884 }] }], metric_snapshots: [], audit_logs: [] });
  const posted = [], notified = [];
  const id = (n) => `aaaaaaaa-bbbb-cccc-dddd-${String(n).padStart(12, "0")}`;
  const transport = {
    postAt: async (jobs, options) => { posted.push({ jobs, options }); return { status: 200, body: { status_code: 20000, cost: 0.0024, tasks: jobs.map((_, i) => ({ status_code: 20100, id: id(i) })) } }; },
    get: async (taskId) => ({ status: 200, body: serp(taskId.endsWith("0") ? [ad(1, "jrenov.com"), org(2, "koch.fr")] : [ad(1, "koch.fr"), org(3, "jrenov.com")]) }),
  };
  const s = loadTs("lib/keyword-ranking/service.ts", { "@/lib/supabase/server": { getSupabaseServerClient: () => fake.client }, "@/lib/core/audit": { writeAudit: async () => undefined }, "@/lib/integrations/dataforseo-queue": { ranksTransport: () => null }, "@/lib/competitor-ranks/model": ranks, "./model": m });
  const deps = { db: fake.client, transport, notify: async (clientId, report) => notified.push({ clientId, report }) };
  const targets = [{ clientId: CID, company: "Jrenov", activity: "couvreur", city: "Décines-Charpieu", domain: "jrenov.com" }];
  const first = await s.runKeywordRankingTick(new Date("2026-12-17T05:15:00Z"), deps, { targets });
  assert.equal(first.posted, 1);
  assert.equal(first.searches, 4);
  assert.deepEqual(plain(posted[0].options), { depth: 10, device: "mobile" });
  const second = await s.runKeywordRankingTick(new Date("2026-12-17T05:30:00Z"), deps, { targets });
  assert.equal(second.collected, 1);
  assert.equal(second.posted, 0, "already done today");
  assert.equal(notified.length, 1);
  const report = notified[0].report;
  assert.equal(report.day, "2026-12-17");
  assert.equal(report.keywords.length, 2);
  assert.equal(report.keywords[0].client.rank, 1);
  const rows = fake.tables?.metric_snapshots ?? fake.rows?.("metric_snapshots");
  if (rows) assert.ok(rows.some((r) => r.provider === "keyword-ranking" && r.metric_key === "daily"));
});
