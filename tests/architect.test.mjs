// Agent Architecte IA : revue hebdomadaire de l'équipe d'agents d'un client (coûts, boucles, échecs, doublons),
// propositions chiffrées sans invention, déposées « À valider », jamais appliquées.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const grounded = loadTs("lib/ai/grounded.ts");
const m = loadTs("lib/architect/model.ts", { "@/lib/ai/grounded": grounded });
const plain = (value) => JSON.parse(JSON.stringify(value));
// Lundi 7 décembre 2026, 9 h à Paris.
const now = new Date("2026-12-07T08:00:00.000Z");
const at = (hoursAgo) => new Date(now.getTime() - hoursAgo * 3_600_000).toISOString();
const names = { "publication-photo": "Agent Photo", "publication-check": "Agent Contrôle et diffusion", blog: "Agent Blog", "competitor-watch": "Agent Veille concurrence", "fact-check": "Agent Vérification des faits" };

function input(overrides = {}) {
  const usage = [];
  // Agent Photo en boucle : 8 appels par heure pendant 5 heures, 0,05 € chacun.
  for (let h = 1; h <= 5; h++) for (let i = 0; i < 8; i++) usage.push({ agent: "publication-photo", input_tokens: 900, output_tokens: 400, estimated_cost_eur: 0.05, model: "claude-opus-5-5", created_at: at(h * 10 + i * 0.05) });
  // Contrôle : 3 réponses coupées à 8000 jetons.
  for (let i = 0; i < 3; i++) usage.push({ agent: "publication-check", input_tokens: 3000, output_tokens: 8000, estimated_cost_eur: 0.2, model: "claude-opus-5-5", created_at: at(30 + i * 20) });
  usage.push({ agent: "blog", input_tokens: 5000, output_tokens: 2000, estimated_cost_eur: 0.1, model: "claude-opus-5-5", created_at: at(200) }); // hors fenêtre de 7 jours
  return {
    clientId: "c1", now, names, usage,
    runs: [{ status: "completed", estimated_cost_eur: 0.1, started_at: at(5) }],
    failures: [
      ...[1, 2, 3, 4].map((h) => ({ action: "publication_image.failed", resource_id: "c1", metadata: {}, created_at: at(h) })),
      { action: "publication_image.failed", resource_id: "c2", metadata: {}, created_at: at(1) },
      { action: "competitor_watch.failed", resource_id: "c1", metadata: {}, created_at: at(2) },
    ],
    pending: [
      { title: "Veille concurrence : Toiture Pro passe devant sur Google Maps", created_at: at(10), payload: { agent: "competitor-watch" } },
      { title: "SEO : Toiture Pro passe devant sur Google Maps", created_at: at(20), payload: { agent: "seo" } },
    ],
    budget: { spent: 12, cap: 15 },
    agents: [{ agent: "blog", name: "Agent Blog", state: "ok", stale: true }, { agent: "video", name: "Agent Vidéo", state: "off", stale: true }, { agent: "architect", name: "Architecte IA", state: "attention", stale: true }],
    ...overrides,
  };
}

test("cadence: Monday from 6 h Paris, weekly; missed week caught up; 6 h pause after a failure", () => {
  assert.equal(m.architectDue({ lastAt: null, lastFailureAt: null }, now), true);
  assert.equal(m.architectDue({ lastAt: null, lastFailureAt: null }, new Date("2026-12-07T04:00:00Z")), false, "5 h Paris: too early");
  assert.equal(m.architectDue({ lastAt: null, lastFailureAt: null }, new Date("2026-12-08T08:00:00Z")), false, "first run waits for Monday");
  assert.equal(m.architectDue({ lastAt: "2026-12-07T05:10:00Z", lastFailureAt: null }, now), false, "already done this Monday");
  assert.equal(m.architectDue({ lastAt: "2026-11-30T05:10:00Z", lastFailureAt: null }, now), true);
  assert.equal(m.architectDue({ lastAt: "2026-11-23T05:10:00Z", lastFailureAt: null }, new Date("2026-12-02T08:00:00Z")), true, "missed Monday caught up");
  assert.equal(m.architectDue({ lastAt: null, lastFailureAt: at(2) }, now), false);
});

test("costs: week window only, publications runs counted, sorted by spend", () => {
  const costs = plain(m.agentCosts(input()));
  assert.deepEqual(costs.map((c) => [c.agent, c.calls, c.eur]), [["publication-photo", 40, 2], ["publication-check", 3, 0.6], ["publications", 1, 0.1]]);
});

