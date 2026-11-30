// DataForSEO : suivi des dépenses par client et par agent, plafond mensuel commun appliqué avant chaque lot d'appels.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";
import { createFakeSupabase } from "./helpers/fake-supabase.mjs";

const recurrence = loadTs("lib/scheduler/recurrence.ts");
const b = loadTs("lib/dataforseo/budget.ts", { "@/lib/ai/budget": loadTs("lib/ai/budget.ts", { "@/lib/scheduler/recurrence": recurrence }) });
const now = new Date("2026-12-15T10:00:00.000Z");
const plain = (value) => JSON.parse(JSON.stringify(value));

const ledgerWith = (audits = []) => loadTs("lib/dataforseo/ledger.ts", {
  "@/lib/supabase/server": { getSupabaseServerClient: () => null },
  "@/lib/core/audit": { writeAudit: async (_a, entry) => { audits.push(entry); } },
  "./budget": b,
});

test("prices: public base price per 10 results, depth multiplies, real cost read from the response", () => {
  assert.equal(b.estimateTaskUsd("live", 20), 0.004);
  assert.equal(b.estimateTaskUsd("standard", 10), 0.0006);
  assert.equal(b.estimateTaskUsd("priority", 30), 0.0036);
  assert.equal(b.responseCostUsd({ cost: 0.0042, tasks: [] }), 0.0042);
  assert.equal(b.responseCostUsd({ cost: "1" }), null);
  assert.equal(b.responseCostUsd(null), null);
});

test("budget: spend by agent and client, default cap 20 $, a batch only starts if it fits", () => {
  const budget = b.budgetOf([{ agent: "seo", clientId: "c1", usd: 12, tasks: 3000 }, { agent: "competitor-watch", clientId: "c2", usd: 0.5, tasks: 120 }, { agent: "seo", clientId: null, usd: 7, tasks: 1 }], null);
  assert.deepEqual(plain(budget), { cap: 20, capIsDefault: true, spent: 19.5, remaining: 0.5, byAgent: { seo: 19, "competitor-watch": 0.5 }, byClient: { c1: 12, c2: 0.5, none: 7 }, tasks: 3121 });
  assert.equal(b.canSpend(budget, 0.196), true);
  assert.equal(b.canSpend(budget, 0.6), false);
  assert.equal(b.budgetOf([], 0).cap, 0, "a cap of 0 stops everything");
  assert.equal(b.parseUsdCap("25,5"), 25.5);
  assert.equal(b.parseUsdCap("600"), null);
  assert.equal(b.parseUsdCap("-1"), null);
});

test("meter: refuses over the cap (one audit per month), allows when not installed, refuses when unreadable", async () => {
  const audits = [];
  const { dataForSeoMeter } = ledgerWith(audits);
  const db = createFakeSupabase({
    dataforseo_usage: [{ agent: "seo", client_id: "c1", tasks: 4900, cost_usd: 19.9, created_at: "2026-12-02T08:00:00Z" }, { agent: "seo", client_id: "c1", tasks: 100, cost_usd: 50, created_at: "2026-11-28T08:00:00Z" }],
    dataforseo_settings: [], audit_logs: [],
  });
  const meter = dataForSeoMeter(db.client, () => now);
  assert.equal(await meter.reserve({ agent: "seo", step: "local_geogrid", clientId: "c1", estimateUsd: 0.05 }), true, "last month's spend does not count");
  assert.equal(await meter.reserve({ agent: "seo", step: "local_geogrid", clientId: "c1", estimateUsd: 0.196 }), false);
  db.tables.audit_logs.push({ id: "x", action: "dataforseo.cap_reached", created_at: "2026-12-15T09:00:00Z" });
  assert.equal(await meter.reserve({ agent: "seo", step: "local_geogrid", clientId: "c1", estimateUsd: 0.196 }), false);
  assert.equal(audits.length, 1); assert.equal(audits[0].action, "dataforseo.cap_reached"); assert.equal(audits[0].metadata.cap, 20);
  db.tables.dataforseo_settings.push({ id: true, monthly_cap_usd: "30" });
  assert.equal(await meter.reserve({ agent: "seo", step: "local_geogrid", clientId: "c1", estimateUsd: 0.196 }), true, "raised cap");
  await meter.record({ agent: "seo", step: "local_geogrid", clientId: "not-a-uuid", endpoint: "serp/google/maps/live/advanced", mode: "live", tasks: 49, costUsd: 0.196, estimated: false });
  const row = db.tables.dataforseo_usage.at(-1);
  assert.equal(row.client_id, null); assert.equal(row.tasks, 49); assert.equal(row.cost_usd, 0.196);

  const errorOf = (code) => ({ from: () => { const api = new Proxy({}, { get: (_t, k) => k === "then" ? (r) => r({ data: null, error: { code } }) : () => api }); return api; } });
  assert.equal(await dataForSeoMeter(errorOf("42P01"), () => now).reserve({ agent: "seo", step: "x_y", clientId: null, estimateUsd: 1 }), true, "not installed: unchanged behaviour");
  assert.equal(await dataForSeoMeter(errorOf("XX000"), () => now).reserve({ agent: "seo", step: "x_y", clientId: null, estimateUsd: 1 }), false, "unreadable: nothing is spent");
});

