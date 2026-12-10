// « Ce que les agents ont fait et rapporté » : compteurs réels, résultat mesuré, blocage à lever ; jamais un faux zéro.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const r = loadTs("lib/agents/results.ts");
const audit = loadTs("lib/agency/daily-audit.ts");
const src = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const base = {
  publicationsPublished: 149, publicationsFailed: 0, blogPublished: 7, blogTargeted: 3,
  reviewsNew: 0, reviewRepliesPublished: 0, reviewRequestsSent: 0, reviewSyncErrors: [{ client: "Jrenov", error: "relevé interrompu" }, { client: "CODE-V", error: "relevé interrompu" }],
  leadsReceived: 3, leadsReplied: 0, leadsWaiting: { count: 3, oldestHours: 200 }, leadsWonEur: 0, leadsAlertMissing: ["Jrenov"],
  adsChangesApplied: 0, adsWastedCostCut: 0, adsAutopilotClients: 1, adsPendingRecommendations: 3,
  prospectionSent: 6, prospectionReplied: 0, monitoringResolved: 12, monitoringOpen: 4,
  recommendationsDecided: 1, recommendationsPending: 33, recommendationsOldestDays: 9,
};
const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));

test("prod-like counts: what was done, and the blockers that stop the gains", () => {
  const res = byId(r.buildAgentResults(base));
  assert.equal(res.publications.tone, "ok");
  assert.match(res.publications.did, /149 publications diffusées/);
  assert.match(res.blog.did, /7 articles publiés, dont 3 sur une recherche Google réelle/);
  assert.equal(res.reviews.tone, "blocked");
  assert.match(res.reviews.blocker, /Relevé des avis en échec pour 2 clients \(relevé interrompu\)/);
  assert.equal(res.leads.tone, "blocked");
  assert.match(res.leads.blocker, /3 demandes de devis attendent une réponse depuis 8 jours/);
  assert.match(res.leads.blocker, /Aucune adresse d’alerte pour Jrenov/);
  assert.equal(res["google-ads"].tone, "blocked");
  assert.match(res["google-ads"].blocker, /aucune modification en 30 jours/);
  assert.match(res["google-ads"].blocker, /3 propositions attendent ta décision/);
  assert.match(res.decisions.blocker, /33 propositions attendent une décision, la plus ancienne depuis 9 jours/);
  assert.match(r.resultsSummary(Object.values(res)), /agents ont produit un résultat sur 30 jours, 4 sont bloqués/);
});

test("gains are measured amounts only; unreadable counters are never shown as zero", () => {
  const res = byId(r.buildAgentResults({ ...base, adsChangesApplied: 4, adsWastedCostCut: 61.4, adsPendingRecommendations: 0, leadsWonEur: 4200, prospectionReplied: 2 }));
  assert.match(res["google-ads"].gain, /61,4[\s\u202f]€ dépensés sans conversion sur les recherches coupées/);
  assert.equal(res["google-ads"].tone, "ok");
  assert.match(res.leads.gain, /4[\s\u202f]200[\s\u202f]€ de devis signés/);
  assert.match(res.prospection.gain, /2 réponses obtenues/);
  const unread = byId(r.buildAgentResults({ ...base, publicationsPublished: null, adsChangesApplied: null }));
  assert.match(unread.publications.did, /illisibles/);
  assert.match(unread["google-ads"].did, /illisibles/);
  assert.equal(unread.publications.tone, "idle");
});

test("noon audit: unanswered quote requests come first, with a direct link", () => {
  const a = audit.auditClient({ id: "c1", name: "Jrenov" }, [], { pendingImages: 0, pendingRecommendations: 2, pendingActions: 0, leadsWaiting: 3 });
  assert.equal(a.problems[0].id, "leads");
  assert.equal(a.problems[0].severity, "blocked");
  assert.equal(a.problems[0].fix.href, "/leads?client=c1");
  assert.match(a.problems[0].detail, /3 demandes de devis attendent une réponse depuis plus d'une heure/);
  assert.equal(audit.auditClient({ id: "c1", name: "x" }, [], { pendingImages: 0, pendingRecommendations: 0, pendingActions: 0 }).problems.length, 0);
});

test("wiring: panel on the Agents page, read-only counters", () => {
  assert.match(src("app/(cockpit)/agents/page.tsx"), /<AgentResultsPanel results=\{results\.results\} \/>/);
  const service = src("lib/agents/results-service.ts");
  assert.doesNotMatch(service, /\.(insert|update|upsert|delete)\(/);
});
