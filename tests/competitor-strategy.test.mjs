// Agent Stratège concurrence (lot 1) : communes gagnées / à portée / à conquérir à partir des cartes Google Maps,
// plan d'attaque, communes citables par les publications (lot 2). Jamais de position ni de commune inventée.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";
import { createFakeSupabase } from "./helpers/fake-supabase.mjs";

const m = loadTs("lib/competitor-strategy/model.ts");
const now = new Date("2026-12-09T10:00:00.000Z");
const plain = (v) => JSON.parse(JSON.stringify(v));

// Grille 3 × 3 : colonne ouest = Canet, centre = Perpignan, colonne est = Saint-Estève (index 0..8, ligne par ligne).
const canet = { code: "66037", name: "Canet-en-Roussillon" }, perp = { code: "66136", name: "Perpignan" }, este = { code: "66172", name: "Saint-Estève" };
const communes = [canet, perp, este, canet, perp, este, canet, perp, este];
const grid = (cells, extra = {}) => ({ keyword: "dératisation", checkedAt: "2026-12-08T03:00:00.000Z", size: 3, spacingKm: 1.5, center: { lat: 42.7, lng: 2.9, origin: "listing" }, cells, failed: [], ...extra });

test("communes: won = top 3 on most points, reachable = visible outside top 3, lost = absent; failed points never count", () => {
  const g = grid([null, 1, 7, null, 2, 12, 15, 9, null], { failed: [8],
    rivals: [{ name: "Rival A", reviews: 800, rating: 4.9 }, { name: "Rival B", reviews: 120, rating: 4.6 }], podium: [[0], [], [1], [0], [], [1], [0, 1], [1], []] });
  const zones = m.communeZones(g, communes);
  const by = Object.fromEntries(zones.map((z) => [z.name, z]));
  assert.equal(by["Perpignan"].status, "won");
  assert.equal(by["Perpignan"].top3, 2);
  assert.equal(by["Saint-Estève"].status, "reachable");
  assert.equal(by["Saint-Estève"].measured, 2, "failed point excluded");
  assert.equal(by["Saint-Estève"].bestRank, 7);
  assert.equal(by["Canet-en-Roussillon"].status, "reachable");
  assert.equal(by["Canet-en-Roussillon"].bestRank, 15);
  assert.deepEqual(plain(by["Canet-en-Roussillon"].leader), { name: "Rival A", first: 3 });
  assert.equal(zones[zones.length - 1].name, "Perpignan", "won communes listed last");
});

test("unknown commune becomes a sector (direction + distance) that is never quotable", () => {
  const zones = m.communeZones(grid([null, null, null, null, 1, null, null, null, null]), [null, null, null, null, perp, null, null, null, null]);
  const sectors = zones.filter((z) => !z.place);
  assert.ok(sectors.length >= 4);
  assert.ok(sectors.every((z) => /^secteur (nord|sud|est|ouest|nord-est|nord-ouest|sud-est|sud-ouest) \(\d+ km\)$/.test(z.name)), sectors.map((z) => z.name).join(" | "));
  assert.equal(m.sectorLabel(4, 3, 1.5), "centre de la carte");
  assert.equal(m.sectorLabel(1, 3, 1.5), "secteur nord (2 km)");
});

test("strategy: reachable before lost, won never targeted, one entry per commune (best keyword), gaps from the top 3", () => {
  const g1 = grid([null, 1, 5, null, 1, 6, null, 2, null], { rivals: [{ name: "Rival A", reviews: 800, rating: 4.9 }, { name: "Rival B", reviews: 400, rating: 4.8 }], podium: [[0], [], [1], [0], [], [1], [0], [], [1]] });
  const g2 = grid([4, 1, null, 6, 2, null, null, 1, null], { keyword: "nid de guêpes" });
  const report = m.buildStrategy({ grids: [{ grid: g1, communes }, { grid: g2, communes }], clientName: "Protection Nuisibles", now, client: { reviews: 120, rating: 4.4 } });
  assert.deepEqual(plain(report.targets.map((t) => [t.commune, t.keyword, t.status])), [["Canet-en-Roussillon", "nid de guêpes", "reachable"], ["Saint-Estève", "dératisation", "reachable"]]);
  assert.match(report.targets[0].reason, /Canet-en-Roussillon.*au mieux 4ᵉ.*« nid de guêpes »/);
  assert.ok(!report.targets.some((t) => t.commune === "Perpignan"));
  assert.deepEqual(plain(report.gaps.map((g) => g.code)), ["reviews_gap", "rating_gap"]);
  assert.match(report.gaps[0].detail, /120 avis.*600/);
  assert.equal(Object.keys(report.communes).length, 9, "commune of every point remembered");
  const again = m.readStrategy(JSON.parse(JSON.stringify(report)));
  assert.deepEqual(plain(again), plain(report), "round trip");
  assert.equal(m.readStrategy({ version: 2 }), null);
});

