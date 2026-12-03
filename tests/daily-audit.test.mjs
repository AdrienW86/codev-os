// Audit du jour (12 h) : une notification par jour, chaque problème avec sa solution en un clic, aucun problème inventé.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/load-ts.mjs";

const audit = loadTs("lib/agency/daily-audit.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const C = "11111111-1111-4111-8111-111111111111";
const line = (id, state, extra = {}) => ({ id, parent: "seo", label: id, state, detail: `${id} ${state}`, lastAt: null, nextAt: null, blocker: state === "blocked" ? "x" : null, href: `/clients/${C}?tab=health`, launchTask: `task-${id}`, ...extra });

test("due from 12:00 Paris (winter and summer), key carries counts and gives the push text", () => {
  assert.equal(audit.dailyAuditDue(new Date("2026-12-03T10:59:00Z")), null);
  assert.equal(audit.dailyAuditDue(new Date("2026-12-03T11:00:00Z")), "2026-12-03");
  assert.equal(audit.dailyAuditDue(new Date("2026-07-03T09:59:00Z")), null);
  assert.equal(audit.dailyAuditDue(new Date("2026-07-03T10:00:00Z")), "2026-07-03");
  const key = audit.dailyAuditKey("2026-12-03", 4, 2);
  assert.equal(key, "daily-audit:2026-12-03:4:2");
  assert.ok(key.startsWith(audit.dailyAuditDayPrefix("2026-12-03")));
  assert.match(audit.dailyAuditText(key), /4 points à traiter chez 2 clients/);
  assert.match(audit.dailyAuditText("daily-audit:2026-12-03:0:0"), /tournent seuls/);
  assert.equal(audit.parseDailyAuditKey("daily-audit:bad"), null);
});

test("each problem gets a fix: blocked → the setting to do, watch → relaunch the agent; manual Google Cloud step has none", () => {
  const lines = [
    line("search-console", "watch"), line("google-ads", "blocked"), line("positions", "autonomous"), line("prospection", "not_tracked"),
    line("google-business", "blocked", { blocker: "Avis Google non relevés : activer les API Google Business Profile dans Google Cloud." }),
    line("site", "blocked"),
  ];
  const result = plain(audit.auditClient({ id: C, name: "Jrenov" }, lines, { pendingImages: 2, pendingRecommendations: 3, pendingActions: 1 }));
  assert.equal(result.running, 1);
  const byId = Object.fromEntries(result.problems.map((p) => [p.id, p]));
  assert.deepEqual(result.problems.slice(0, 3).map((p) => p.severity), ["blocked", "blocked", "blocked"], "blocages d'abord");
  assert.deepEqual(byId["google-ads"].fix, { kind: "link", href: `/clients/${C}?tab=agents`, label: "Connecter" });
  assert.deepEqual(byId.site.fix, { kind: "link", href: `/clients/${C}/edit`, label: "Renseigner le site" });
  assert.equal(byId["google-business"].fix, null);
  assert.deepEqual(byId["search-console"].fix, { kind: "launch", task: "task-search-console", label: "Relancer maintenant" });
  assert.deepEqual(byId.images.fix, { kind: "link", href: "/publications/images", label: "Valider les images" });
  assert.match(byId.decisions.detail, /4 propositions/);
  assert.ok(!byId.positions && !byId.prospection, "ce qui tourne ou n'est pas suivi n'est pas un problème");
  assert.deepEqual(plain(audit.auditTotals([result, { problems: [] }])), { problems: result.problems.length, clients: 1 });
});

test("wiring: one notification per day before the push step, category and /audit link allowed, push text", () => {
  const route = readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8");
  assert.ok(route.indexOf('step("daily_audit"') > 0 && route.indexOf('step("daily_audit"') < route.indexOf('step("push"'));
  const service = readFileSync("lib/agency/daily-audit-service.ts", "utf8");
  assert.match(service, /like\("event_key", `\$\{dailyAuditDayPrefix\(day\)\}%`\)/, "une seule notification par jour, même si les comptes changent");
  assert.match(service, /category: "daily_audit", href: "\/audit"/);
  const schema = loadTs("lib/notifications/schema.ts");
  assert.equal(schema.isNotifiable({ category: "daily_audit", event_key: "daily-audit:2026-12-03:1:1" }), true);
  assert.equal(schema.safeNotificationHref("/audit"), "/audit");
  const migration = readFileSync("supabase/migrations/20261237000000_daily_audit_notification.sql", "utf8");
  assert.match(migration, /'local_rank','daily_audit'\)\);/);
  assert.match(migration, /or href='\/audit'\)/);
  assert.match(readFileSync("lib/notifications/push.ts", "utf8"), /DAILY_AUDIT_PREFIX\)\) return dailyAuditText/);
});