test("findings: budget pace, cost share, loop, truncation, repeated failures, duplicates, idle agent — each with a proposal", () => {
  const { findings, budget } = m.evaluateArchitect(input());
  const codes = findings.map((f) => `${f.code}:${f.agent}`);
  assert.deepEqual(plain(budget), { spent: 12, cap: 15, projected: 53.14 });
  assert.ok(codes.includes("budget-pace:publication-photo"));
  assert.ok(codes.includes("cost-share:publication-photo"));
  assert.ok(codes.includes("call-loop:publication-photo"));
  assert.ok(codes.includes("truncated-output:publication-check"));
  assert.ok(codes.includes("repeated-failure:publication-photo"), "4 failures of this client (the other client's is ignored)");
  assert.ok(!codes.some((c) => c.startsWith("repeated-failure:competitor-watch")), "a single failure is not a pattern");
  assert.ok(codes.includes("duplicate-proposals:competitor-watch"));
  assert.ok(codes.includes("idle-agent:blog"));
  assert.ok(!codes.includes("idle-agent:video") && !codes.includes("idle-agent:architect"), "paused agents and itself are skipped");
  assert.equal(findings[0].severity, "high");
  const loop = findings.find((f) => f.code === "call-loop");
  assert.match(loop.detail, /40 appels IA en 7 jours, dont 5 heures à 4 appels ou plus/);
  assert.equal(loop.proposal.kind, "code"); assert.equal(loop.proposal.source, "rule");
  const trunc = findings.find((f) => f.code === "truncated-output");
  assert.match(trunc.detail, /3 réponses arrêtées à exactement 8000 jetons/);
  assert.ok(findings.length <= 8);
});

test("quiet week: nothing to report, no invented finding", () => {
  const r = m.buildArchitectReport(input({ usage: [], runs: [], failures: [], pending: [], budget: { spent: 0.5, cap: 15 }, agents: null }));
  assert.equal(r.findings.length, 0); assert.equal(r.totals.eur, 0); assert.equal(r.periodEnd, "2026-12-07"); assert.equal(r.periodStart, "2026-11-30");
});

test("AI proposals: kept only when grounded on a known finding; summary dropped if it invents a number", () => {
  const report = m.buildArchitectReport(input());
  const loop = report.findings.find((f) => f.code === "call-loop");
  const payload = m.architectPayload(report, loadTs("lib/harness/charter.ts").harnessCharters);
  assert.ok(payload.charters.some((c) => c.agent === "publication-photo"));
  assert.ok(!payload.charters.some((c) => c.agent === "seo"), "only the charters of the agents involved");
  const source = JSON.stringify(payload);
  const out = m.applyArchitectProposals(report, {
    summary: "Semaine chère : 99 appels.",
    proposals: [
      { finding_id: loop.id, kind: "code", change: "Après un échec de génération, ne plus relancer la même préparation avant 24 heures.", effect: "Fin des 40 appels répétés." },
      { finding_id: "cost-share:publication-photo", kind: "setting", change: "Passer en réflexion medium pour gagner 70 % du coût.", effect: "Moins cher." },
      { finding_id: "unknown:x", kind: "prompt", change: "Texte.", effect: "Effet." },
    ],
  }, source);
  assert.equal(out.accepted, 1); assert.equal(out.rejected, 2);
  assert.equal(out.report.summary, null);
  const kept = out.report.findings.find((f) => f.id === loop.id);
  assert.equal(kept.proposal.source, "ai"); assert.match(kept.proposal.change, /24 heures/);
  assert.equal(report.findings.find((f) => f.id === loop.id).proposal.source, "rule", "the original report is not mutated");
  const rec = m.recommendationOf(kept, report.periodEnd);
  assert.match(rec.title, /^Architecte IA : /);
  assert.match(rec.reason, /Rien n’est appliqué sans votre validation\.$/);
  assert.equal(rec.payload.agent, "architect"); assert.equal(rec.payload.target_agent, "publication-photo");
});

function service(overrides = {}) {
  const audits = [], recommendations = [], aiCalls = [];
  const svc = loadTs("lib/architect/service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => null },
    "@/lib/core/audit": { writeAudit: async (_a, entry) => { audits.push(entry); } },
    "@/lib/agents/outputs": {
      getAgentByType: async () => overrides.agent ?? ({ id: "rep", enabled: true, status: "Actif" }),
      clientContextDenied: async () => null,
      recordRecommendation: async (_a, rec) => { recommendations.push(rec); return { id: `r${recommendations.length}`, created: true }; },
    },
    "@/lib/ai/models": { agentsAiConfigured: () => true },
    "@/lib/ai/metered": {
      clientAiBudget: async () => null,
      withAiScope: (scope, work) => { aiCalls.push(scope); return work(); },
      structuredResponse: async () => { if (overrides.aiFails) throw new Error("ai_budget_exceeded"); return { value: { summary: "Revue de la semaine.", proposals: [] } }; },
    },
    "@/lib/harness/briefing-service": { loadAgentBriefings: async () => [] },
    "./model": m,
  });
  return { svc, audits, recommendations, aiCalls };
}

