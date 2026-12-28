// Protection des passages du planificateur (déclenchement manuel existant) : authentification CRON_SECRET, verrou d'un seul passage
// à la fois porté par la ligne de battement, reprise après interruption, battement à chaque passage, étapes désactivées
// identifiées, aucun contournement de l'arrêt d'urgence ni de la validation humaine. Mocks uniquement, aucun réseau.
import test from "node:test";
import assert from "node:assert/strict";
import { load, src, json } from "./helpers/ts-load.mjs";
import { createFakeSupabase } from "./helpers/fake-supabase.mjs";

const SECRET = "cron-secret-0123456789abcdef-XYZ";
const STEPS = ["whatsapp_exports", "automations", "publication_auto_approval", "publication_delivery_prepare", "publication_delivery_send", "qonto_payments", "billing_followup", "daily_audit", "push", "harness_control", "auto_decisions", "monthly_client_reports", "leads", "acquisition_send", "acquisition_writer", "search_console", "google_analytics", "local_seo", "local_competition", "local_geogrid", "competitor_strategy", "ai_mode", "google_reviews", "competitor_watch", "ai_architect", "app_audit", "lighthouse", "whatsapp", "visual_agent", "media_intelligence", "publication_preparation", "publication_photo", "publication_stats", "blog_agent", "acquisition_discovery", "video_agent", "site_health", "conversion_tracking", "gbp_profile", "social_comments", "social_replies", "local_citations", "signatures", "page_optimization", "client_onboarding"];
const minutesAgo = m => new Date(Date.now() - m * 60_000).toISOString();

