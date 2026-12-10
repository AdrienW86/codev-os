// Agent Audit application : audit hebdomadaire de CODE-V OS (diagnostic, planificateur, échecs, jobs, incidents,
// décisions), une amélioration proposée par constat, suivi d'une semaine à l'autre, sans IA et sans rien appliquer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/app-audit/model.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));
// Lundi 14 décembre 2026, 8 h à Paris.
const now = new Date("2026-12-14T07:00:00.000Z");
const at = (hoursAgo) => new Date(now.getTime() - hoursAgo * 3_600_000).toISOString();
const days = (n) => at(n * 24);

function input(overrides = {}) {
  return {
    now,
    mechanisms: [
      { id: "scheduler", group: "scheduler", label: "Planificateur (cron)", status: "operational", evidence: "Dernier passage réussi" },
      { id: "connections:meta", group: "connections", label: "Connexions Meta", status: "error", evidence: "1 problème ouvert" },
      { id: "delay:whatsapp", group: "delays", label: "Retard — imports WhatsApp en attente", status: "error", evidence: "3 en attente · le plus ancien depuis 2 j" },
      { id: "agents:cockpit", group: "agents", label: "Agents du cockpit", status: "unknown", evidence: "Lecture impossible" },
      { id: "ai", group: "ai", label: "IA", status: "disabled", evidence: "Variables absentes" },
    ],
    unavailable: [],
    heartbeat: { finishedAt: at(0.2), steps: [
      { name: "automations", status: "ok", ms: 4000 },
      { name: "search_console", status: "failed", ms: 3000 },
      { name: "publication_photo", status: "skipped", ms: 0 },
      { name: "site_health", status: "ok", ms: 140_000 },
    ] },
    expectedSteps: ["automations", "search_console", "publication_photo", "site_health", "app_audit"],
    stepLabels: { search_console: "Synchro Search Console", publication_photo: "Agent Photo", site_health: "Santé technique des sites", app_audit: "Audit hebdomadaire de l’application" },
    stepBudgets: { automations: 0, search_console: 60_000, publication_photo: 130_000, site_health: 110_000, app_audit: 40_000 },
    failures: [
      ...[1, 2, 3, 4, 5].map((d) => ({ action: "publication_image.failed", created_at: days(d) })),
      ...[8, 9].map((d) => ({ action: "publication_image.failed", created_at: days(d) })),
      ...[1, 2].map((d) => ({ action: "blog_agent.failed", created_at: days(d) })),
      { action: "leads.failed", created_at: days(20) },
    ],
    failedJobs: [{ run_type: "report.generate", created_at: days(1) }, { run_type: "report.generate", created_at: days(3) }, { run_type: "news.fetch", created_at: days(2) }],
    automations: [{ run_type: "seo.analyze", status: "error", consecutive_failures: 4 }, { run_type: "news.fetch", status: "active", consecutive_failures: 0 }],
    openIncidents: [{ source: "monitoring", severity: "high", detected_at: days(12) }, { source: "monitoring", severity: "high", detected_at: days(2) }],
    pendingDecisions: [1, 2, 3, 4, 5, 6].map((i) => ({ kind: i % 2 ? "recommendation" : "action", created_at: days(20 + i) })),
    previous: null,
    ...overrides,
  };
}

test("cadence : lundi dès 7 h (Paris), rattrapage après 8 jours, 6 h d'attente après un échec", () => {
  assert.equal(m.appAuditDue({ lastAt: null, lastFailureAt: null }, now), true);
  assert.equal(m.appAuditDue({ lastAt: null, lastFailureAt: null }, new Date("2026-12-14T05:00:00.000Z")), false, "lundi 6 h à Paris");
  assert.equal(m.appAuditDue({ lastAt: days(1), lastFailureAt: null }, now), false, "déjà fait cette semaine");
  assert.equal(m.appAuditDue({ lastAt: days(7), lastFailureAt: null }, now), true);
  assert.equal(m.appAuditDue({ lastAt: null, lastFailureAt: at(2) }, now), false, "échec récent");
  const wednesday = new Date("2026-12-16T10:00:00.000Z");
  assert.equal(m.appAuditDue({ lastAt: "2026-12-09T07:00:00.000Z", lastFailureAt: null }, wednesday), false);
  assert.equal(m.appAuditDue({ lastAt: "2026-12-07T07:00:00.000Z", lastFailureAt: null }, wednesday), true, "lundi manqué rattrapé");
});