test("geogrid: the whole grid must fit in the budget; spend recorded with the real cost", async () => {
  const g = loadTs("lib/local-geogrid/model.ts");
  const svc = loadTs("lib/local-geogrid/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => null },
    "@/lib/core/audit": { writeAudit: async () => undefined },
    "@/lib/agents/outputs": { getAgentByType: async () => ({ id: "a1", enabled: true, status: "Actif" }) },
    "@/lib/integrations/local-competition": { localCompetitionTransport: () => ({ dataforseo: null }) },
    "@/lib/local-competition/model": loadTs("lib/local-competition/model.ts"),
    "./model": g,
  });
  const seed = () => createFakeSupabase({
    clients: [{ id: "c1", name: "PN", company_name: "Protection Nuisibles", activity: "Lutte anti-nuisibles", geographic_area: "Perpignan", website: "https://protection-nuisibles.fr" }],
    metric_snapshots: [{ client_id: "c1", provider: "local-competition", metric_key: "dataforseo-maps", period_end: "2026-11-18", fetched_at: "2026-11-18T09:00:00Z", data: { client: { lat: 42.78, lng: 2.89 }, competitors: [] } }],
    audit_logs: [],
  });
  let calls = 0;
  const transport = { dataforseo: async () => { calls++; return { status: 200, body: { cost: 0.004, status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [{ type: "maps_search", rank_group: 1, title: "Protection Nuisibles", domain: "protection-nuisibles.fr" }] }] }] } }; } };
  const reserved = [], recorded = [];
  const refuse = { reserve: async (input) => { reserved.push(input); return false; }, record: async (line) => { recorded.push(line); } };
  const s1 = await svc.runLocalGeogridTick(now, { db: seed().client, transport, meter: refuse });
  assert.equal(calls, 0); assert.equal(s1.disabled, "budget");
  assert.equal(reserved[0].estimateUsd, 0.196); assert.equal(reserved[0].step, "local_geogrid");
  const allow = { ...refuse, reserve: async () => true };
  const s2 = await svc.runLocalGeogridTick(now, { db: seed().client, transport, meter: allow });
  assert.equal(calls, 49); assert.equal(s2.collected, 1);
  assert.equal(recorded.length, 1);
  assert.deepEqual(plain({ ...recorded[0], costUsd: Math.round(recorded[0].costUsd * 1e6) / 1e6 }), { agent: "seo", step: "local_geogrid", clientId: "c1", endpoint: "serp/google/maps/live/advanced", mode: "live", tasks: 49, costUsd: 0.196, estimated: false });
});

test("competitor watch: searches skipped over the cap, and the report says why; wiring in production deps", () => {
  assert.match(readFileSync("lib/competitor-watch/model.ts", "utf8"), /else if \(input\.serpCapped\) gaps\.push\(".*plafond mensuel DataForSEO atteint/);
  assert.match(readFileSync("lib/competitor-watch/service.ts", "utf8"), /if\(deps\.serp&&!serpCapped\)for\(const keyword of keywords\)/);
  for (const file of ["lib/local-geogrid/service.ts", "lib/local-competition/service.ts", "lib/competitor-watch/service.ts"]) {
    assert.match(readFileSync(file, "utf8"), /meter:dataForSeoMeter\(db\)/, `${file} metered in production`);
  }
  const migration = readFileSync("supabase/migrations/20261231000000_dataforseo_budget.sql", "utf8");
  assert.match(migration, /revoke all on public\.dataforseo_usage from public, anon, authenticated/);
  assert.match(migration, /revoke all on public\.dataforseo_settings from public, anon, authenticated/);
  assert.doesNotMatch(readFileSync("components/settings/dataforseo-panel.tsx", "utf8"), /#[0-9a-f]{3,6}\b|rgb\(/i, "design tokens only");
});