test("far listing gap when the grid had to be centred on the customers' zone", () => {
  const g = grid([null, null, null, null, null, null, null, null, null], { center: { lat: 42.7, lng: 2.9, origin: "zone", listingKm: 37.2 } });
  const report = m.buildStrategy({ grids: [{ grid: g, communes }], clientName: "PN", now });
  assert.equal(report.gaps[0].code, "far_listing");
  assert.match(report.gaps[0].detail, /37,2 km/);
  assert.equal(report.targets[0].status, "lost");
});

test("content targets: real communes only, fresh plan only, 3 at most", () => {
  const report = { version: 1, checkedAt: now.toISOString(), keywords: [], gaps: [], communes: {}, targets: [
    { commune: "secteur nord (2 km)", code: null, place: false, keyword: "x", status: "lost", bestRank: null, points: 2, leader: null, reason: "" },
    ...["A", "B", "C", "D"].map((c) => ({ commune: c, code: "66000", place: true, keyword: "x", status: "reachable", bestRank: 5, points: 2, leader: null, reason: "" }))] };
  assert.deepEqual(plain(m.contentTargets(report, now).map((t) => t.commune)), ["A", "B", "C"]);
  assert.deepEqual(plain(m.contentTargets(report, new Date(now.getTime() + 22 * 86_400_000))), []);
  assert.deepEqual(plain(m.contentTargets(null, now)), []);
});

test("due: only when a newer map exists, 6 h pause after a failure", () => {
  assert.equal(m.strategyDue({ lastPlanAt: null, lastGridAt: "2026-12-08T00:00:00Z", lastFailureAt: null }, now), true);
  assert.equal(m.strategyDue({ lastPlanAt: "2026-12-08T05:00:00Z", lastGridAt: "2026-12-08T00:00:00Z", lastFailureAt: null }, now), false);
  assert.equal(m.strategyDue({ lastPlanAt: "2026-12-01T05:00:00Z", lastGridAt: "2026-12-08T00:00:00Z", lastFailureAt: "2026-12-09T07:00:00Z" }, now), false);
  assert.equal(m.strategyDue({ lastPlanAt: null, lastGridAt: null, lastFailureAt: null }, now), false);
  assert.deepEqual(plain(m.readCommune([{ nom: "Perpignan", code: "66136" }])), { code: "66136", name: "Perpignan" });
  assert.equal(m.readCommune([]), null);
  assert.equal(m.readCommune([{ nom: "x", code: "<script>" }]), null);
});

const geoModel = loadTs("lib/local-geogrid/model.ts");
function service(db) {
  return loadTs("lib/competitor-strategy/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => db.client },
    "@/lib/core/audit": { writeAudit: async (_a, entry) => { db.tables.audit_logs.push({ ...entry, created_at: now.toISOString() }); } },
    "@/lib/agents/outputs": { getAgentByType: async () => ({ id: "seo", enabled: true, status: "Actif" }) },
    "@/lib/local-competition/model": { COMPETITION_PROVIDER: "local-competition" },
    "@/lib/local-geogrid/model": geoModel,
    "./model": m,
  });
}
const gridRow = (cells) => ({ id: "g1", client_id: "c1", provider: "local-geogrid", metric_key: "k:deratisation", fetched_at: "2026-12-08T03:00:00.000Z",
  data: { version: 1, keyword: "dératisation", checkedAt: "2026-12-08T03:00:00.000Z", size: 3, spacingKm: 1.5, depth: 20, center: { lat: 42.7, lng: 2.9, origin: "listing" }, cells, failed: [], found: 0, top3: 0, average: null } });

test("service: plans the client with a new map, remembers communes, no second lookup while the map does not move", async () => {
  const db = createFakeSupabase({ metric_snapshots: [gridRow([null, 1, 7, null, 2, 12, 15, 9, null])], audit_logs: [], clients: [{ id: "c1", name: "PN", company_name: "Protection Nuisibles" }], client_competitor_watch: [] });
  let calls = 0;
  const lookup = async (p) => { calls++; return p.lng < 2.89 ? canet : p.lng > 2.91 ? este : perp; };
  const s = service(db);
  const r = await s.runCompetitorStrategyTick(now, { db: db.client, lookup });
  assert.deepEqual(plain(r), { planned: 1, failed: 0, lookups: 9, targets: 2 });
  const plan = db.tables.metric_snapshots.find((row) => row.provider === "competitor-strategy");
  assert.ok(plan, "plan saved");
  assert.deepEqual(plain(plan.data.targets.map((t) => t.commune)), ["Saint-Estève", "Canet-en-Roussillon"]);
  assert.equal(calls, 9);
  // Nouvelle carte au même endroit : plan refait sans relancer l'API Géo.
  db.tables.metric_snapshots.push({ ...gridRow([1, 1, 1, 1, 1, 1, 1, 1, 1]), id: "g2", fetched_at: "2026-12-10T09:00:00.000Z" });
  const later = new Date("2026-12-10T10:00:00.000Z");
  const r2 = await s.runCompetitorStrategyTick(later, { db: db.client, lookup });
  assert.equal(r2.planned, 1); assert.equal(r2.lookups, 0); assert.equal(calls, 9);
  // Plus rien de neuf : rien n'est refait.
  assert.deepEqual(plain(await s.runCompetitorStrategyTick(later, { db: db.client, lookup })), { planned: 0, failed: 0, lookups: 0 });
});

