// Visibilité dans Google AI Mode (Agent SEO) : une fois par mois, 3 recherches du client posées à AI Mode, pour les
// clients dont le suivi est activé ; jamais de citation inventée ; plafond DataForSEO respecté ; dépense journalisée.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";
import { createFakeSupabase } from "./helpers/fake-supabase.mjs";

const lc = loadTs("lib/local-competition/model.ts");
const ranks = loadTs("lib/competitor-ranks/model.ts", { "@/lib/local-competition/model": lc });
const m = loadTs("lib/ai-mode/model.ts", { "@/lib/local-competition/model": lc, "@/lib/competitor-ranks/model": ranks });
const plain = (value) => JSON.parse(JSON.stringify(value));
const C1 = "0b6a1f7e-3c55-4d2a-9a51-5e2f6c7d8e90", C2 = "1b6a1f7e-3c55-4d2a-9a51-5e2f6c7d8e91";
const answer = (references, cost = 0.004) => ({ status: 200, body: { status_code: 20000, cost, tasks: [{ status_code: 20000, result: [{ items: [{ type: "ai_mode", markdown: "…", references }] }] }] } });

test("reading: client's site cited (subdomain ok), other sources kept (Google excluded), failures never become citations", () => {
  assert.deepEqual(plain(m.readAiMode(answer([{ domain: "www.protection-nuisibles.fr" }, { domain: "pagesjaunes.fr" }]).body, "protection-nuisibles.fr")), { cited: true, sources: ["pagesjaunes.fr"] });
  assert.deepEqual(plain(m.readAiMode(answer([{ domain: "pagesjaunes.fr" }, { url: "https://www.google.com/maps" }, { domain: "concurrent.fr" }]).body, "protection-nuisibles.fr")), { cited: false, sources: ["pagesjaunes.fr", "concurrent.fr"] });
  assert.equal(m.readAiMode({ status_code: 20000, tasks: [{ status_code: 40501 }] }, "x.fr"), null);
});

test("keywords: chosen ones first, else the first searches of the weekly ranks reading, else the main search; 3 max; input validated", () => {
  const settings = { enabled: true, keywords: [] };
  assert.deepEqual(plain(m.aiModeKeywords({ settings, tracked: ["Dératisation Perpignan", "deratisation perpignan", "frelon asiatique perpignan", "punaises de lit perpignan"], main: "x y" })), ["dératisation perpignan", "frelon asiatique perpignan", "punaises de lit perpignan"]);
  assert.deepEqual(plain(m.aiModeKeywords({ settings, tracked: [], main: "lutte anti-nuisibles perpignan" })), ["lutte anti-nuisibles perpignan"]);
  assert.deepEqual(plain(m.aiModeKeywords({ settings: { enabled: true, keywords: ["dératiseur perpignan"] }, tracked: ["a b c"], main: "x y" })), ["dératiseur perpignan"]);
  assert.deepEqual(plain(m.parseKeywordLines("Dératisation Perpignan\n\n dératisation perpignan \nfrelon asiatique")), { ok: true, keywords: ["dératisation perpignan", "frelon asiatique"] });
  assert.equal(m.parseKeywordLines("abc\nabd\nabe\nabf").ok, false);
  assert.equal(m.parseKeywordLines("ab").ok, false);
});

function harness({ settings = [{ client_id: C1, enabled: true, keywords: [] }], snapshots = [] } = {}) {
  const db = createFakeSupabase({
    client_ai_mode: settings,
    clients: [
      { id: C1, name: "PN", company_name: "Protection Nuisibles", activity: "Lutte anti-nuisibles", geographic_area: "Perpignan", website: "https://www.protection-nuisibles.fr" },
      { id: C2, name: "CODE-V", company_name: "CODE-V", activity: "Programmation Informatique", geographic_area: "France", website: "https://www.code-v.fr/" },
    ],
    metric_snapshots: snapshots, audit_logs: [],
  });
  const svc = loadTs("lib/ai-mode/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => db.client },
    "@/lib/core/audit": { writeAudit: async (_a, entry) => { db.tables.audit_logs.push({ action: entry.action, resource_id: entry.resource_id, metadata: entry.metadata, created_at: new Date().toISOString() }); } },
    "@/lib/agents/outputs": { getAgentByType: async () => ({ id: "a1", enabled: true, status: "Actif" }) },
    "@/lib/local-competition/model": lc,
    "@/lib/competitor-ranks/model": ranks,
    "@/lib/integrations/ai-mode": { aiModeTransport: () => null },
    "./model": m,
  });
  const asked = [];
  const transport = { ask: async (keyword) => { asked.push(keyword); return answer([{ domain: keyword.includes("deratisation") ? "protection-nuisibles.fr" : "pagesjaunes.fr" }]); } };
  const reserved = [], recorded = [];
  const meter = { reserve: async (input) => { reserved.push(input); return true; }, record: async (line) => { recorded.push(line); } };
  return { db, svc, asked, transport, meter, reserved, recorded };
}
const now = new Date("2026-12-07T10:00:00Z");
const weekly = { client_id: C1, provider: "competitor-ranks", metric_key: "weekly", fetched_at: "2026-12-05T10:00:00Z",
  data: { version: 1, checkedAt: "2026-12-05T10:00:00Z", postedAt: "2026-12-05T09:00:00Z", clientDomain: "protection-nuisibles.fr", competitors: [], keywords: [{ keyword: "lutte anti-nuisibles perpignan", measured: true }, { keyword: "deratisation perpignan", measured: true }], auction: { status: "not_linked" }, gaps: [], searches: 2 } };

