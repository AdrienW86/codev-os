// Carte de positions Google Maps (lot 7, DataForSEO) : grille 7 × 7 autour de la fiche, une position par point,
// jamais de position inventée ; rendu dans le Rapport (ligne + PDF) et l'onglet Local.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const g = loadTs("lib/local-geogrid/model.ts");
const insights = loadTs("lib/reports/insights.ts");
const b = loadTs("lib/harness/briefing.ts");
const now = new Date("2026-11-18T10:00:00.000Z");
const plain = (value) => JSON.parse(JSON.stringify(value));

test("keywords: activity first, then non-brand Search Console queries containing the activity, 3 at most", () => {
  const kws = g.geogridKeywords({ activity: "Couvreur", company: "Couverture Catalane", queries: [
    { query: "couverture catalane avis", impressions: 900 }, { query: "couvreur perpignan", impressions: 500 }, { query: "plombier perpignan", impressions: 400 },
    { query: "couvreur zingueur perpignan", impressions: 120 }, { query: "couvreur pas cher", impressions: 50 }, { query: "Couvreur", impressions: 30 }] });
  assert.deepEqual(plain(kws), ["couvreur", "couvreur perpignan", "couvreur zingueur perpignan"]);
  assert.deepEqual(plain(g.geogridKeywords({ activity: "", company: "x", queries: [] })), []);
  assert.equal(g.geogridKey("Couvreur Perpignan"), "k:couvreur-perpignan");
});

test("center: listing coordinates first, else competitors' barycentre, else nothing", () => {
  assert.deepEqual(plain(g.geogridCenter({ client: { lat: 42.7, lng: 2.89 }, competitors: [] })), { lat: 42.7, lng: 2.89, origin: "listing" });
  assert.deepEqual(plain(g.geogridCenter({ client: null, competitors: [{ lat: 42.6, lng: 2.8 }, { lat: 42.8, lng: 3.0 }] })), { lat: 42.7, lng: 2.9, origin: "competitors" });
  assert.equal(g.geogridCenter({ client: { lat: null }, competitors: [{ lat: 1, lng: 1 }] }), null);
});

test("points: 49 points, north-west first, 1.5 km apart, centre in the middle", () => {
  const pts = g.geogridPoints({ lat: 42.7, lng: 2.9 });
  assert.equal(pts.length, 49);
  assert.deepEqual(plain(pts[24]), { lat: 42.7, lng: 2.9 });
  assert.ok(pts[0].lat > 42.7 && pts[0].lng < 2.9, "first point is north-west");
  assert.ok(Math.abs((pts[0].lat - pts[7].lat) * 111.32 - 1.5) < 0.01, "rows 1.5 km apart");
  assert.ok(Math.abs((pts[1].lng - pts[0].lng) * 111.32 * Math.cos(42.7 * Math.PI / 180) - 1.5) < 0.01, "columns 1.5 km apart");
});

test("grid: found / top 3 / average on found points; failed points are never counted as absent", () => {
  const ranks = Array(49).fill(null); ranks[24] = 1; ranks[23] = 2; ranks[25] = 5; ranks[0] = 15; ranks[48] = undefined; ranks[47] = 99;
  const grid = g.buildGeogrid({ keyword: "couvreur", center: { lat: 42.7, lng: 2.9, origin: "listing" }, ranks, now });
  assert.equal(grid.found, 4); assert.equal(grid.top3, 2); assert.equal(grid.average, 5.8);
  assert.deepEqual(plain(grid.failed), [48]); assert.equal(grid.cells[47], null, "beyond the depth = absent");
  assert.equal(g.readGeogrid(plain(grid)).found, 4);
  assert.equal(g.readGeogrid({ ...plain(grid), cells: [1, 2] }), null);
  assert.equal(g.geogridTone(2, false), "top"); assert.equal(g.geogridTone(7, false), "mid"); assert.equal(g.geogridTone(14, false), "low");
  assert.equal(g.geogridTone(null, false), "none"); assert.equal(g.geogridTone(null, true), "unknown");
  assert.equal(g.geogridDue({ lastAt: "2026-11-14T10:00:00Z", lastFailureAt: null }, now), false);
  assert.equal(g.geogridDue({ lastAt: null, lastFailureAt: null }, now), true);
});

