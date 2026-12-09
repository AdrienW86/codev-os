// Carte de positions en mode Standard (file d'attente DataForSEO) : un passage envoie les 49 tâches d'une grille,
// un passage suivant assemble la grille quand ses points sont revenus. Les lancements manuels restent en Live.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";
import { createFakeSupabase } from "./helpers/fake-supabase.mjs";

const g = loadTs("lib/local-geogrid/model.ts");
const C1 = "0b6a1f7e-3c55-4d2a-9a51-5e2f6c7d8e90";
const plain = (value) => JSON.parse(JSON.stringify(value));
const taskId = (i) => `11111111-2222-0066-0000-${String(i).padStart(12, "0")}`;

test("tags: client, search, point and batch round-trip; foreign or malformed tags ignored", () => {
  const tag = g.queueTag({ clientId: C1, key: "k:lutte-anti-nuisibles", index: 24, batch: g.queueBatch(new Date("2026-12-01T10:00:00Z")) });
  assert.ok(tag.length < 255);
  assert.deepEqual(plain(g.readQueueTag(tag)), { clientId: C1, key: "k:lutte-anti-nuisibles", index: 24, batch: g.queueBatch(new Date("2026-12-01T10:00:00Z")) });
  for (const bad of ["other|x", `geogrid|${C1}|k:a|1`, `geogrid|nope|k:a|1|abcdef1`, `geogrid|${C1}|k:a|1|abcdef1|extra`, null]) assert.equal(g.readQueueTag(bad), null);
  const ready = g.readReadyTasks({ tasks: [{ result: [{ id: taskId(1), tag }, { id: "bad", tag }, { id: taskId(2), tag: "other" }] }] });
  assert.equal(ready.length, 1); assert.equal(ready[0].tag.index, 24);
  assert.equal(g.acceptedTasks({ status_code: 20000, tasks: [{ status_code: 20100 }, { status_code: 40501 }] }), 1);
  assert.equal(g.acceptedTasks({ status_code: 40200, tasks: [] }), 0);
});

test("decision: assemble when all points are back, or after 3 h with some; abandon after 24 h with none", () => {
  const postedAt = "2026-12-01T10:00:00Z", at = (h) => new Date(Date.parse(postedAt) + h * 3_600_000);
  assert.equal(g.queueDecision({ ready: 49, total: 49, postedAt, now: at(0.1) }), "assemble");
  assert.equal(g.queueDecision({ ready: 40, total: 49, postedAt, now: at(1) }), "wait");
  assert.equal(g.queueDecision({ ready: 40, total: 49, postedAt, now: at(3) }), "assemble");
  assert.equal(g.queueDecision({ ready: 0, total: 49, postedAt, now: at(23) }), "wait");
  assert.equal(g.queueDecision({ ready: 0, total: 49, postedAt, now: at(24) }), "expire");
});