function routeWith(fake, { env = { CRON_SECRET: SECRET }, slow } = {}) {
  const ran = [], logs = [];
  const mark = (name, value) => async (...args) => { ran.push(name); if (slow) await slow(name); return typeof value === "function" ? value(...args) : value; };
  const capture = { error: (...a) => logs.push(a.join(" ")), warn: (...a) => logs.push(a.join(" ")), log: (...a) => logs.push(a.join(" ")), info: (...a) => logs.push(a.join(" ")) };
  const route = load("app/api/internal/scheduler/tick/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => ({ body, init }) } },
    "@/lib/supabase/server": { getSupabaseServerClient: () => fake.client },
    "@/lib/scheduler/engine": { runTick: mark("automations", { enqueued: 0, processed: 0 }) },
    "@/lib/services/domain": { ensureGlobalAgents: async () => {} },
    "@/lib/notifications/push": { flushPushNotifications: mark("push", { accepted: 0, failed: 0, disabled: true }) },
    "@/lib/agency/daily-audit-service": { runDailyAuditNotice: mark("daily_audit", "not_due") },
    "@/lib/finance/qonto-billing": { runQontoTick: mark("qonto_payments", { disabled: true }) },
    "@/lib/reports/monthly-send": { runMonthlyClientReports: mark("monthly_client_reports", { due: false, sent: 0, failed: 0, noEmail: 0 }) },
    "@/lib/integrations/search-console/sync": { syncDueSearchConsole: mark("search_console", { synced: 0, failed: 0, pending: 0, disabled: true }) },
    "@/lib/integrations/google-analytics/sync": { syncDueGoogleAnalytics: mark("google_analytics", { synced: 0, failed: 0, pending: 0, disabled: true }) },
    "@/lib/performance/weekly": { runLighthouseTick: mark("lighthouse", { audited: 0, failed: 0, pending: 0, alerts: 0, resolved: 0, disabled: true }) },
    "@/lib/whatsapp/service": { ingestionEnabled: () => false, processMediaBatch: mark("whatsapp", {}), purgeExpiredPersonalData: async () => ({}) },
    "@/lib/visual-agent/service": { runVisualAgentTick: mark("visual_agent", { clients: 0, generated: 0, failed: 0 }) },
    "@/lib/video-agent/service": { runVideoAgentTick: mark("video_agent", { clients: 0, generated: 0, failed: 0 }) },
    "@/lib/blog-agent/service": { runBlogAgentTick: mark("blog_agent", { published: 0, generated: 0, failed: 0 }) },
    "@/lib/acquisition/background": { runAcquisitionDiscoveryTick: mark("acquisition_discovery", { runs: 0 }) },
    "@/lib/acquisition/writer-service": { runProspectingWriterTick: mark("acquisition_writer", { written: 0, template: 0 }) },
    "@/lib/leads/service": { runLeadsTick: mark("leads", { disabled: "migration", processed: 0, failed: 0, followups: 0, auto_sent: 0, closed: 0, purged: 0 }) },
    "@/lib/ads/offline-conversions-service": { runOfflineConversionsTick: async () => ({ disabled: "server", queued: 0, uploaded: 0, skipped: 0, failed: 0, waiting: 0 }) },
    "@/lib/acquisition/send-service": { runProspectingSendTick: mark("acquisition_send", { workspaces: 0, sent: 0, failed: 0, skipped: 0, stopped: 0 }) },
    "@/lib/harness/control-service": { runHarnessControl: mark("harness_control", { due: 0 }) },
    "@/lib/review/auto-decisions": { runAutoDecisions: mark("auto_decisions", { approved: 0, archived: 0, failed: 0 }) },
    "@/lib/media-intelligence/service": { runMediaIntelligenceTick: mark("media_intelligence", { clients: 0 }) },
    // Comportement réel en production : arrêt d'urgence actif et drapeau absent → étapes « disabled ».
    "@/lib/publications/automation/scheduled": {
      prepareApprovedDeliveries: mark("publication_delivery_prepare", e => ({ disabled: e.PUBLICATIONS_SCHEDULED_DELIVERY === "enabled" ? "global" : "flag", prepared: 0 })),
      runScheduledPreparation: mark("publication_preparation", { disabled: "global", clients: 0 }) },
    "@/lib/publications/automation/auto-approval": { runAutoApproval: mark("publication_auto_approval", { disabled: "global", approved: 0, blocked: 0, noActor: 0 }) },
    "@/lib/publications/automation/monthly-batch": { runMonthlyBatch: async () => ({ notice: "not_due", images: { approved: 0, failed: 0, noActor: 0 } }) },
    "@/lib/publications/delivery/registry": { processScheduledDuePublications: mark("publication_delivery_send", { disabled: true }) },
    "@/lib/whatsapp/export-import": { purgeExportImports: mark("whatsapp_exports", { purged: 0, failed: 0, orphans: 0 }) },
    "@/lib/local-seo/service": { runLocalSeoTick: mark("local_seo", { disabled: "migration", collected: 0, failed: 0, pending: 0, alerts: 0, resolved: 0 }) },
    "@/lib/local-competition/service": { runLocalCompetitionTick: mark("local_competition", { disabled: "provider", sources: 0, collected: 0, failed: 0, pending: 0, alerts: 0, resolved: 0, purged: 0 }) },
    "@/lib/local-geogrid/service": { runLocalGeogridTick: mark("local_geogrid", { disabled: "provider", collected: 0, failed: 0, pending: 0, points: 0 }) },
    "@/lib/competitor-strategy/service": { runCompetitorStrategyTick: mark("competitor_strategy", { planned: 0, failed: 0, lookups: 0 }) },
    "@/lib/ai-mode/service": { runAiModeTick: mark("ai_mode", { disabled: "provider", checked: 0 }) },
    "@/lib/reviews/service": { runGoogleReviewsTick: mark("google_reviews", { disabled: "migration", synced: 0 }) },
    "@/lib/competitor-watch/service": { runCompetitorWatchTick: mark("competitor_watch", { disabled: "agent", reports: 0, failed: 0, pending: 0, recommendations: 0, anonymized: 0, ai: 0 }) },
    "@/lib/architect/service": { runArchitectTick: mark("ai_architect", { disabled: "agent", reports: 0, findings: 0, recommendations: 0, ai: 0, failed: 0, pending: 0 }) },
    "@/lib/app-audit/service": { runAppAuditTick: mark("app_audit", { reports: 1, findings: 0, high: 0, failed: 0 }) },
    "@/lib/site-health/service": { runSiteHealthTick: mark("site_health", { disabled: "migration", checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0 }) },
    "@/lib/conversion-tracking/service": { runConversionTrackingTick: mark("conversion_tracking", { checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0 }) },
    "@/lib/billing-followup/service": { runBillingFollowupTick: mark("billing_followup", { clients: 0, alerts: 0, resolved: 0 }) },
    "@/lib/social-comments/service": { runSocialCommentsTick: mark("social_comments", { checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0 }) },
    "@/lib/social-replies/service": { runSocialRepliesTick: mark("social_replies", { disabled: "migration", synced: 0 }) },
    "@/lib/signatures/service": { runSignaturesTick: mark("signatures", { reminded: 0, expired: 0, failed: 0 }) },
    "@/lib/page-optimizer/service": { runPageOptimizerTick: mark("page_optimization", { checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0, proposals: 0 }) },
    "@/lib/client-onboarding/service": { runClientOnboardingTick: mark("client_onboarding", { checked: 0, complete: 0, alerts: 0, resolved: 0 }) },
    "@/lib/local-citations/service": { runLocalCitationsTick: mark("local_citations", { checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0 }) },
    "@/lib/gbp-profile/service": { runGbpProfileTick: mark("gbp_profile", { checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0 }) },
    "@/lib/publications/stats/service": { collectPublicationStats: mark("publication_stats", { disabled: "migration", due: 0, ok: 0, unsupported: 0, failed: 0 }) },
    "@/lib/publications/photo-agent/service": { runPhotoAgentTick: mark("publication_photo", { disabled: "migration", candidates: 0, generated: 0, skipped: 0, failed: 0, budget: 0 }) },
  }, { process: { env }, console: capture });
  return { route, ran, logs };
}
const request = auth => ({ headers: { get: name => (name.toLowerCase() === "authorization" ? auth : null) } });
const heartbeat = fake => fake.tables.scheduler_heartbeats.find(r => r.name === "scheduler_tick");