test("report line and briefing fact state the measured points, never a fake zero", () => {
  const grid = { keyword: "couvreur", checkedAt: "2026-11-16T10:00:00Z", size: 7, spacingKm: 1.5, cells: Array(49).fill(null).map((_, i) => (i < 10 ? 2 : null)), failed: [48], found: 10, top3: 10, average: 2 };
  const lines = insights.geogridLines([grid]);
  assert.match(lines[0], /Carte Google Maps « couvreur » \(7 × 7 points sur 9 km autour de la fiche, relevé du 16 novembre\) : top 3 sur 10 points sur 48, présente sur 10, position moyenne 2 là où elle apparaît/);
  assert.equal(insights.geogridLines([{ ...grid, failed: Array.from({ length: 49 }, (_, i) => i) }]).length, 0);
  const facts = b.geogridSignals([{ metric_key: "k:couvreur", fetched_at: now.toISOString(), data: grid }]);
  assert.match(facts[0].statement, /top 3 sur 10 point\(s\) sur 48/);
  assert.equal(b.geogridSignals(null).length, 0);
});

test("wiring: DataForSEO only, coordinate search, step registered, PDF grid schema, Local tab", () => {
  const service = readFileSync("lib/local-geogrid/service.ts", "utf8");
  assert.match(service, /process\.env\.DATAFORSEO_LOGIN[\s\S]*process\.env\.DATAFORSEO_PASSWORD/);
  assert.match(service, /if\(!deps\.transport\.dataforseo\)return \{\.\.\.summary,disabled:'provider'\}/);
  assert.match(readFileSync("lib/integrations/local-competition.ts", "utf8"), /location_coordinate:`\$\{coordinate\.lat\.toFixed\(6\)\},\$\{coordinate\.lng\.toFixed\(6\)\},14z`/);
  assert.match(readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8"), /step\("local_geogrid", \(\) => runLocalGeogridTick\(new Date\(\)\)/);
  assert.match(readFileSync("lib/reports/documents/model.ts", "utf8"), /grids: z\.array\(gridSchema\)\.max\(3\)\.optional\(\)/);
  assert.match(readFileSync("app/(cockpit)/analytics/page.tsx", "utf8"), /Local · Google Maps/);
  assert.doesNotMatch(readFileSync("components/analytics/local-dashboard.tsx", "utf8"), /#[0-9a-f]{3,6}\b|rgb\(/i, "design tokens only");
});

test("report document: grids attached to the search document (or alone), validated and drawn in the PDF", () => {
  const model = loadTs("lib/reports/documents/model.ts");
  const preview = loadTs("lib/reports/email-preview.ts", { "./recipient": loadTs("lib/reports/recipient.ts"), "./documents/model": model });
  const pdf = loadTs("lib/reports/pdf.ts", { "./email-preview": preview });
  const build = loadTs("lib/reports/documents/build.ts");
  const documentPdf = loadTs("lib/reports/documents/pdf.ts", { "../pdf": pdf, "./model": model });
  const cells = Array(49).fill(null).map((_, i) => (i % 3 === 0 ? (i % 20) + 1 : null));
  const grids = build.geogridDocumentGrids([{ keyword: "couvreur", checkedAt: "2026-11-16T10:00:00Z", size: 7, spacingKm: 1.5, cells, failed: [48], found: 17, top3: 4, average: 8.4 }]);
  assert.match(grids[0].caption, /7 × 7 points sur 9 km autour de la fiche, relevé du 16\/11 : top 3 sur 4 points sur 48, présente sur 17, position moyenne 8,4/);
  const alone = build.withGeogrids(null, grids);
  assert.equal(alone.key, "search"); assert.equal(alone.grids.length, 1);
  assert.equal(build.withGeogrids(null, []), null, "no grid, no invented document");
  model.reportDocumentSchema.parse(alone);
  assert.throws(() => model.reportDocumentSchema.parse({ ...alone, grids: [{ ...grids[0], cells: [1, 2, 3] }] }));
  const buffer = documentPdf.renderReportDocumentPdf({ clientName: "Client", kindLabel: "Rapport mensuel", periodLabel: "novembre 2026", version: 1, finalized: true }, alone);
  assert.ok(buffer.length > 1000);
  assert.match(buffer.toString("latin1"), /re f/);
});

test("service: the centre point is probed first; a failure stops the grid after one request and logs status codes only", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const audits = [];
  const model = loadTs("lib/local-competition/model.ts");
  const load = () => loadTs("lib/local-geogrid/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => null },
    "@/lib/core/audit": { writeAudit: async (_actor, entry) => { audits.push(entry); } },
    "@/lib/agents/outputs": { getAgentByType: async () => ({ id: "a1", enabled: true, status: "Actif" }) },
    "@/lib/integrations/local-competition": { localCompetitionTransport: () => ({ dataforseo: null }) },
    "@/lib/local-competition/model": model,
    "./model": g,
  });
  const seed = () => createFakeSupabase({
    clients: [{ id: "c1", name: "PN", company_name: "Protection Nuisibles", activity: "Lutte anti-nuisibles", geographic_area: "Perpignan", website: "https://protection-nuisibles.fr" }],
    metric_snapshots: [{ client_id: "c1", provider: "local-competition", metric_key: "dataforseo-maps", period_end: "2026-11-18", fetched_at: "2026-11-18T09:00:00Z", data: { client: { lat: 42.78, lng: 2.89 }, competitors: [] } }],
    audit_logs: [],
  });
  let calls = 0;
  const failing = { dataforseo: async () => { calls++; return { status: 200, body: { status_code: 20000, tasks: [{ status_code: 40501 }] } }; } };
  const s1 = await load().runLocalGeogridTick(now, { db: seed().client, transport: failing });
  assert.equal(calls, 1, "one request only when the centre fails");
  assert.equal(s1.failed, 1);
  assert.deepEqual(plain({ ...audits[0].metadata }), { key: "k:lutte-anti-nuisibles", failed: 49, probe: true, http: 200, api: 20000, task: 40501, empty: 0 });
  calls = 0;
  const db = seed();
  const ok = { dataforseo: async ({ coordinate }) => { calls++; return { status: 200, body: { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [
    { type: "maps_search", rank_group: 1, title: "Autre", domain: "autre.fr" },
    ...(coordinate.lat > 42.78 ? [] : [{ type: "maps_search", rank_group: 2, title: "Protection Nuisibles", domain: "protection-nuisibles.fr" }]) ] }] }] } }; } };
  const s2 = await load().runLocalGeogridTick(now, { db: db.client, transport: ok });
  assert.equal(calls, 49); assert.equal(s2.collected, 1);
  const row = db.tables.metric_snapshots.find((r) => r.provider === "local-geogrid");
  assert.equal(row.metric_key, "k:lutte-anti-nuisibles");
  assert.equal(row.data.found, 28, "present on the 4 southern rows (centre row included)"); assert.equal(row.data.top3, 28);
});

