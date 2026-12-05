// Positions Google (Agent SEO) : position réelle du site dans les 20 premiers résultats, AI Overview et AI Mode,
// pour les clients dont le suivi est activé ; jamais de position inventée ; recul net = alerte ; plafond DataForSEO respecté.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";
import { createFakeSupabase } from "./helpers/fake-supabase.mjs";

const lc = loadTs("lib/local-competition/model.ts");
const m = loadTs("lib/organic-rank/model.ts", { "@/lib/local-competition/model": lc });
const plain = (value) => JSON.parse(JSON.stringify(value));
const C1 = "0b6a1f7e-3c55-4d2a-9a51-5e2f6c7d8e90", C2 = "1b6a1f7e-3c55-4d2a-9a51-5e2f6c7d8e91";
const serp = (items, cost = 0.002) => ({ status: 200, body: { status_code: 20000, cost, tasks: [{ status_code: 20000, result: [{ items }] }] } });

test("reading: client's own site within the top 20 (subdomain ok), AI Overview citation, failures never become positions", () => {
  const body = serp([
    { type: "ai_overview", items: [{ type: "ai_overview_element", references: [{ domain: "www.protection-nuisibles.fr", url: "https://www.protection-nuisibles.fr/rats" }] }] },
    { type: "organic", rank_group: 1, domain: "autre.fr", url: "https://autre.fr/" },
    { type: "organic", rank_group: 4, domain: "www.protection-nuisibles.fr", url: "https://www.protection-nuisibles.fr/deratisation" },
  ]).body;
  assert.deepEqual(plain(m.readOrganicRank(body, "protection-nuisibles.fr")), { rank: 4, url: "https://www.protection-nuisibles.fr/deratisation", aiOverview: { present: true, cited: true } });
  assert.deepEqual(plain(m.readOrganicRank(serp([{ type: "organic", rank_group: 2, domain: "autre.fr" }]).body, "protection-nuisibles.fr")), { rank: null, url: null, aiOverview: { present: false, cited: false } });
  assert.equal(m.readOrganicRank({ status_code: 20000, tasks: [{ status_code: 40501 }] }, "x.fr"), null);
  assert.equal(m.invalidField({ status_code: 20000, tasks: [{ status_code: 40501 }] }), true);
  const ai = m.readAiMode(serp([{ type: "ai_mode", markdown: "…", references: [{ domain: "pagesjaunes.fr" }, { url: "https://www.google.com/maps" }, { domain: "concurrent.fr" }] }]).body, "protection-nuisibles.fr");
  assert.deepEqual(plain(ai), { cited: false, sources: ["pagesjaunes.fr", "concurrent.fr"] });
});

test("keywords: chosen ones first, else main search then non-brand Search Console queries (10 max); input validated", () => {
  const queries = [{ key: "protection nuisibles avis", impressions: 900 }, { key: "deratisation perpignan", impressions: 500 }, { key: "rats", impressions: 400 }, { key: "punaises de lit perpignan", impressions: 10 }];
  assert.deepEqual(plain(m.rankKeywords({ settings: { enabled: true, keywords: [] }, mainKeyword: "lutte anti-nuisibles perpignan", queries, company: "Protection Nuisibles" })), ["lutte anti-nuisibles perpignan", "deratisation perpignan"]);
  assert.deepEqual(plain(m.rankKeywords({ settings: { enabled: true, keywords: ["dératiseur perpignan"] }, mainKeyword: "x y", queries, company: "PN" })), ["dératiseur perpignan"]);
  assert.deepEqual(plain(m.parseKeywordLines("Dératisation Perpignan\n\n dératisation perpignan \nfrelon asiatique")), { ok: true, keywords: ["dératisation perpignan", "frelon asiatique"] });
  assert.equal(m.parseKeywordLines(Array(11).fill("abc").map((x, i) => x + i).join("\n")).ok, false);
  assert.equal(m.parseKeywordLines("ab").ok, false);
});

