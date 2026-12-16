// Veille concurrence — positions Google hebdomadaires (DataForSEO, file standard), annonces vues et Auction Insights :
// jamais de position inventée, crédit épuisé signalé, plafond par client, relevé repris par le rapport du mois.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const lc = loadTs("lib/local-competition/model.ts");
const grounded = loadTs("lib/ai/grounded.ts");
const m = loadTs("lib/competitor-ranks/model.ts", { "@/lib/local-competition/model": lc });
const watchModel = loadTs("lib/competitor-watch/model.ts", { "@/lib/local-competition/model": lc, "@/lib/ai/grounded": grounded });
const now = new Date("2026-11-29T10:00:00.000Z");
const plain = (value) => JSON.parse(JSON.stringify(value));
const ID = (n) => `11111111-2222-3333-4444-${String(n).padStart(12, "0")}`;
const serpBody = (items) => ({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items }] }] });

test("keywords: main search first, then tracked map searches and Search Console queries, brand excluded, 20 max", () => {
  const queries = [{ key: "couverture catalane avis", impressions: 900 }, { key: "renovation toiture perpignan", impressions: 300 }, { key: "toit", impressions: 500 }, { key: "zinguerie perpignan", impressions: 5 }];
  assert.deepEqual(plain(m.rankKeywords({ main: "Couvreur Perpignan", extra: ["couvreur perpignan", "toiture perpignan"], queries, company: "Couverture Catalane" })),
    ["couvreur perpignan", "toiture perpignan", "renovation toiture perpignan"]);
  const many = Array.from({ length: 40 }, (_, i) => ({ key: `prestation numero ${i}`, impressions: 100 - i }));
  assert.equal(m.rankKeywords({ main: "couvreur perpignan", queries: many, company: "X" }).length, 20);
});

test("cadence: weekly, 24 h after a failure, 6 batches max per 30 days", () => {
  assert.equal(m.ranksDue({ lastAt: null, lastFailureAt: null, batches30d: 0 }, now), true);
  assert.equal(m.ranksDue({ lastAt: "2026-11-25T10:00:00Z", lastFailureAt: null, batches30d: 1 }, now), false);
  assert.equal(m.ranksDue({ lastAt: "2026-11-22T10:30:00Z", lastFailureAt: null, batches30d: 1 }, now), true);
  assert.equal(m.ranksDue({ lastAt: null, lastFailureAt: "2026-11-29T01:00:00Z", batches30d: 0 }, now), false);
  assert.equal(m.ranksDue({ lastAt: null, lastFailureAt: null, batches30d: 6 }, now), false);
});

test("DataForSEO responses: tasks created, queue states, no credit, ads with their text", () => {
  const posted = m.readPostResponse(200, { status_code: 20000, tasks: [{ id: ID(1), status_code: 20100 }, { status_code: 40501 }] }, ["a b", "c d"]);
  assert.deepEqual(plain(posted), { ok: true, tasks: [{ id: ID(1), keyword: "a b" }], rejected: ["c d"] });
  assert.deepEqual(plain(m.readPostResponse(402, null, ["a b"])), { ok: false, problem: "no_credit" });
  assert.deepEqual(plain(m.readPostResponse(200, { status_code: 40200, tasks: [] }, ["a b"])), { ok: false, problem: "no_credit" });
  assert.deepEqual(plain(m.readPostResponse(200, { status_code: 20000, tasks: [{ status_code: 40200 }] }, ["a b"])), { ok: false, problem: "no_credit" });
  assert.deepEqual(plain(m.readPostResponse(401, null, ["a b"])), { ok: false, problem: "auth" });
  assert.equal(m.readTaskResult(200, { status_code: 20000, tasks: [{ status_code: 40602 }] }).state, "pending");
  assert.equal(m.readTaskResult(200, { status_code: 20000, tasks: [{ status_code: 40601 }] }).state, "pending");
  assert.deepEqual(plain(m.readTaskResult(200, { status_code: 20000, tasks: [{ status_code: 40102 }] })), { state: "ready", serp: { organic: [], paid: [], aiOverview: null, lsa: null } });
  const ready = m.readTaskResult(200, serpBody([
    { type: "paid", domain: "www.alpha-toiture.fr", title: "Couvreur Perpignan 24/7", description: "Devis gratuit en 24 h.", url: "https://alpha-toiture.fr/devis", position: "left" },
    { type: "organic", rank_group: 1, domain: "toiturepro66.fr", url: "https://toiturepro66.fr/", title: "Toiture Pro" },
    { type: "organic", rank_group: 2, domain: "toiturepro66.fr" },
    { type: "local_pack", rank_group: 1, domain: "x.fr" },
    { type: "organic", rank_group: 3, domain: "couverture-catalane.fr" },
  ]));
  assert.equal(ready.state, "ready");
  assert.deepEqual(plain(ready.serp.organic.map((r) => [r.rank, r.domain])), [[1, "toiturepro66.fr"], [3, "couverture-catalane.fr"]]);
  assert.deepEqual(plain(ready.serp.paid[0]), { domain: "alpha-toiture.fr", title: "Couvreur Perpignan 24/7", description: "Devis gratuit en 24 h.", url: "https://alpha-toiture.fr/devis", position: "left" });
  assert.equal(m.readBalance(200, { tasks: [{ result: [{ money: { balance: 48.456 } }] }] }), 48.46);
  assert.equal(m.readBalance(500, null), null);
});

