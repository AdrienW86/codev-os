import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/load-ts.mjs";
const m = loadTs("lib/agency/service-lines.ts");
const now = new Date("2026-12-03T12:00:00Z");
const hoursAgo = (h) => new Date(now.getTime() - h * 3600000).toISOString();
const base = (over = {}) => ({
  clientId: "c1", website: "https://jrenov.com", subscribed: new Set(["seo", "google-ads", "social", "website", "reporting"]),
  connections: { google_business_profile: "active", "search-console": "configured", vercel: "configured", google_ads: "connected" },
  snapshots: { "search-console": hoursAgo(20), vercel: hoursAgo(20), "local-competition": hoursAgo(72), "google-ads": hoursAgo(10) },
  automations: [{ run_type: "ads.monitor", client_id: "c1", next_run_at: "2026-12-04T06:00:00Z", last_run_at: hoursAgo(6) }, { run_type: "report.generate", client_id: null, next_run_at: "2026-12-05T07:00:00Z", last_run_at: hoursAgo(48) }, { run_type: "seo.analyze", client_id: "other", next_run_at: "2026-12-03T13:00:00Z", last_run_at: null }],
  lastPerformanceAudit: hoursAgo(50), localSeoAt: hoursAgo(30), reviews: { enabled: true, lastSyncAt: null, lastError: "503" }, adsAutopilotMode: "negatives",
  openIncidents: {}, publication: { configured: true, scheduledNext7Days: 5, failedDeliveries: 0, lastPublishedAt: hoursAgo(20) }, prospection: { workspaces: 0, lastMessageAt: null }, ...over,
});
const byId = (lines) => Object.fromEntries(lines.map((l) => [l.id, l]));

test("Service lines: one line per subscribed service with state, last and next analysis, blocker", () => {
  const lines = byId(m.buildServiceLines(base(), now));
  assert.deepEqual(Object.keys(lines).sort(), ["audience", "google-ads", "google-business", "local-services", "positions", "prospection", "reports", "search-console", "site", "social"]);
  assert.equal(lines["google-ads"].state, "autonomous"); assert.match(lines["google-ads"].detail, /negatives/); assert.equal(lines["google-ads"].nextAt, "2026-12-04T06:00:00Z");
  assert.equal(lines["google-business"].state, "blocked"); assert.match(lines["google-business"].blocker, /Google Cloud/);
  assert.equal(lines.audience.state, "watch"); assert.match(lines.audience.detail, /GA4/);
  // L'automatisation d'un autre client n'est jamais attribuée à celui-ci.
  assert.equal(lines["search-console"].nextAt, null);
  assert.equal(lines.reports.nextAt, "2026-12-05T07:00:00Z");
  assert.equal(lines["local-services"].state, "not_tracked");
  assert.equal(lines.prospection.state, "not_tracked");
});

test("Service lines: stale data is never shown as autonomous; missing access blocks; unsubscribed services are hidden", () => {
  const lines = byId(m.buildServiceLines(base({ snapshots: { "google-ads": hoursAgo(24 * 5) }, automations: [], connections: {}, website: null, subscribed: new Set(["google-ads", "website"]) }), now));
  assert.equal(lines["google-ads"].state, "blocked"); assert.match(lines["google-ads"].blocker, /non connecté/);
  assert.equal(lines.site.state, "blocked"); assert.match(lines.site.blocker, /Adresse du site/);
  assert.equal(lines["search-console"], undefined); assert.equal(lines.social, undefined);
  assert.equal(lines.reports.state, "blocked");
  const stale = byId(m.buildServiceLines(base({ snapshots: { "google-ads": hoursAgo(24 * 5) }, automations: [{ run_type: "ads.monitor", client_id: "c1", next_run_at: null, last_run_at: hoursAgo(24 * 5) }] }), now));
  assert.equal(stale["google-ads"].state, "watch"); assert.match(stale["google-ads"].detail, /trop ancien/);
  assert.equal(m.launchHref("c1", "ads-monitor"), "/lancer?client=c1#task-ads-monitor");
});