test("service: enabled client only, the weekly reading's searches asked, citation saved, spend recorded per agent and client; monthly", async () => {
  const h = harness({ snapshots: [weekly] });
  const s = await h.svc.runAiModeTick(now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(s.checked, 1); assert.equal(s.cited, 1);
  assert.deepEqual(h.asked, ["lutte anti-nuisibles perpignan", "deratisation perpignan"]);
  assert.equal(h.reserved[0].estimateUsd, 0.02); assert.equal(h.reserved[0].step, "ai_mode");
  const snap = h.db.tables.metric_snapshots.find((r) => r.provider === "ai-mode");
  assert.deepEqual(plain(snap.data.rows.map((r) => [r.keyword, r.cited])), [["lutte anti-nuisibles perpignan", false], ["deratisation perpignan", true]]);
  assert.deepEqual(plain(h.recorded.map((r) => [r.endpoint, r.tasks, Math.round(r.costUsd * 1e6) / 1e6, r.clientId])), [["serp/google/ai_mode/live/advanced", 2, 0.008, C1]]);
  const again = await h.svc.runAiModeTick(new Date("2026-12-14T10:00:00Z"), { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(again.checked, 0); assert.equal(h.asked.length, 2, "monthly: not due a week later");
});

test("service: over the cap nothing is asked; national client uses its activity; tracking off = nothing; unreadable answers = audited failure", async () => {
  const capped = harness();
  capped.meter.reserve = async () => false;
  assert.equal((await capped.svc.runAiModeTick(now, { db: capped.db.client, transport: capped.transport, meter: capped.meter })).disabled, "budget");
  assert.equal(capped.asked.length, 0);

  const national = harness({ settings: [{ client_id: C2, enabled: true, keywords: [] }] });
  await national.svc.runAiModeTick(now, { db: national.db.client, transport: national.transport, meter: national.meter });
  assert.deepEqual(national.asked, ["programmation informatique"]);

  const off = harness({ settings: [{ client_id: C1, enabled: false, keywords: [] }] });
  assert.equal((await off.svc.runAiModeTick(now, { db: off.db.client, transport: off.transport, meter: off.meter })).checked, 0);
  assert.equal(off.asked.length, 0);

  const broken = harness();
  broken.transport.ask = async () => ({ status: 200, body: { status_code: 20000, tasks: [{ status_code: 40501 }] } });
  const b = await broken.svc.runAiModeTick(now, { db: broken.db.client, transport: broken.transport, meter: broken.meter });
  assert.equal(b.failed, 1); assert.equal(broken.db.tables.metric_snapshots.length, 0);
  assert.equal(broken.db.tables.audit_logs[0].action, "ai_mode.failed");
});

test("wiring: fixed URL; no weekly organic reading left; migration locked down and seeds the 5 priority clients; tab and step", () => {
  const t = readFileSync("lib/integrations/ai-mode.ts", "utf8");
  assert.match(t, /'https:\/\/api\.dataforseo\.com\/v3\/serp\/google\/ai_mode\/live\/advanced'/);
  assert.doesNotMatch(t, /organic/);
  const sql = readFileSync("supabase/migrations/20261231100000_ai_mode.sql", "utf8");
  assert.match(sql, /revoke all on public\.client_ai_mode from public, anon, authenticated/);
  assert.match(sql, /'protection nuisibles', 'couverture catalane', 'express nuisibles', 'code-v', 'jrenov'/);
  assert.match(readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8"), /step\("ai_mode", \(\) => runAiModeTick\(new Date\(\)\)/);
  assert.match(readFileSync("app/(cockpit)/analytics/page.tsx", "utf8"), /label: "Visibilité IA"/);
  assert.match(readFileSync("lib/competitor-ranks/service.ts", "utf8"), /alerts:alertRankDrops/);
  assert.doesNotMatch(readFileSync("components/analytics/ai-mode.tsx", "utf8"), /#[0-9a-f]{3,6}\b|rgb\(/i, "design tokens only");
});