test("Auction Insights rows: one line per domain, shares kept between 0 and 1, invalid values never shown", () => {
  const rows = m.readAuctionRows([
    { segments: { auctionInsightDomain: "You" }, metrics: { auctionInsightSearchImpressionShare: 0.4 } },
    { segments: { auctionInsightDomain: "alpha-toiture.fr" }, metrics: { auctionInsightSearchImpressionShare: 0.6, auctionInsightSearchPositionAboveRate: 0.3, auctionInsightSearchOverlapRate: 2 } },
    { segments: { auctionInsightDomain: "alpha-toiture.fr" }, metrics: { auctionInsightSearchImpressionShare: 0.4 } },
    { segments: {}, metrics: {} },
  ]);
  assert.deepEqual(plain(rows.map((r) => [r.domain, r.impressionShare, r.overlapRate, r.positionAboveRate])), [["alpha-toiture.fr", 0.5, null, 0.3], ["vous", 0.4, null, null]]);
});

const competitors = [{ name: "Toiture Pro", domain: "toiturepro66.fr", origin: "manual" }, { name: "Martin", domain: null, origin: "maps" }];
const auction = { status: "denied", periodStart: "2026-10-30", periodEnd: "2026-11-28", rows: [] };
const serpA = { organic: [{ rank: 1, domain: "toiturepro66.fr", url: null, title: null }, { rank: 14, domain: "couverture-catalane.fr", url: null, title: null }], paid: [{ domain: "alpha-toiture.fr", title: "Pub", description: null, url: null, position: null }] };