test("drops: leaving the top 10 or losing 5 places alerts; small moves, new or failed searches do not", () => {
  const rows = [
    { keyword: "a", rank: 12, previous: 8, failed: false }, { keyword: "b", rank: 9, previous: 3, failed: false }, { keyword: "c", rank: 6, previous: 4, failed: false },
    { keyword: "d", rank: null, previous: 17, failed: false }, { keyword: "e", rank: 2, previous: null, failed: false }, { keyword: "f", rank: null, previous: 2, failed: true },
  ];
  assert.deepEqual(plain(m.rankDrops(rows)), [{ keyword: "a", from: 8, to: 12 }, { keyword: "b", from: 3, to: 9 }]);
});

function harness({ settings = [{ client_id: C1, enabled: true, keywords: [] }], snapshots = [] } = {}) {
  const incidents = [], recommendations = [], resolved = [];
  const db = createFakeSupabase({
    client_rank_tracking: settings,
    clients: [
      { id: C1, name: "PN", company_name: "Protection Nuisibles", activity: "Lutte anti-nuisibles", geographic_area: "Perpignan", website: "https://www.protection-nuisibles.fr" },
      { id: C2, name: "CODE-V", company_name: "CODE-V", activity: "Programmation Informatique", geographic_area: "France", website: "https://www.code-v.fr/" },
    ],
    metric_snapshots: [{ client_id: C1, provider: "search-console", metric_key: "performance", fetched_at: "2026-11-30T09:00:00Z", data: { queries: [{ key: "deratisation perpignan", impressions: 500 }] } }, ...snapshots],
    audit_logs: [], incidents: [],
  });
  const svc = loadTs("lib/organic-rank/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => db.client },
    "@/lib/core/audit": { writeAudit: async (_a, entry) => { db.tables.audit_logs.push({ action: entry.action, resource_id: entry.resource_id, metadata: entry.metadata, created_at: new Date().toISOString() }); } },
    "@/lib/agents/outputs": {
      getAgentByType: async () => ({ id: "a1", enabled: true, status: "Actif" }), clientContextDenied: async () => null,
      openIncident: async (_a, input) => { incidents.push(input); return { id: `i${incidents.length}`, created: true }; },
      recordRecommendation: async (_a, input) => { recommendations.push(input); return { id: `r${recommendations.length}`, created: true }; },
      resolveIncident: async (_a, fp) => { resolved.push(fp); return 0; },
    },
    "@/lib/local-competition/model": lc,
    "@/lib/integrations/organic-rank": { organicRankTransport: () => null },
    "./model": m,
  });
  const calls = { organic: [], aiMode: [] };
  const transport = {
    organic: async (search) => { calls.organic.push(search); return serp([{ type: "organic", rank_group: search.keyword.includes("deratisation") ? 3 : 14, domain: "www.protection-nuisibles.fr", url: "https://www.protection-nuisibles.fr/" }]); },
    aiMode: async (keyword) => { calls.aiMode.push(keyword); return serp([{ type: "ai_mode", references: [{ domain: "protection-nuisibles.fr" }] }], 0.004); },
  };
  const reserved = [], recorded = [];
  const meter = { reserve: async (input) => { reserved.push(input); return true; }, record: async (line) => { recorded.push(line); } };
  return { db, svc, calls, transport, meter, reserved, recorded, incidents, recommendations, resolved };
}
const now = new Date("2026-12-01T10:00:00Z");