test("cron-auth: Bearer CRON_SECRET only, constant-time; absent or short secret = 503, wrong or missing header = 401", () => {
  const { checkCronAuthorization: check } = load("lib/scheduler/cron-auth.ts");
  assert.deepEqual(json(check(`Bearer ${SECRET}`, SECRET)), { ok: true });
  assert.deepEqual(json(check(`Bearer ${SECRET}`, undefined)), { ok: false, status: 503 });
  assert.deepEqual(json(check(`Bearer ${SECRET}`, "")), { ok: false, status: 503 });
  assert.deepEqual(json(check("Bearer short", "short")), { ok: false, status: 503 }, "a secret under 16 characters never authorizes");
  for (const header of [null, "", SECRET, `bearer ${SECRET}`, `Basic ${SECRET}`, `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(1)}`, "Bearer "])
    assert.deepEqual(json(check(header, SECRET)), { ok: false, status: 401 }, String(header));
  assert.match(src("lib/scheduler/cron-auth.ts"), /timingSafeEqual/);
});

test("tick: valid trigger runs every step once and writes a finished heartbeat; disabled steps are identified", async () => {
  const fake = createFakeSupabase({ scheduler_heartbeats: [] });
  const { route, ran, logs } = routeWith(fake);
  const res = await route.GET(request(`Bearer ${SECRET}`));
  assert.equal(res.init.status, 200); assert.equal(res.init.headers["Cache-Control"], "no-store");
  assert.deepEqual(ran, STEPS.filter(s => s !== "whatsapp"), "whatsapp ingestion off: its work never starts");
  const row = heartbeat(fake);
  assert.ok(row.finished_at); assert.equal(row.ok, true); assert.equal(row.last_success_at, row.finished_at);
  assert.deepEqual(json(Object.fromEntries(Object.entries(row.steps).map(([k, v]) => [k, v.status]))), {
    whatsapp_exports: "ok", automations: "ok", publication_auto_approval: "disabled", publication_delivery_prepare: "disabled", publication_delivery_send: "disabled", qonto_payments: "disabled", billing_followup: "ok", daily_audit: "ok", push: "disabled",
    harness_control: "ok", auto_decisions: "ok", monthly_client_reports: "ok", leads: "disabled", acquisition_send: "ok", acquisition_writer: "ok", search_console: "disabled", google_analytics: "disabled", local_seo: "disabled", local_competition: "disabled", local_geogrid: "disabled", competitor_strategy: "ok", ai_mode: "disabled", google_reviews: "disabled", competitor_watch: "disabled", ai_architect: "disabled", app_audit: "ok", lighthouse: "disabled", whatsapp: "disabled", visual_agent: "ok", media_intelligence: "ok", publication_preparation: "disabled", publication_photo: "disabled", publication_stats: "disabled", blog_agent: "ok", acquisition_discovery: "ok", video_agent: "ok", site_health: "disabled", conversion_tracking: "ok", gbp_profile: "ok", social_comments: "ok", social_replies: "disabled", local_citations: "ok", signatures: "ok", page_optimization: "ok", client_onboarding: "ok" });
  assert.doesNotMatch(JSON.stringify([res, fake.tables, logs]), new RegExp(SECRET), "the secret never appears in the response, the heartbeat or the logs");
  // Le passage suivant (une minute plus tard) reprend la ligne terminée.
  const again = await route.GET(request(`Bearer ${SECRET}`));
  assert.equal(again.init.status, 200); assert.equal(ran.filter(s => s === "automations").length, 2);
  assert.equal(fake.tables.scheduler_heartbeats.length, 1, "one row per name");
});