test("weekly report: ranks vs previous reading, unmeasured searches stay unmeasured, gaps explained", () => {
  const previous = m.buildRanksReport({ now: new Date("2026-11-22T10:00:00Z"), postedAt: "2026-11-22T09:00:00Z", clientDomain: "couverture-catalane.fr", competitors, results: [{ keyword: "couvreur perpignan", serp: { ...serpA, organic: [{ rank: 4, domain: "couverture-catalane.fr" }, { rank: 2, domain: "toiturepro66.fr" }] } }], previous: null, auction });
  const report = m.buildRanksReport({ now, postedAt: "2026-11-29T09:00:00Z", clientDomain: "couverture-catalane.fr", competitors, results: [{ keyword: "couvreur perpignan", serp: serpA }, { keyword: "toiture perpignan", serp: null }], previous, auction });
  const [a, b] = report.keywords;
  assert.deepEqual(plain(a.client), { rank: 14, before: 4 });
  assert.deepEqual(plain(a.competitors), [{ domain: "toiturepro66.fr", rank: 1, before: 2 }]);
  assert.equal(b.measured, false); assert.equal(b.client, null);
  assert.ok(report.gaps.some((g) => /1 recherche\(s\) sur 2 non relevée/.test(g)));
  assert.ok(report.gaps.some((g) => /sans site connu/.test(g)));
  assert.ok(report.gaps.some((g) => /Google refuse l'accès/.test(g)));
  const moves = m.ranksMovements(report);
  assert.equal(moves.losses[0].keyword, "couvreur perpignan");
  const signals = m.ranksSignals([{ fetched_at: now.toISOString(), data: report }], now);
  assert.match(signals.facts[0].statement, /top 10 sur 0 recherche\(s\) sur 1/);
  assert.ok(signals.facts.some((f) => /Recul Google sur « couvreur perpignan » : 4e → 14e/.test(f.statement)));
  assert.ok(signals.facts.some((f) => /Annonceurs Google Ads vus .*alpha-toiture\.fr/.test(f.statement)));
  // Repris par le rapport mensuel : positions et annonces au format de la veille.
  const serp = m.ranksAsSerp(report);
  assert.equal(serp[1].result, null);
  assert.deepEqual(plain(serp[0].result.paid), [{ domain: "alpha-toiture.fr" }]);
  const watch = watchModel.buildWatchReport({ target: { clientId: "c1", company: "Couverture Catalane", activity: "Couvreur", city: "Perpignan", domain: "couverture-catalane.fr" }, now, settings: { enabled: true, competitors: [{ name: "Toiture Pro", domain: "toiturepro66.fr" }] }, latest: null, previous: null, serp, serpConfigured: true, sites: {}, blogPublished: 1, socialPublished: 0, hasGoogleAds: false });
  assert.ok(watch.findings.some((f) => f.code === "organic_outranked"));
});

function ranksService(fakeAudit = []) {
  return loadTs("lib/competitor-ranks/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => null },
    "@/lib/core/audit": { writeAudit: async (_a, entry) => { fakeAudit.push(entry); } },
    "@/lib/local-competition/model": lc,
    "@/lib/integrations/search-console/model": { SEARCH_CONSOLE_PROVIDER: "search-console" },
    "@/lib/integrations/dataforseo-queue": { ranksTransport: () => null },
    "@/lib/integrations/google-ads/auction-insights": { readAuctionInsights: async () => ({ status: "not_configured" }) },
    "@/lib/competitor-watch/model": watchModel,
    "./model": m,
  });
}

test("service: posts one due client, collects when ready (free reads), archives the weekly reading", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const fake = createFakeSupabase({ metric_snapshots: [], audit_logs: [] }, { unique: { metric_snapshots: [["client_id", "provider", "metric_key", "period_start", "period_end"]] } });
  const audits = [], svc = ranksService(audits);
  const posts = [], gets = [];
  let ready = false;
  const transport = {
    post: async (keywords) => { posts.push(keywords); return { status: 200, body: { status_code: 20000, tasks: keywords.map((_, i) => ({ id: ID(i + 1), status_code: 20100 })) } }; },
    get: async (id) => { gets.push(id); return { status: 200, body: ready ? serpBody([{ type: "organic", rank_group: 2, domain: "couverture-catalane.fr" }]) : { status_code: 20000, tasks: [{ status_code: 40602 }] } }; },
    balance: async () => ({ status: 200, body: null }),
  };
  const deps = { db: fake.client, transport, auction: async () => ({ status: "not_linked", periodStart: null, periodEnd: null, rows: [] }) };
  const context = { targets: [{ clientId: "c1", company: "Couverture Catalane", activity: "Couvreur", city: "Perpignan", domain: "couverture-catalane.fr" }], settingsOf: () => ({ enabled: true, competitors: [] }) };
  const first = await svc.runCompetitorRanksTick(now, deps, context);
  assert.equal(first.posted, 1); assert.equal(first.searches, 1);
  assert.deepEqual(plain(posts), [["couvreur perpignan"]]);
  assert.equal(fake.tables.metric_snapshots[0].metric_key, "pending");
  const waiting = await svc.runCompetitorRanksTick(new Date(now.getTime() + 900_000), deps, context);
  assert.equal(waiting.waiting, 1); assert.equal(waiting.posted, 0, "never two batches in flight for one client");
  ready = true;
  const done = await svc.runCompetitorRanksTick(new Date(now.getTime() + 1_800_000), deps, context);
  assert.equal(done.collected, 1); assert.equal(done.posted, 0, "weekly: not due again right after");
  const weekly = fake.tables.metric_snapshots.filter((r) => r.metric_key === "weekly");
  assert.equal(weekly.length, 1); assert.equal(fake.tables.metric_snapshots.filter((r) => r.metric_key === "pending").length, 0);
  assert.equal(weekly[0].data.keywords[0].client.rank, 2);
  assert.equal(audits.at(-1).action, "competitor_ranks.collected");
});