test("service: a point that returns no listing at all is 'not measured', never 'absent'", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const audits = [];
  const svc = loadTs("lib/local-geogrid/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => null },
    "@/lib/core/audit": { writeAudit: async (_a, entry) => { audits.push(entry); } },
    "@/lib/agents/outputs": { getAgentByType: async () => ({ id: "a1", enabled: true, status: "Actif" }) },
    "@/lib/integrations/local-competition": { localCompetitionTransport: () => ({ dataforseo: null }) },
    "@/lib/local-competition/model": loadTs("lib/local-competition/model.ts"),
    "./model": g,
  });
  const fake = createFakeSupabase({
    clients: [{ id: "c1", name: "PN", company_name: "Protection Nuisibles", activity: "Lutte anti-nuisibles", geographic_area: "Perpignan", website: null }],
    metric_snapshots: [{ client_id: "c1", provider: "local-competition", metric_key: "dataforseo-maps", period_end: "2026-11-18", fetched_at: "2026-11-18T09:00:00Z", data: { client: { lat: 42.78, lng: 2.89 }, competitors: [] } }],
    audit_logs: [],
  });
  let calls = 0;
  const empty = { dataforseo: async () => { calls++; return { status: 200, body: { status_code: 20000, tasks: [{ status_code: 40102 }] } }; } };
  const s = await svc.runLocalGeogridTick(now, { db: fake.client, transport: empty });
  assert.equal(calls, 1); assert.equal(s.collected, 0); assert.equal(s.failed, 1);
  assert.equal(audits[0].metadata.task, 40102); assert.equal(audits[0].metadata.empty, 1);
  assert.equal(fake.tables.metric_snapshots.filter((r) => r.provider === "local-geogrid").length, 0, "no grid of fake absences");
});