test("tick: absent CRON_SECRET → 503, wrong or missing secret → 401; nothing runs and nothing is written", async () => {
  for (const [env, auth, status, error] of [[{}, `Bearer ${SECRET}`, 503, "scheduler_not_configured"], [{ CRON_SECRET: SECRET }, "Bearer wrong-secret-wrong-secret", 401, "unauthorized"], [{ CRON_SECRET: SECRET }, null, 401, "unauthorized"]]) {
    const fake = createFakeSupabase({ scheduler_heartbeats: [] });
    const { route, ran, logs } = routeWith(fake, { env });
    const res = await route.POST(request(auth));
    assert.equal(res.init.status, status); assert.deepEqual(json(res.body), { error });
    assert.deepEqual(ran, []); assert.equal(fake.calls.length, 0, "no database access before authentication");
    assert.doesNotMatch(JSON.stringify([res, logs]), new RegExp(SECRET));
  }
});

test("tick: overlapping triggers (cron every minute, duplicate delivery) → exactly one pass runs, the other is skipped untouched", async () => {
  const fake = createFakeSupabase({ scheduler_heartbeats: [] });
  let release; const gate = new Promise(r => { release = r; });
  const { route, ran } = routeWith(fake, { slow: async name => { if (name === "whatsapp_exports") await gate; } });
  const first = route.GET(request(`Bearer ${SECRET}`));
  await new Promise(r => setTimeout(r, 20));
  const running = { ...heartbeat(fake) };
  assert.equal(running.finished_at, null, "heartbeat shows a pass in progress");
  const [second, third] = await Promise.all([route.GET(request(`Bearer ${SECRET}`)), route.POST(request(`Bearer ${SECRET}`))]);
  for (const res of [second, third]) { assert.equal(res.init.status, 200); assert.deepEqual(json(res.body), { ok: true, skipped: "running" }); }
  assert.deepEqual(json(heartbeat(fake)), json(running), "a skipped pass writes nothing");
  release(); const done = await first;
  assert.equal(done.init.status, 200);
  assert.equal(ran.filter(s => s === "automations").length, 1, "the engine ran once");
  assert.ok(heartbeat(fake).finished_at);
});