test("AI Overview read in the same weekly reading (no extra call): block shown or not, client's site cited or not", () => {
  const ready = m.readTaskResult(200, serpBody([
    { type: "ai_overview", items: [{ type: "ai_overview_element", references: [{ domain: "www.couverture-catalane.fr", url: "https://www.couverture-catalane.fr/toiture" }, { domain: "pagesjaunes.fr" }] }] },
    { type: "organic", rank_group: 4, domain: "couverture-catalane.fr" },
  ]));
  assert.deepEqual(plain(ready.serp.aiOverview), { domains: ["couverture-catalane.fr", "pagesjaunes.fr"] });
  assert.equal(m.readTaskResult(200, serpBody([{ type: "organic", rank_group: 1, domain: "x.fr" }])).serp.aiOverview, null);
  const report = m.buildRanksReport({ now, postedAt: now.toISOString(), clientDomain: "couverture-catalane.fr", competitors: [], previous: null, auction: { status: "not_linked", periodStart: null, periodEnd: null, rows: [] },
    results: [{ keyword: "couvreur perpignan", serp: ready.serp }, { keyword: "toiture perpignan", serp: { organic: [], paid: [], aiOverview: { domains: ["autre.fr"] } } }, { keyword: "zinguerie perpignan", serp: { organic: [], paid: [], aiOverview: null } }, { keyword: "x y", serp: null }] });
  assert.deepEqual(plain(report.keywords.map((r) => r.aiOverview)), [{ present: true, cited: true }, { present: true, cited: false }, { present: false, cited: false }, null]);
  const signals = m.ranksSignals([{ fetched_at: now.toISOString(), data: report }], now);
  assert.ok(signals.facts.some((f) => /AI Overview affiché sur 2 recherche\(s\) sur 3 ; site du client cité dans 1/.test(f.statement)));
});

test("drops: leaving the top 10 or losing 5 places alerts; small moves, new or unmeasured searches do not", () => {
  const row = (keyword, rank, before, measured = true) => ({ keyword, measured, client: { rank, before }, competitors: [], top3: [], ads: [] });
  const report = { keywords: [row("a", 12, 8), row("b", 9, 3), row("c", 6, 4), row("d", null, 17), row("e", 2, null), row("f", null, 2, false)] };
  assert.deepEqual(plain(m.ranksDrops(report)), [{ keyword: "a", from: 8, to: 12 }, { keyword: "b", from: 3, to: 9 }]);
  assert.equal(m.dropFingerprint("c1", "Couvreur Perpignan"), "rank-drop:c1:couvreur-perpignan");
});

test("service: the archived weekly reading is handed to the drop alerts; an alert failure never loses the reading", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const fake = createFakeSupabase({ metric_snapshots: [{ id: "p1", client_id: "c1", provider: "competitor-ranks", metric_key: "pending", fetched_at: now.toISOString(), data: { version: 1, postedAt: now.toISOString(), tasks: [{ id: ID(1), keyword: "couvreur perpignan" }], rejected: [] } }], audit_logs: [] });
  const handed = [];
  const transport = { post: async () => ({ status: 500, body: null }), get: async () => ({ status: 200, body: serpBody([{ type: "organic", rank_group: 2, domain: "couverture-catalane.fr" }]) }), balance: async () => ({ status: 200, body: null }) };
  const context = { targets: [{ clientId: "c1", company: "Couverture Catalane", activity: "Couvreur", city: "Perpignan", domain: "couverture-catalane.fr" }], settingsOf: () => ({ enabled: true, competitors: [] }) };
  const r = await ranksService([]).runCompetitorRanksTick(now, { db: fake.client, transport, auction: async () => ({ status: "not_linked", periodStart: null, periodEnd: null, rows: [] }), alerts: async (clientId, report) => { handed.push([clientId, report.keywords[0].client.rank]); throw Error("incident"); } }, context);
  assert.equal(r.collected, 1);
  assert.deepEqual(plain(handed), [["c1", 2]]);
  assert.equal(fake.tables.metric_snapshots.filter((row) => row.metric_key === "weekly").length, 1);
});