test("retry guard: the most recent failure per search is kept, whatever the read order (no probe every 15 min)", () => {
  const src = readFileSync(new URL("../lib/local-geogrid/service.ts", import.meta.url), "utf8");
  assert.match(src, /\.eq\('action',FAILURE_ACTION\)\.gte\('created_at',since\(2\)\)\.order\('created_at',\{ascending:false\}\)/);
  assert.match(src, /if\(!lastFailure\.has\(k\)\|\|lastFailure\.get\(k\)!<row\.created_at\)\{lastFailure\.set\(k,row\.created_at\);/);
  // Échec il y a 2 h, plus jamais relevé : pas de nouvel essai avant 24 h.
  assert.equal(g.geogridDue({ lastAt: null, lastFailureAt: "2026-11-18T08:00:00Z" }, now), false);
  assert.equal(g.geogridDue({ lastAt: null, lastFailureAt: "2026-11-16T08:00:00Z" }, now), true);
});

// ── Carte des concurrents (pack local + annonces Maps) ─────────────────────────────────────────────────────────────
const listing = (rank, name, extra = {}) => ({ rank, name, placeId: `p-${name}`, domain: null, rating: 4.5, reviews: 10, lat: 45.76, lng: 4.83, ...extra });

test("competitor layer: rivals ranked by points led, client excluded, podium per point, Maps ads counted; old grids still read", () => {
  const ranks = Array(49).fill(null), serps = Array(49).fill(null);
  for (let i = 0; i < 49; i++) {
    ranks[i] = i < 10 ? 2 : null;
    serps[i] = { listings: [listing(1, i < 30 ? "Toiture A" : "Toiture B"), listing(2, i < 10 ? "Jrenov" : "Toiture C"), listing(3, "Toiture C")], paid: i % 2 ? [{ name: "Pub Toit", domain: "pubtoit.fr" }] : [] };
  }
  ranks[48] = undefined; serps[48] = undefined;
  const grid = g.buildGeogrid({ keyword: "couvreur", center: { lat: 45.76, lng: 4.83, origin: "listing" }, ranks, now, serps, isClient: (r) => r.name === "Jrenov" });
  assert.deepEqual(plain(grid.rivals.map((r) => r.name)), ["Toiture A", "Toiture B", "Toiture C"]);
  assert.deepEqual(plain(grid.podium[0]), [0, 2], "client at 2nd place is left out of the podium");
  assert.deepEqual(plain(grid.podium[40]), [1, 2]);
  assert.deepEqual(plain(grid.podium[48]), [], "failed point: nothing invented");
  const stats = g.rivalStats(grid);
  assert.equal(stats[0].first, 30); assert.equal(stats[1].first, 18); assert.equal(stats[2].top3, 48); assert.equal(stats[0].distanceKm, 0);
  assert.deepEqual(plain(g.advertiserStats(grid)), [{ name: "Pub Toit", domain: "pubtoit.fr", points: 24 }]);
  const back = g.readGeogrid(plain(grid));
  assert.deepEqual(plain(back.podium), plain(grid.podium)); assert.equal(back.rivals.length, 3); assert.equal(back.advertisers.length, 1);
  const old = g.readGeogrid({ ...plain(grid), rivals: undefined, podium: undefined, advertisers: undefined, adCells: undefined });
  assert.equal(old.rivals, undefined); assert.deepEqual(plain(g.rivalStats(old)), []);
  assert.equal(g.readGeogrid({ ...plain(grid), podium: [[0]] }).rivals, undefined, "podium of the wrong size is dropped");
});

test("Maps ads: only maps_paid items, first response shape unverified so nothing else is read", () => {
  const m = loadTs("lib/local-competition/model.ts");
  const body = { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [
    { type: "maps_paid_item", title: "Toiture Pub", domain: "www.toiturepub.fr" }, { type: "maps_search", title: "Organique" }, { type: "maps_paid_item", title: "Toiture Pub" }] }] }] };
  assert.deepEqual(plain(m.readMapsPaid(body)), [{ name: "Toiture Pub", domain: "toiturepub.fr" }]);
  assert.deepEqual(plain(m.readMapsPaid({ status_code: 40200 })), []);
});