function harness(competition = { client: { lat: 42.78, lng: 2.89 }, competitors: [] }) {
  const db = createFakeSupabase({
    clients: [{ id: C1, name: "PN", company_name: "Protection Nuisibles", activity: "Lutte anti-nuisibles", geographic_area: "Perpignan", website: "https://protection-nuisibles.fr" }],
    metric_snapshots: [{ client_id: C1, provider: "local-competition", metric_key: "dataforseo-maps", period_end: "2026-11-30", fetched_at: "2026-11-30T09:00:00Z", data: competition }],
    audit_logs: [],
  });
  const svc = loadTs("lib/local-geogrid/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => null },
    "@/lib/core/audit": { writeAudit: async (_a, entry) => { db.tables.audit_logs.push({ id: String(db.tables.audit_logs.length), action: entry.action, resource_id: entry.resource_id, metadata: entry.metadata, created_at: clock.now.toISOString() }); } },
    "@/lib/agents/outputs": { getAgentByType: async () => ({ id: "a1", enabled: true, status: "Actif" }) },
    "@/lib/integrations/local-competition": { localCompetitionTransport: () => ({ dataforseo: null }) },
    "@/lib/local-competition/model": loadTs("lib/local-competition/model.ts"),
    "./model": g,
  });
  const clock = { now: new Date("2026-12-01T10:00:00Z") };
  const store = new Map(); const log = { post: 0, ready: 0, get: 0, live: 0, posted: [] };
  const item = (own) => ({ status: 200, body: { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [{ type: "maps_search", rank_group: 1, title: "Autre", domain: "autre.fr" }, ...(own ? [{ type: "maps_search", rank_group: 2, title: "Protection Nuisibles", domain: "protection-nuisibles.fr" }] : [])] }] }] } });
  const transport = {
    dataforseo: async () => { log.live++; return item(true); },
    mapsQueue: {
      post: async (tasks) => { log.post++; log.posted = tasks; tasks.forEach((t, i) => store.set(taskId(i), t.tag)); return { status: 200, body: { status_code: 20000, cost: 0.0588, tasks: tasks.map(() => ({ status_code: 20100 })) } }; },
      ready: async () => { log.ready++; return { status: 200, body: { status_code: 20000, tasks: [{ result: [...store.entries()].slice(0, log.readyLimit ?? 49).map(([id, tag]) => ({ id, tag })) }] } }; },
      get: async (id) => { log.get++; return item(Number(id.slice(-2)) % 2 === 0); },
    },
  };
  const recorded = [];
  const meter = { reserve: async (input) => { log.reserved = input; return true; }, record: async (line) => { recorded.push(line); } };
  return { db, svc, clock, log, store, transport, meter, recorded };
}