test("alerts: incident + proposed action on a net drop, resolved when the position is back; nothing when the SEO agent is paused", async () => {
  const incidents = [], recommendations = [], resolved = [];
  let agent = { id: "a1", enabled: true, status: "Actif" };
  const alerts = loadTs("lib/competitor-ranks/alerts.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => ({ from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }) }) },
    "@/lib/agents/outputs": {
      getAgentByType: async () => agent, clientContextDenied: async () => null,
      openIncident: async (_a, input) => { incidents.push(input); return { id: `i${incidents.length}`, created: true }; },
      recordRecommendation: async (_a, input) => { recommendations.push(input); return { id: `r${recommendations.length}`, created: true }; },
      resolveIncident: async (_a, fp) => { resolved.push(fp); return 1; },
    },
    "./model": m,
  });
  const row = (keyword, rank, before) => ({ keyword, measured: true, client: { rank, before }, competitors: [], top3: [], ads: [] });
  const report = { clientDomain: "couverture-catalane.fr", keywords: [row("couvreur perpignan", 14, 6), row("toiture perpignan", 3, 4)] };
  const out = await alerts.alertRankDrops("c1", report);
  assert.deepEqual(plain(out), { alerts: 1, resolved: 1 });
  assert.match(incidents[0].title, /6ᵉ → 14ᵉ/); assert.equal(incidents[0].fingerprint, "rank-drop:c1:couvreur-perpignan");
  assert.match(recommendations[0].reason, /Proposition/);
  assert.deepEqual(resolved, ["rank-drop:c1:toiture-perpignan"]);
  agent = { id: "a1", enabled: false, status: "Pause" };
  assert.deepEqual(plain(await alerts.alertRankDrops("c1", report)), { alerts: 0, resolved: 0 });
});

test("service: no credit → audited failure, nothing archived, nothing invented; no credentials → disabled", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const fake = createFakeSupabase({ metric_snapshots: [], audit_logs: [] });
  const audits = [], svc = ranksService(audits);
  const transport = { post: async () => ({ status: 402, body: { status_code: 40200 } }), get: async () => { throw new Error("no"); }, balance: async () => ({ status: 200, body: null }) };
  const context = { targets: [{ clientId: "c1", company: "CC", activity: "Couvreur", city: "Perpignan", domain: null }], settingsOf: () => ({ enabled: true, competitors: [] }) };
  const r = await svc.runCompetitorRanksTick(now, { db: fake.client, transport, auction: async () => ({}) }, context);
  assert.equal(r.failed, 1); assert.equal(r.problem, "no_credit");
  assert.equal(audits[0].action, "competitor_ranks.failed"); assert.equal(audits[0].metadata.kind, "no_credit");
  assert.equal(fake.tables.metric_snapshots.length, 0);
  assert.equal((await svc.runCompetitorRanksTick(now, { db: fake.client, transport: null, auction: async () => ({}) }, context)).disabled, "provider");
  const off = await svc.runCompetitorRanksTick(now, { db: fake.client, transport, auction: async () => ({}) }, { ...context, settingsOf: () => ({ enabled: false, competitors: [] }) });
  assert.equal(off.posted + off.failed, 0, "watch disabled for the client: no paid call");
});