test("centre: a listing found by the company-name search wins over the competitors' barycentre", () => {
  const competition = { client: null, competitors: [{ lat: 45.7, lng: 4.8 }, { lat: 45.8, lng: 4.9 }] };
  const located = g.readListingLocation({ version: 1, query: "Jrenov Lyon", checkedAt: now.toISOString(), found: { name: "Jrenov", lat: 45.77, lng: 4.95 } });
  assert.deepEqual(plain(g.geogridCenter(competition, located)), { lat: 45.77, lng: 4.95, origin: "listing" });
  assert.equal(g.geogridCenter(competition, { ...located, found: null }).origin, "competitors");
  assert.equal(g.listingQuery({ company: "Jrenov", city: "Lyon" }), "Jrenov Lyon");
});

test("service: unlocated listing → one company-name search, grid recentred on the listing, competitors stored per point", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const svc = loadTs("lib/local-geogrid/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => null },
    "@/lib/core/audit": { writeAudit: async () => {} },
    "@/lib/agents/outputs": { getAgentByType: async () => ({ id: "a1", enabled: true, status: "Actif" }) },
    "@/lib/integrations/local-competition": { localCompetitionTransport: () => ({ dataforseo: null }) },
    "@/lib/local-competition/model": loadTs("lib/local-competition/model.ts"),
    "./model": g,
  });
  const fake = createFakeSupabase({
    clients: [{ id: "c1", name: "Jrenov", company_name: "Jrenov", activity: "Couvreur", geographic_area: "Lyon et périphérie", website: "https://www.jrenov.com/" }],
    metric_snapshots: [
      { client_id: "c1", provider: "local-competition", metric_key: "dataforseo-maps", period_end: "2026-11-18", fetched_at: "2026-11-18T09:00:00Z", data: { client: null, competitors: [{ lat: 45.75, lng: 4.82 }, { lat: 45.77, lng: 4.84 }] } },
      { client_id: "c1", provider: "local-geogrid", metric_key: "k:couvreur", period_end: "2026-11-17", fetched_at: "2026-11-17T09:00:00Z", origin: "competitors", data: {} },
    ],
    audit_logs: [],
  });
  const searches = [];
  const items = (list) => ({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: list }] }] });
  const transport = { dataforseo: async ({ keyword, coordinate }) => {
    searches.push({ keyword, coordinate: coordinate ?? null });
    if (!coordinate) return { status: 200, body: items([{ type: "maps_search", rank_group: 1, title: "JRENOV", domain: "jrenov.com", latitude: 45.766, longitude: 4.955 }]) };
    return { status: 200, body: items([{ type: "maps_search", rank_group: 1, title: "Toiture A", place_id: "pa", latitude: 45.76, longitude: 4.9 }, { type: "maps_search", rank_group: 2, title: "Jrenov", domain: "jrenov.com" }, { type: "maps_paid_item", title: "Pub Toit", domain: "pubtoit.fr" }]) };
  } };
  const s = await svc.runLocalGeogridTick(now, { db: fake.client, transport });
  assert.equal(s.located, 1); assert.equal(s.collected, 1);
  assert.deepEqual(plain(searches[0]), { keyword: "Jrenov Lyon", coordinate: null }, "company + city, no grid point");
  assert.equal(searches.length, 50);
  const located = fake.tables.metric_snapshots.find((r) => r.provider === "local-geogrid-listing");
  assert.deepEqual(plain(located.data.found), { name: "JRENOV", lat: 45.766, lng: 4.955 });
  const grid = fake.tables.metric_snapshots.find((r) => r.provider === "local-geogrid" && r.data.version === 1);
  assert.equal(grid.metric_key, "k:couvreur", "recentred grid re-measured without waiting a week");
  assert.deepEqual(plain(grid.data.center), { lat: 45.766, lng: 4.955, origin: "listing" });
  assert.equal(grid.data.found, 49); assert.deepEqual(plain(grid.data.rivals.map((r) => r.name)), ["Toiture A"]);
  assert.deepEqual(plain(grid.data.podium[0]), [0]); assert.equal(grid.data.advertisers[0].domain, "pubtoit.fr");
  searches.length = 0;
  await svc.runLocalGeogridTick(new Date(now.getTime() + 900_000), { db: fake.client, transport });
  assert.equal(searches.filter((x) => !x.coordinate).length, 0, "located once, not every tick");
});