test("constats : chaque problème réel nommé avec une amélioration proposée, aucun pour ce qui tourne", () => {
  const report = plain(m.buildAppAuditReport(input()));
  const ids = report.findings.map((f) => f.id);
  for (const id of ["mechanism-error:connections:meta", "mechanism-error:delay:whatsapp", "mechanism-unknown:agents:cockpit", "step-failed:search_console", "step-skipped:publication_photo", "step-slow:site_health", "step-missing", "repeated-failure:publication_image.failed", "job-failures:report.generate", "automation-error:seo.analyze", "old-incidents:monitoring", "stale-decisions"]) assert.ok(ids.includes(id), id);
  // Rien d'inventé : moins de 3 échecs, un seul job, un incident récent, un mécanisme désactivé ne sont pas des constats.
  for (const id of ["repeated-failure:blog_agent.failed", "repeated-failure:leads.failed", "job-failures:news.fetch", "automation-error:news.fetch", "mechanism-error:ai"]) assert.ok(!ids.includes(id), id);
  for (const f of report.findings) {
    assert.ok(f.proposal.change.length > 20, f.id);
    assert.ok(Object.keys(m.auditProposalLabels).includes(f.proposal.kind), f.id);
    assert.match(f.href, /^\//, f.id);
    assert.equal(f.weeks, 1);
  }
  const failure = report.findings.find((f) => f.id === "repeated-failure:publication_image.failed");
  assert.match(failure.title, /5 fois en 7 jours/);
  assert.match(failure.detail, /en hausse \(2 la semaine précédente\)/);
  assert.match(report.findings.find((f) => f.id === "step-missing").detail, /Audit hebdomadaire de l’application/);
  assert.match(report.findings.find((f) => f.id === "step-slow:site_health").detail, /140 s .* réserve de 110 s/);
  assert.match(report.findings.find((f) => f.id === "old-incidents:monitoring").title, /^1 incident/);
  // Liens vers des écrans existants (Réglages → Automatisations est un onglet).
  assert.equal(report.findings.find((f) => f.id === "automation-error:seo.analyze").href, "/settings?tab=automations");
  // Les bloquants d'abord.
  const order = { high: 0, medium: 1, low: 2 };
  for (let i = 1; i < report.findings.length; i++) assert.ok(order[report.findings[i - 1].severity] <= order[report.findings[i].severity]);
  assert.deepEqual(report.health, { operational: 1, configured: 0, disabled: 1, error: 2, unknown: 1 });
  assert.equal(report.checked.failures, 7);
  assert.equal(report.periodEnd, "2026-12-14");
  assert.equal(report.periodStart, "2026-12-08");
});

test("tout tourne : aucun constat, synthèse explicite", () => {
  const report = m.buildAppAuditReport(input({
    mechanisms: [{ id: "scheduler", group: "scheduler", label: "Planificateur", status: "operational", evidence: "ok" }],
    heartbeat: { finishedAt: at(0.2), steps: [{ name: "automations", status: "ok", ms: 1000 }] }, expectedSteps: ["automations"],
    failures: [], failedJobs: [], automations: [], openIncidents: [], pendingDecisions: [],
  }));
  assert.equal(report.findings.length, 0);
  assert.match(m.appAuditSummary(report), /tout fonctionne/);
});

test("suivi d'une semaine à l'autre : constat qui dure relevé d'un cran à 3 semaines, constat disparu listé comme résolu", () => {
  const previous = { findings: [{ id: "old-incidents:monitoring", weeks: 2, title: "1 incident « monitoring »" }, { id: "step-failed:lighthouse", weeks: 1, title: "Étape « Lighthouse » en échec" }] };
  const report = plain(m.buildAppAuditReport(input({ previous })));
  const lasting = report.findings.find((f) => f.id === "old-incidents:monitoring");
  assert.equal(lasting.weeks, 3);
  assert.equal(lasting.severity, "medium");
  assert.match(lasting.detail, /Constaté depuis 3 semaines/);
  assert.deepEqual(report.resolved, ["Étape « Lighthouse » en échec"]);
});

test("lecture défensive du rapport archivé et point de situation", () => {
  assert.equal(m.readAppAuditReport(null), null);
  assert.equal(m.readAppAuditReport({ version: 2 }), null);
  const report = m.buildAppAuditReport(input());
  const read = m.readAppAuditReport(plain(report));
  assert.equal(read.findings.length, report.findings.length);
  const signals = m.appAuditSignals([{ fetched_at: now.toISOString(), data: plain(report) }]);
  assert.equal(signals.facts.length, 1);
  assert.equal(signals.facts[0].href, "/audit#application");
  assert.deepEqual(plain(m.appAuditSignals([]).gaps), ["Aucun audit hebdomadaire de l’application enregistré."]);
  assert.equal(m.appAuditFresh(days(3), now), true);
  assert.equal(m.appAuditFresh(days(9), now), false);
});

test("câblage : étape du planificateur, charte, lancement manuel, page Audit du jour, « À valider », aucun appel IA ni écriture externe", () => {
  const heartbeat = readFileSync("lib/scheduler/heartbeat.ts", "utf8");
  assert.match(heartbeat, /"ai_architect", "app_audit", "lighthouse"/);
  const route = readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8");
  assert.match(route, /step\("app_audit", \(\) => runAppAuditTick\(new Date\(\)\)/);
  assert.match(readFileSync("lib/scheduler/step-budgets.ts", "utf8"), /app_audit: 40_000/);
  const charter = loadTs("lib/harness/charter.ts");
  const agent = charter.harnessCharters.find((c) => c.id === "app-audit");
  assert.equal(agent.team, "pilotage");
  assert.ok(agent.triggers.some((t) => t.kind === "step" && t.step === "app_audit"));
  assert.equal(loadTs("lib/launch/catalog.ts").launchTask("app-audit").scope, "global");
  const service = readFileSync("lib/app-audit/service.ts", "utf8");
  assert.doesNotMatch(service, /structuredResponse|withAiScope|providers\.complete|\.insert\(|\.update\(|\.delete\(|notify/);
  assert.match(service, /collectDiagnostic/);
  assert.match(readFileSync("app/(cockpit)/audit/page.tsx", "utf8"), /id="application"/);
  assert.match(readFileSync("lib/review/inbox-service.ts", "utf8"), /loadLatestAppAudit/);
  // Le diagnostic lit toutes les étapes du battement (36 aujourd'hui), pas seulement les 30 premières.
  assert.doesNotMatch(readFileSync("lib/system/diagnostic.ts", "utf8"), /slice\(0, 30\)/);
  const diag = readFileSync("lib/system/diagnostic.ts", "utf8");
  assert.match(diag, /export async function getDiagnostic[\s\S]*await requireAdmin\(\);\s*return collectDiagnostic\(options\);/);
});