test("wiring: weekly ranks run inside the competitor watch step, feed the monthly report, the SEO and Ads briefings and the Concurrence tab", () => {
  const watch = readFileSync("lib/competitor-watch/service.ts", "utf8");
  assert.match(watch, /runCompetitorRanksTick\(now,deps\.ranks/);
  assert.match(watch, /ranksAsSerp\(ranks\)/);
  const briefing = readFileSync("lib/harness/briefing-service.ts", "utf8");
  assert.match(briefing, /ranksSignals\(ranks, ctx\.now\)/);
  assert.match(briefing, /"google-ads": async/);
  assert.match(readFileSync("components/analytics/competitor-watch.tsx", "utf8"), /<CompetitorRanksPanel state=\{state\} \/>/);
  const transport = readFileSync("lib/integrations/dataforseo-queue.ts", "utf8");
  assert.match(transport, /organic\/task_post/); assert.doesNotMatch(transport, /console\./, "never logs");
  assert.match(readFileSync("lib/integrations/google-ads/auction-insights.ts", "utf8"), /SELECT segments\.auction_insight_domain/);
});

test("service: shared monthly DataForSEO cap → nothing posted, retried in 24 h; spend recorded when posted", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const context = { targets: [{ clientId: "c1", company: "CC", activity: "Couvreur", city: "Perpignan", domain: null }], settingsOf: () => ({ enabled: true, competitors: [] }) };
  const posts = [], records = [];
  const transport = { post: async (k) => { posts.push(k); return { status: 200, body: { status_code: 20000, cost: 0.0012, tasks: [{ id: ID(1), status_code: 20100 }] } }; }, get: async () => ({ status: 200, body: { status_code: 20000, tasks: [{ status_code: 40602 }] } }), balance: async () => ({ status: 200, body: null }) };
  const audits = [], svc = ranksService(audits);
  const capped = await svc.runCompetitorRanksTick(now, { db: createFakeSupabase({ metric_snapshots: [], audit_logs: [] }).client, transport, auction: async () => ({}), meter: { reserve: async () => false, record: async (l) => records.push(l) } }, context);
  assert.equal(capped.capped, true); assert.equal(posts.length, 0); assert.equal(audits[0].metadata.kind, "capped");
  const ok = await svc.runCompetitorRanksTick(now, { db: createFakeSupabase({ metric_snapshots: [], audit_logs: [] }).client, transport, auction: async () => ({}), meter: { reserve: async () => true, record: async (l) => records.push(l) } }, context);
  assert.equal(ok.posted, 1);
  assert.deepEqual(plain(records.map((r) => [r.agent, r.mode, r.tasks, r.costUsd, r.estimated])), [["competitor-watch", "standard", 1, 0.0012, false]]);
});

test("ads from the client's zone: searches posted from the map centre (listing first), France-wide again if DataForSEO refuses the point", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const context = { targets: [{ clientId: "c1", company: "Jrenov", activity: "Couvreur", city: "Lyon", domain: "jrenov.com" }], settingsOf: () => ({ enabled: true, competitors: [] }) };
  const grids = [
    { client_id: "c1", provider: "local-geogrid", metric_key: "k:couvreur", fetched_at: "2026-11-28T09:00:00Z", data: { keyword: "couvreur", center: { lat: 45.76, lng: 4.82, origin: "competitors" } } },
    { client_id: "c1", provider: "local-geogrid", metric_key: "k:couvreur-lyon", fetched_at: "2026-11-27T09:00:00Z", data: { keyword: "couvreur lyon", center: { lat: 45.766, lng: 4.955, origin: "listing" } } },
  ];
  const posts = [];
  let refuse = false;
  const transport = { post: async (k, near) => { posts.push(near ?? null); return refuse && near ? { status: 200, body: { status_code: 20000, tasks: k.map(() => ({ status_code: 40501 })) } } : { status: 200, body: { status_code: 20000, tasks: k.map((_, i) => ({ id: ID(i + 1), status_code: 20100 })) } }; }, get: async () => ({ status: 200, body: null }), balance: async () => ({ status: 200, body: null }) };
  const svc = ranksService([]);
  const ok = await svc.runCompetitorRanksTick(now, { db: createFakeSupabase({ metric_snapshots: structuredClone(grids), audit_logs: [] }).client, transport, auction: async () => ({}) }, context);
  assert.equal(ok.posted, 1); assert.deepEqual(plain(posts), [{ lat: 45.766, lng: 4.955 }]);
  posts.length = 0; refuse = true;
  const fallback = await svc.runCompetitorRanksTick(now, { db: createFakeSupabase({ metric_snapshots: structuredClone(grids), audit_logs: [] }).client, transport, auction: async () => ({}) }, context);
  assert.equal(fallback.posted, 1); assert.deepEqual(plain(posts), [{ lat: 45.766, lng: 4.955 }, null]);
  const src = readFileSync("lib/integrations/dataforseo-queue.ts", "utf8");
  assert.match(src, /location_coordinate:`\$\{near\.lat\.toFixed\(6\)\},\$\{near\.lng\.toFixed\(6\)\},200`/);
});