test("service: only clients with AI on (cap > 0), one per tick, report archived, proposals in « À valider », one short AI call", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const fixture = input();
  const fake = createFakeSupabase({
    clients: [{ id: "c1", name: "Jrenov", company_name: "Jrenov" }, { id: "c2", name: "Autre", company_name: "Autre" }],
    client_ai_budgets: [{ client_id: "c2", monthly_cap_eur: 0 }],
    metric_snapshots: [],
    ai_usage: fixture.usage.map((u) => ({ ...u, client_id: "c1" })),
    agent_runs: fixture.runs.map((r) => ({ ...r, client_id: "c1" })),
    audit_logs: fixture.failures,
    recommendations: fixture.pending.map((p, i) => ({ id: `p${i}`, ...p, client_id: "c1", status: "pending" })),
  }, { unique: { metric_snapshots: [["client_id", "provider", "metric_key", "period_start", "period_end"]] } });
  const { svc, recommendations, aiCalls, audits } = service();
  const deps = { db: fake.client, budget: async () => ({ spent: 12, cap: 15 }), agents: async () => fixture.agents, write: svc.writeProposals };
  const s = await svc.runArchitectTick(now, deps);
  assert.equal(s.reports, 1); assert.equal(s.failed, 0); assert.equal(s.pending, 0, "client with AI off (cap 0) is never reviewed");
  assert.equal(s.ai, 1); assert.deepEqual(plain(aiCalls), [{ agent: "architect", clientId: "c1" }]);
  const row = fake.tables.metric_snapshots.find((r) => r.provider === "ai-architect");
  assert.equal(row.client_id, "c1"); assert.equal(row.metric_key, "weekly");
  assert.equal(row.data.summary, "Revue de la semaine.");
  assert.equal(recommendations.length, row.data.findings.length);
  assert.ok(recommendations.every((r) => r.agentId === "rep" && r.title.startsWith("Architecte IA : ")));
  assert.equal(audits.at(-1).action, "ai_architect.report_ready");
  assert.equal((await svc.runArchitectTick(new Date(now.getTime() + 3_600_000), deps)).reports, 0, "weekly: not again an hour later");
});

test("service: paused Report agent = paused; AI budget reached = rule proposals; manual launch on a cap-0 client does nothing", async () => {
  const { createFakeSupabase } = await import("./helpers/fake-supabase.mjs");
  const base = { clients: [{ id: "c1", name: "J", company_name: "J" }], client_ai_budgets: [], metric_snapshots: [], ai_usage: input().usage.map((u) => ({ ...u, client_id: "c1" })), agent_runs: [], audit_logs: [], recommendations: [] };
  const deps = (db, svc) => ({ db, budget: async () => null, agents: async () => null, write: svc.writeProposals });
  const paused = service({ agent: { id: "rep", enabled: false, status: "Pause" } });
  assert.equal((await paused.svc.runArchitectTick(now, deps(createFakeSupabase(base).client, paused.svc))).disabled, "agent");
  const capped = service({ aiFails: true });
  const fake = createFakeSupabase(base, { unique: { metric_snapshots: [["client_id", "provider", "metric_key", "period_start", "period_end"]] } });
  const s = await capped.svc.runArchitectTick(now, deps(fake.client, capped.svc));
  assert.equal(s.reports, 1); assert.equal(s.ai, 0);
  assert.match(fake.tables.metric_snapshots[0].data.summaryNote, /Plafond IA du client atteint/);
  assert.ok(fake.tables.metric_snapshots[0].data.findings.every((f) => f.proposal.source === "rule"));
  const off = service();
  const r = await off.svc.runArchitectTick(now, deps(createFakeSupabase({ ...base, client_ai_budgets: [{ client_id: "c1", monthly_cap_eur: 0 }] }).client, off.svc), { clientId: "c1" });
  assert.equal(r.reports, 0);
});

test("wiring: charter, scheduler step, launch, briefing reader, AI family at low effort, never applies anything", () => {
  const charter = loadTs("lib/harness/charter.ts");
  const c = charter.getCharter("architect");
  assert.equal(c.team, "pilotage"); assert.ok(c.triggers.some((t) => t.kind === "step" && t.step === "ai_architect"));
  assert.ok(c.never.some((n) => /N’applique jamais/.test(n)));
  assert.match(readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8"), /step\("ai_architect", \(\) => runArchitectTick\(new Date\(\)\)/);
  assert.match(readFileSync("lib/scheduler/heartbeat.ts", "utf8"), /"ai_architect"/);
  const launch = loadTs("lib/launch/catalog.ts").launchTask("ai-architect");
  assert.equal(launch.agent, "architect"); assert.equal(launch.scope, "client");
  assert.match(readFileSync("lib/harness/briefing-service.ts", "utf8"), /architect: async/);
  const models = loadTs("lib/ai/models.ts");
  const choice = models.modelForAgent("architect", { ANTHROPIC_API_KEY: "k" });
  assert.equal(choice.effort, "low");
  const service = readFileSync("lib/architect/service.ts", "utf8");
  assert.doesNotMatch(service, /\.(update|delete)\(/, "the architect never changes a row other than its own report");
  assert.match(service, /maxOutputTokens: 1500/);
});