test("competitor map UI: tokens only, linked from the Local tab, ads on Google search reuse the Concurrence tab", () => {
  const ui = readFileSync("components/analytics/competitor-map.tsx", "utf8");
  assert.doesNotMatch(ui, /#[0-9a-f]{3,6}\b|rgb\(/i);
  assert.match(ui, /source=competition|clientHref/);
  assert.match(readFileSync("components/analytics/local-dashboard.tsx", "utf8"), /<CompetitorMapSection grids=\{state\.grids\} located=\{state\.located\}/);
});

test("competitor map PDF: grids, Maps ads and Google ads comparison drawn from archived readings only", () => {
  const pdfLib = loadTs("lib/reports/pdf.ts", { "./email-preview": loadTs("lib/reports/email-preview.ts", { "./recipient": loadTs("lib/reports/recipient.ts"), "./documents/model": loadTs("lib/reports/documents/model.ts") }) });
  const pdf = loadTs("lib/local-geogrid/pdf.ts", { "@/lib/reports/pdf": pdfLib, "./model": g, "@/lib/competitor-ranks/model": {}, "@/lib/ads-map/model": { adsMapSentence: () => "" } });
  const ranks = Array(49).fill(null), serps = Array(49).fill(null).map((_, i) => ({ listings: [listing(1, i % 2 ? "Toiture A" : "Toiture B"), listing(2, "Jrenov")], paid: i === 3 ? [{ name: "Pub Toit", domain: "pubtoit.fr" }] : [] }));
  ranks[24] = 1;
  const grid = g.readGeogrid(plain(g.buildGeogrid({ keyword: "couvreur", center: { lat: 45.78, lng: 4.96, origin: "listing" }, ranks, now, serps, isClient: (r) => r.name === "Jrenov" })));
  const report = { version: 1, checkedAt: now.toISOString(), postedAt: now.toISOString(), clientDomain: "jrenov.com", competitors: [], searches: 2, localized: true, gaps: ["Auction Insights : Google refuse l'accès à ces données pour ce compte Google Ads."], auction: { status: "denied", periodStart: null, periodEnd: null, rows: [] },
    keywords: [{ keyword: "couvreur lyon", measured: true, client: null, competitors: [], top3: [], ads: [{ domain: "toitpro.fr", title: "Couvreur Lyon 24/7", description: "Devis gratuit", url: null, position: "top" }] }, { keyword: "toiture lyon", measured: false, client: null, competitors: [], top3: [], ads: [] }] };
  const text = (buf) => buf.toString("latin1");
  const hex = (s) => Buffer.from(s, "latin1").toString("hex");
  const out = pdf.renderCompetitorMapPdf({ clientName: "Jrenov", generatedAt: now, grids: [grid], located: null, ranks: report });
  assert.ok(text(out).startsWith("%PDF-1.4"));
  assert.ok(text(out).includes(hex("TOITPRO.FR".toLowerCase())), "advertiser of the Google search listed");
  assert.ok(text(out).includes(hex("Toiture A")), "rival listed");
  assert.ok(!text(out).includes(hex("Auction Insights : Google refuse")), "internal access gaps stay out of the client PDF");
  assert.ok(text(out).includes(hex("Votre position depuis chaque point")) && text(out).includes(hex("1/49")), "client-facing maps and summary figures");
  assert.ok(text(out).includes(hex("Pub Toit")) || text(out).includes(hex("Annonces Google Maps vues")), "Maps ads listed");
  const empty = pdf.renderCompetitorMapPdf({ clientName: "X", generatedAt: now, grids: [], located: { query: "X Lyon", checkedAt: now.toISOString(), found: null }, ranks: null });
  assert.ok(text(empty).includes(hex("Aucune carte des concurrents")), "no data → said, nothing invented");
  assert.equal(pdf.competitorMapPdfFilename("Jrenov", now), "carte-concurrents-jrenov-2026-11-18.pdf");
  assert.match(readFileSync("app/api/analytics/competitor-map/pdf/route.ts", "utf8"), /await requireAdmin\(\)/);
});

test("map summary in plain words: rank near the listing, radius in the top 3, age of the reading; street background credited", () => {
  const cells = Array(49).fill(null);
  cells[24] = 1; cells[25] = 2; cells[32] = 5; // centre, 1 pas à l'est, 1 pas au sud-est
  const grid = g.readGeogrid({ version: 1, keyword: "couvreur", checkedAt: "2026-12-02T14:15:29.638Z", size: 7, spacingKm: 1.5, depth: 20, center: { lat: 45.78, lng: 4.96, origin: "listing" }, cells, failed: [], top3: 2, found: 3, average: 2.7 });
  const s = g.geogridSummary(grid, new Date("2026-12-07T12:00:00Z"));
  assert.equal(s.centerRank, 1);
  assert.equal(s.top3Km, 1.5);
  assert.equal(s.foundKm, 2.1);
  assert.equal(s.ageDays, 5);
  assert.equal(g.geogridSummary({ ...grid, checkedAt: "2026-12-06T23:15:27.536Z" }, new Date("2026-12-07T12:00:00Z")).ageDays, 0, "00:15 Paris on the 7th is today, not « il y a 1 jour »");
  const street = readFileSync("components/analytics/street-map.tsx", "utf8");
  assert.match(street, /tile\.openstreetmap\.org/);
  assert.match(street, /© OpenStreetMap/);
  assert.doesNotMatch(readFileSync("components/analytics/geogrid-summary.tsx", "utf8"), /#[0-9a-f]{3,6}\b/i);
});

test("map searches chosen in the client settings replace the automatic choice", () => {
  const auto = g.geogridKeywords({ activity: "Couvreur", company: "Jrenov", queries: [{ query: "couvreur ouest lyonnais", impressions: 50 }] });
  assert.deepEqual(plain(auto), ["couvreur", "couvreur ouest lyonnais"]);
  assert.deepEqual(plain(g.geogridKeywords({ activity: "Couvreur", company: "Jrenov", queries: [{ query: "couvreur ouest lyonnais", impressions: 50 }], manual: ["Couvreur", "couvreur Meyzieu", "couvreur décines-charpieu", "toiture lyon"] })), ["couvreur", "couvreur meyzieu", "couvreur décines-charpieu"]);
  assert.match(readFileSync("supabase/migrations/20261243000000_competitor_watch_map_keywords.sql", "utf8"), /add column if not exists map_keywords jsonb/);
  assert.match(readFileSync("lib/local-geogrid/service.ts", "utf8"), /manual:manualBy\.get\(target\.clientId\)/);
});

test("listing pinned far from the competitors (siège, zone de service) → grid centred on the customers' zone, distance kept", () => {
  // Protection Nuisibles : fiche à 42.785,2.453 (arrière-pays), concurrents « lutte anti-nuisibles Perpignan » vers 42.68,2.91.
  const snap = { client: { lat: 42.785347, lng: 2.453251 }, competitors: [{ lat: 42.697219, lng: 2.909647 }, { lat: 42.681444, lng: 2.896885 }, { lat: 42.68143, lng: 2.933554 }] };
  const c = g.geogridCenter(snap);
  assert.equal(c.origin, "zone");
  assert.ok(c.listingKm > 35 && c.listingKm < 42, String(c.listingKm));
  assert.ok(Math.abs(c.lat - 42.6867) < 0.01 && Math.abs(c.lng - 2.9134) < 0.01);
  // Jrenov : fiche à Décines, concurrents vers Lyon centre (~11 km) → la fiche reste le centre.
  assert.equal(g.geogridCenter({ client: { lat: 45.784946, lng: 4.960848 }, competitors: [{ lat: 45.76, lng: 4.83 }, { lat: 45.765, lng: 4.82 }] }).origin, "listing");
  const grid = g.readGeogrid(plain(g.buildGeogrid({ keyword: "dératisation", center: c, ranks: Array(49).fill(null), now })));
  assert.equal(grid.center.origin, "zone");
  assert.match(g.geogridCenterLabel(grid.center), /zone des concurrents.*placée à 3\d,\d km/);
  assert.match(readFileSync("lib/competitor-ranks/service.ts", "utf8"), /centers\.find\(c=>c\.origin==='zone'\)/);
});

test("empty Maps search (DataForSEO 40102): no new paid grid before 30 days, provider failures still retried after 24 h", () => {
  const emptyMeta = { key: "k:entreprise-anti-loirs-occitanie", task: 40102, empty: 1, queue: true, failed: 49 };
  assert.equal(g.geogridEmptyFailure(emptyMeta), true);
  assert.equal(g.geogridEmptyFailure({ task: 40200, empty: 0, probe: true }), false);
  assert.equal(g.geogridEmptyFailure(null), false);
  const twoDaysAgo = "2026-11-16T10:00:00Z", fortyDaysAgo = "2026-10-09T10:00:00Z";
  assert.equal(g.geogridDue({ lastAt: null, lastFailureAt: twoDaysAgo, lastFailureEmpty: true }, now), false);
  assert.equal(g.geogridDue({ lastAt: null, lastFailureAt: twoDaysAgo, lastFailureEmpty: false }, now), true);
  assert.equal(g.geogridDue({ lastAt: null, lastFailureAt: fortyDaysAgo, lastFailureEmpty: true }, now), true);
});