test("tick: simultaneous first-ever triggers race on the insert; only one wins", async () => {
  const fake = createFakeSupabase({ scheduler_heartbeats: [] });
  const { route, ran } = routeWith(fake);
  const results = await Promise.all([1, 2, 3].map(() => route.GET(request(`Bearer ${SECRET}`))));
  assert.equal(results.filter(r => r.body.skipped === "running").length, 2);
  assert.equal(ran.filter(s => s === "automations").length, 1);
});

test("tick: recovery after interruption — a pass started beyond its lease and never finished is taken over; the late one cannot overwrite", async () => {
  const stalled = { name: "scheduler_tick", started_at: minutesAgo(6), finished_at: null, ok: true, steps: {}, last_success_at: minutesAgo(7), last_failure_at: null };
  const fake = createFakeSupabase({ scheduler_heartbeats: [stalled] });
  const { route, ran, logs } = routeWith(fake);
  const res = await route.GET(request(`Bearer ${SECRET}`));
  assert.equal(res.init.status, 200); assert.ok(ran.includes("automations"), "resumed");
  assert.ok(logs.some(l => /interrompu : reprise/.test(l)));
  const row = heartbeat(fake);
  assert.ok(row.finished_at); assert.notEqual(row.started_at, stalled.started_at);
  // Le passage interrompu se réveille et tente d'écrire sa fin : refusé (fencing par started_at).
  const hb = load("lib/scheduler/heartbeat.ts", { "@/lib/supabase/server": { getSupabaseServerClient: () => fake.client } }, { console: { error: () => {} } });
  const before = json(row);
  assert.equal(await hb.finishSchedulerRun({ startedAt: new Date(stalled.started_at), finishedAt: new Date(), steps: { automations: { status: "failed", ms: 1 } } }), false);
  assert.deepEqual(json(heartbeat(fake)), before);
  // Un passage commencé il y a moins que le bail (5 min 30 s) n'est jamais repris.
  const young = createFakeSupabase({ scheduler_heartbeats: [{ ...stalled, started_at: minutesAgo(5) }] });
  const r2 = routeWith(young);
  assert.equal((await r2.route.GET(request(`Bearer ${SECRET}`))).body.skipped, "running"); assert.deepEqual(r2.ran, []);
  assert.equal(hb.SCHEDULER_LEASE_MS, 330_000);
});

test("tick: heartbeat store unreadable → 503; only the 24 h export purge runs, never an unlocked pass", async () => {
  const fake = createFakeSupabase({ scheduler_heartbeats: [] }, { failOn: table => table === "scheduler_heartbeats" });
  const { route, ran } = routeWith(fake);
  const res = await route.GET(request(`Bearer ${SECRET}`));
  assert.equal(res.init.status, 503); assert.deepEqual(json(res.body), { ok: false, error: "scheduler_lock_unavailable" }); assert.deepEqual(ran, ["whatsapp_exports"]);
});

test("tick never bypasses the emergency stop or human approval: only the gated entry points, with the real environment", () => {
  const route = src("app/api/internal/scheduler/tick/route.ts");
  assert.match(route, /prepareApprovedDeliveries\(process\.env\)/);
  assert.match(route, /processScheduledDuePublications\(process\.env, undefined, \{ deadline \}\)/);
  assert.match(route, /runScheduledPreparation\(new Date\(\), undefined, \{ deadline \}\)/);
  assert.doesNotMatch(route, /emergency_stop|publishing_enabled|PUBLICATIONS_SCHEDULED_DELIVERY\s*=|approve|processDuePublications\b|publication_review|runOnePublicationJob/);
  // Les garde-fous eux-mêmes (vérifiés à chaque appel) restent dans les modules appelés.
  assert.match(src("lib/publications/automation/scheduled.ts"), /s\.emergency_stop!==false\|\|s\.automation_enabled!==true\|\|s\.generation_enabled!==true/);
  assert.match(src("lib/publications/automation/scheduled.ts"), /s\.emergency_stop!==false\|\|s\.publishing_enabled!==true/);
  assert.match(src("lib/publications/delivery/registry.ts"), /if\(!scheduledDeliveryEnabled\(env\)\)return \{disabled:true\}/);
});