test("service: enabled client only, positions + AI Mode saved, stop-at-match sent, spend recorded per agent and client", async () => {
  const h = harness();
  const s = await h.svc.runOrganicRankTick(now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(s.checked, 1); assert.equal(s.keywords, 2); assert.equal(s.aiMode, 1);
  assert.deepEqual(plain(h.calls.organic), [{ keyword: "lutte anti-nuisibles perpignan", stopDomain: "protection-nuisibles.fr" }, { keyword: "deratisation perpignan", stopDomain: "protection-nuisibles.fr" }]);
  assert.equal(h.reserved[0].estimateUsd, 0.008);
  const rank = h.db.tables.metric_snapshots.find((r) => r.provider === "organic-rank");
  assert.deepEqual(plain(rank.data.rows.map((r) => [r.keyword, r.rank])), [["lutte anti-nuisibles perpignan", 14], ["deratisation perpignan", 3]]);
  assert.ok(h.db.tables.metric_snapshots.find((r) => r.provider === "ai-mode").data.rows.every((r) => r.cited === true));
  assert.deepEqual(plain(h.recorded.map((r) => [r.endpoint, r.tasks, Math.round(r.costUsd * 1e6) / 1e6, r.clientId])), [["serp/google/organic/live/advanced", 2, 0.004, C1], ["serp/google/ai_mode/live/advanced", 2, 0.008, C1]]);
  const again = await h.svc.runOrganicRankTick(new Date("2026-12-02T10:00:00Z"), { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(again.checked, 0); assert.equal(h.calls.organic.length, 2, "weekly: not due the next day");
});

test("service: a net drop opens an alert with a proposed action; over the cap nothing is called; national client uses its activity", async () => {
  const h = harness({ snapshots: [{ client_id: C1, provider: "organic-rank", metric_key: "weekly", period_end: "2026-11-24", fetched_at: "2026-11-24T10:00:00Z",
    data: { version: 1, checkedAt: "2026-11-24T10:00:00Z", domain: "protection-nuisibles.fr", rows: [{ keyword: "lutte anti-nuisibles perpignan", rank: 6, previous: null, url: null, aiOverview: null, failed: false }] } }] });
  const s = await h.svc.runOrganicRankTick(now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(s.alerts, 1); assert.match(h.incidents[0].title, /6ᵉ → 14ᵉ/); assert.match(h.recommendations[0].reason, /Proposition/);

  const capped = harness();
  capped.meter.reserve = async () => false;
  const c = await capped.svc.runOrganicRankTick(now, { db: capped.db.client, transport: capped.transport, meter: capped.meter });
  assert.equal(c.disabled, "budget"); assert.equal(capped.calls.organic.length, 0);

  const national = harness({ settings: [{ client_id: C2, enabled: true, keywords: [] }] });
  await national.svc.runOrganicRankTick(now, { db: national.db.client, transport: national.transport, meter: national.meter });
  assert.deepEqual(plain(national.calls.organic[0]), { keyword: "programmation informatique", stopDomain: "code-v.fr" });

  const off = harness({ settings: [{ client_id: C1, enabled: false, keywords: [] }] });
  const o = await off.svc.runOrganicRankTick(now, { db: off.db.client, transport: off.transport, meter: off.meter });
  assert.equal(o.checked, 0); assert.equal(off.calls.organic.length, 0);
});

test("service: stop parameter refused (40501) → one full re-read without it", async () => {
  const h = harness();
  let first = true;
  h.transport.organic = async (search) => { h.calls.organic.push(search); if (search.stopDomain && first) { first = false; return { status: 200, body: { status_code: 20000, tasks: [{ status_code: 40501 }] } }; } return serp([{ type: "organic", rank_group: 7, domain: "protection-nuisibles.fr" }]); };
  await h.svc.runOrganicRankTick(now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.deepEqual(plain(h.calls.organic.slice(0, 2)), [{ keyword: "lutte anti-nuisibles perpignan", stopDomain: "protection-nuisibles.fr" }, { keyword: "lutte anti-nuisibles perpignan" }]);
});

test("wiring: transport fixed URLs and stop-at-match shape; migration locked down and seeds the 5 priority clients; tab and step", () => {
  const t = readFileSync("lib/integrations/organic-rank.ts", "utf8");
  assert.match(t, /'https:\/\/api\.dataforseo\.com\/v3\/serp\/google\/organic\/live\/advanced'/);
  assert.match(t, /'https:\/\/api\.dataforseo\.com\/v3\/serp\/google\/ai_mode\/live\/advanced'/);
  assert.match(t, /stop_crawl_on_match:\[\{match_value:stopDomain\.toLowerCase\(\),match_type:'with_subdomains'\}\]/);
  const sql = readFileSync("supabase/migrations/20261231100000_rank_tracking.sql", "utf8");
  assert.match(sql, /revoke all on public\.client_rank_tracking from public, anon, authenticated/);
  assert.match(sql, /'protection nuisibles', 'couverture catalane', 'express nuisibles', 'code-v', 'jrenov'/);
  assert.match(readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8"), /step\("organic_rank", \(\) => runOrganicRankTick\(new Date\(\)\)/);
  assert.match(readFileSync("app/(cockpit)/analytics/page.tsx", "utf8"), /label: "Positions Google"/);
  assert.doesNotMatch(readFileSync("components/analytics/organic-rank.tsx", "utf8"), /#[0-9a-f]{3,6}\b|rgb\(/i, "design tokens only");
});