test("relocate: a weekly reading made before zone searches is redone at once when the client's zone is known, never in a loop", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const context = { targets: [{ clientId: "c1", company: "Jrenov", activity: "Couvreur", city: "Lyon", domain: "jrenov.com" }], settingsOf: () => ({ enabled: true, competitors: [] }) };
  const grid = { client_id: "c1", provider: "local-geogrid", metric_key: "k:couvreur", fetched_at: "2026-11-29T08:00:00Z", data: { keyword: "couvreur", center: { lat: 45.78, lng: 4.96, origin: "listing" } } };
  const weekly = (data) => ({ client_id: "c1", provider: "competitor-ranks", metric_key: "weekly", fetched_at: "2026-11-28T13:00:00Z", localized: data.localized, data });
  const posts = [];
  const transport = { post: async (k, near) => { posts.push(near ?? null); return { status: 200, body: { status_code: 20000, tasks: k.map((_, i) => ({ id: ID(i + 1), status_code: 20100 })) } }; }, get: async () => ({ status: 200, body: null }), balance: async () => ({ status: 200, body: null }) };
  const run = (rows) => ranksService([]).runCompetitorRanksTick(now, { db: createFakeSupabase({ metric_snapshots: rows, audit_logs: [] }).client, transport, auction: async () => ({}) }, context);
  assert.equal((await run([grid, weekly({ version: 1 })])).posted, 1, "legacy France-wide reading → redone from the zone");
  assert.equal((await run([grid, weekly({ version: 1, localized: false })])).posted, 0, "France fallback after a refused point → weekly cadence");
  assert.equal((await run([weekly({ version: 1 })])).posted, 0, "zone unknown → weekly cadence");
  assert.equal(m.ranksDue({ lastAt: "2026-11-28T13:00:00Z", lastFailureAt: null, batches30d: 6, relocate: true }, now), false, "30-day cap kept");
});

test("relevé : top 10 naturel gardé et bloc Local Services lu (mêmes réponses, aucun coût en plus)", () => {
  const body = { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [
    { type: "local_services", items: [{ type: "local_services_element", title: "Toit Pro Lyon", url: "https://toitpro.fr/", rating: { value: 4.9, votes_count: 40 } }, { type: "local_services_element", title: "Jrenov" }] },
    ...Array.from({ length: 12 }, (_, i) => ({ type: "organic", rank_group: i + 1, domain: `site${i + 1}.fr`, url: `https://site${i + 1}.fr/`, title: `Site ${i + 1}` })),
  ] }] }] };
  const ready = m.readTaskResult(200, body);
  assert.equal(ready.state, "ready");
  assert.deepEqual(plain(ready.serp.lsa), [{ name: "Toit Pro Lyon", domain: "toitpro.fr", rating: 4.9, reviews: 40 }, { name: "Jrenov", domain: null, rating: null, reviews: null }]);
  const report = m.buildRanksReport({ now: new Date("2026-12-16T12:00:00Z"), postedAt: "2026-12-16T11:00:00Z", clientDomain: "site6.fr", competitors: [], results: [{ keyword: "couvreur lyon", serp: ready.serp }], previous: null, auction: { status: "not_linked", periodStart: null, periodEnd: null, rows: [] } });
  const row = report.keywords[0];
  assert.equal(row.top10.length, 10);
  assert.deepEqual(plain(row.top10[0]), { rank: 1, domain: "site1.fr", title: "Site 1" });
  assert.equal(row.client.rank, 6);
  assert.equal(row.lsa.length, 2);
  // Aucun bloc sur la page : null (lu, absent), jamais une liste inventée.
  assert.equal(m.readTaskResult(200, { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [] }] }] }).serp.lsa, null);
});