test("service: tick 1 posts the grid once (Standard price), tick 2 waits, tick 3 assembles and saves", async () => {
  const h = harness();
  h.log.readyLimit = 0;
  const s1 = await h.svc.runLocalGeogridTick(h.clock.now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(s1.queued, 1); assert.equal(h.log.post, 1); assert.equal(h.log.posted.length, 49); assert.equal(h.log.live, 0);
  assert.equal(h.log.reserved.estimateUsd, 0.0588);
  assert.deepEqual(plain(h.recorded[0]), { agent: "seo", step: "local_geogrid", clientId: C1, endpoint: "serp/google/maps/task_post", mode: "standard", tasks: 49, costUsd: 0.0588, estimated: false });
  assert.equal(h.db.tables.audit_logs.filter((r) => r.action === "local_geogrid.queued").length, 1);

  h.clock.now = new Date("2026-12-01T10:15:00Z");
  const s2 = await h.svc.runLocalGeogridTick(h.clock.now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(s2.waiting, 1); assert.equal(h.log.post, 1, "the open batch is not posted again"); assert.equal(h.log.get, 0);

  h.log.readyLimit = 49; h.clock.now = new Date("2026-12-01T10:30:00Z");
  const s3 = await h.svc.runLocalGeogridTick(h.clock.now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(s3.collected, 1); assert.equal(h.log.get, 49); assert.equal(h.log.post, 1);
  const row = h.db.tables.metric_snapshots.find((r) => r.provider === "local-geogrid");
  assert.equal(row.metric_key, "k:lutte-anti-nuisibles"); assert.equal(row.data.failed.length, 0); assert.equal(row.data.found, 25);

  h.clock.now = new Date("2026-12-01T10:45:00Z");
  const s4 = await h.svc.runLocalGeogridTick(h.clock.now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(h.log.post, 1, "collected search is not due again for a week"); assert.equal(s4.collected, 0);
});

test("service: refused post (no credit) is a failure, nothing recorded, retried after 24 h; manual launch stays Live", async () => {
  const h = harness();
  h.transport.mapsQueue.post = async () => { h.log.post++; return { status: 402, body: { status_code: 40200, tasks: [] } }; };
  const s1 = await h.svc.runLocalGeogridTick(h.clock.now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(s1.failed, 1); assert.equal(h.recorded.length, 0);
  assert.equal(h.db.tables.audit_logs[0].action, "local_geogrid.collect_failed"); assert.equal(h.db.tables.audit_logs[0].metadata.http, 402);
  h.clock.now = new Date("2026-12-01T10:15:00Z");
  await h.svc.runLocalGeogridTick(h.clock.now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(h.log.post, 1, "no new post within 24 h");

  const m = harness();
  const s = await m.svc.runLocalGeogridTick(m.clock.now, { db: m.db.client, transport: m.transport, meter: m.meter }, { clientId: C1 });
  assert.equal(m.log.post, 0); assert.equal(m.log.live, 49); assert.equal(s.collected, 1);
});

test("transport: queue endpoints fixed, task id validated before it reaches the URL", () => {
  const src = readFileSync("lib/integrations/local-competition.ts", "utf8");
  assert.match(src, /'https:\/\/api\.dataforseo\.com\/v3\/serp\/google\/maps\/task_post'/);
  assert.match(src, /'https:\/\/api\.dataforseo\.com\/v3\/serp\/google\/maps\/tasks_ready'/);
  assert.match(src, /get:async\(id\)=>\{if\(!TASK_ID\.test\(id\)\)throw Error\('invalid task id'\)/);
  assert.match(src, /priority:1,tag:task\.tag/);
});

test("transport: one POST for the batch (priority 1, tag), GET for ready list and results", async () => {
  const t = loadTs("lib/integrations/local-competition.ts");
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization }); return { status: 200, text: async () => "{}" }; };
  const q = t.localCompetitionTransport({ dataforseoLogin: "l", dataforseoPassword: "p" }, fetchImpl).mapsQueue;
  await q.post([{ keyword: "couvreur", coordinate: { lat: 42.7, lng: 2.9 }, tag: `geogrid|${C1}|k:couvreur|0|abcdef12` }]);
  await q.ready();
  await q.get(taskId(3));
  await assert.rejects(q.get("../../v3/other"));
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [["POST", "https://api.dataforseo.com/v3/serp/google/maps/task_post"], ["GET", "https://api.dataforseo.com/v3/serp/google/maps/tasks_ready"], ["GET", `https://api.dataforseo.com/v3/serp/google/maps/task_get/advanced/${taskId(3)}`]]);
  assert.deepEqual(plain(calls[0].body), [{ keyword: "couvreur", location_coordinate: "42.700000,2.900000,14z", language_code: "fr", device: "mobile", os: "android", depth: 20, priority: 1, tag: `geogrid|${C1}|k:couvreur|0|abcdef12` }]);
  assert.ok(calls.every((c) => c.auth === `Basic ${Buffer.from("l:p").toString("base64")}`));
  assert.equal(t.localCompetitionTransport({}, fetchImpl).mapsQueue, null);
});

test("service: a grid centred on the customers' zone is posted once, then waits and is assembled (no re-post every tick)", async () => {
  const h = harness({ client: { lat: 42.785, lng: 2.453 }, competitors: [{ lat: 42.70, lng: 2.89 }, { lat: 42.68, lng: 2.92 }] });
  h.log.readyLimit = 0;
  const s1 = await h.svc.runLocalGeogridTick(h.clock.now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(s1.queued, 1);
  const queued = h.db.tables.audit_logs.find((r) => r.action === "local_geogrid.queued");
  assert.equal(queued.metadata.center.origin, "zone"); assert.ok(queued.metadata.center.listingKm > 20);
  h.clock.now = new Date("2026-12-01T10:15:00Z");
  const s2 = await h.svc.runLocalGeogridTick(h.clock.now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(s2.waiting, 1); assert.equal(h.log.post, 1, "the zone batch is recognised as open, not paid again");
  h.log.readyLimit = 49; h.clock.now = new Date("2026-12-01T10:30:00Z");
  const s3 = await h.svc.runLocalGeogridTick(h.clock.now, { db: h.db.client, transport: h.transport, meter: h.meter });
  assert.equal(s3.collected, 1); assert.equal(h.log.post, 1);
  const row = h.db.tables.metric_snapshots.find((r) => r.provider === "local-geogrid");
  assert.equal(row.data.center.origin, "zone"); assert.ok(row.data.center.listingKm > 20);
});