test("service: Géo API down on a first plan = failure logged, nothing saved, retried after 6 h", async () => {
  const db = createFakeSupabase({ metric_snapshots: [gridRow([null, 1, 7, null, 2, 12, 15, 9, null])], audit_logs: [], clients: [{ id: "c1", name: "PN", company_name: null }], client_competitor_watch: [] });
  const s = service(db);
  const r = await s.runCompetitorStrategyTick(now, { db: db.client, lookup: async () => { throw new Error("down"); } });
  assert.equal(r.failed, 1);
  assert.equal(db.tables.metric_snapshots.filter((row) => row.provider === "competitor-strategy").length, 0);
  assert.equal(db.tables.audit_logs[0].action, "competitor_strategy.failed");
  assert.equal((await s.runCompetitorStrategyTick(new Date(now.getTime() + 3_600_000), { db: db.client, lookup: async () => perp })).planned, 0, "pause after failure");
});

test("publications: target communes become allowed places and the local focus rotates on the least cited commune", () => {
  const editorialText = loadTs("lib/publications/editorial-text.ts");
  const plan = loadTs("lib/publications/editorial-plan.ts", {
    "./editorial-text": editorialText,
    "./editorial-memory": loadTs("lib/publications/editorial-memory.ts", { "./editorial-text": editorialText }),
    "./editorial-photos": loadTs("lib/publications/editorial-photos.ts", { "./editorial-text": editorialText }),
    "./editorial-guards": { INTRO_FIX: {} },
    "./editorial-places": loadTs("lib/publications/editorial-places.ts", { "./editorial-text": editorialText }),
  });
  const targets = [{ place: "Canet-en-Roussillon", keyword: "dératisation", status: "reachable" }, { place: "Saint-Estève", keyword: "nid de guêpes", status: "lost" }];
  const history = [{ subject: "Dératisation à Canet-en-Roussillon : les bons réflexes", services: [], openings: [], ctas: [], photos: [], platforms: [], date: null }];
  const focus = plan.chooseLocalFocus(targets, history, ["Dératisation", "Destruction de nids de guêpes"]);
  assert.equal(focus.place, "Saint-Estève", "Canet already cited recently");
  assert.equal(plan.chooseLocalFocus([], history, []), null);
  const p = plan.buildEditorialPlan({ history: [], services: ["Dératisation"], media: [], zone: "Perpignan", now, localTargets: targets });
  assert.deepEqual(plain(p.allowedPlaces), ["Perpignan", "Canet-en-Roussillon", "Saint-Estève"]);
  assert.deepEqual(plain(p.localFocus), { place: "Canet-en-Roussillon", keyword: "dératisation", service: "Dératisation" });
  assert.equal(plan.buildEditorialPlan({ history: [], services: [], media: [], zone: null, now }).localFocus, undefined, "no plan = no focus");
  const compact = plan.compactEditorial({ history: [], plan: p });
  assert.deepEqual(plain(compact.local_focus), { place: "Canet-en-Roussillon", search: "dératisation", service: "Dératisation" });
});

test("wiring: scheduler step, publication context, local tab and manual launch", () => {
  assert.match(readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8"), /step\("competitor_strategy", \(\) => runCompetitorStrategyTick\(new Date\(\)\)/);
  const ctx = readFileSync("lib/publications/agent-v2/context.ts", "utf8");
  assert.match(ctx, /latestStrategy\(clientId\)\.catch\(\(\)=>null\)/);
  assert.match(ctx, /contentTargets\(strategy\?\.report\?\?null,now\)/);
  assert.match(readFileSync("lib/publications/agent-v2/selection.ts", "utf8"), /\(input\.localTargets\?\?\[\]\)\.map\(t=>t\.place\)/, "target communes are quotable facts for the place guard");
  assert.match(readFileSync("lib/publications/agent-v2/prompt.ts", "utf8"), /local_focus \(si présent\).*N’affirme jamais un chantier/);
  assert.match(readFileSync("components/analytics/local-dashboard.tsx", "utf8"), /<CompetitorStrategySection report=\{state\.strategy\}/);
  const launch = loadTs("lib/launch/catalog.ts").launchTask("competitor-strategy");
  assert.ok(launch && !launch.paid);
});
