import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const overview = loadTs("lib/dashboard/overview.ts");
const json = (v) => JSON.parse(JSON.stringify(v));

test("bloc décisions : seules les sections cruciales avec une décision, 3 éléments au plus ; boîte illisible = null", () => {
  const items = [1, 2, 3, 4].map((i) => ({ id: `i${i}`, title: `T${i}`, client: "Alpha", at: "", href: "/x" }));
  const inbox = { manualTotal: 4, unavailable: 0, superseded: [], sections: [
    { id: "ads", label: "Google Ads", href: "/advertising", crucial: "ads-spend", status: "available", count: 4, manual: 4, note: null, items },
    { id: "prospection", label: "Prospection", href: "/acquisition", crucial: "third-party-email", status: "available", count: 0, manual: 0, note: null, items: [] },
    { id: "reports", label: "Rapports internes", href: "/reports", crucial: null, status: "available", count: 9, manual: 0, note: "auto", items: [] },
  ] };
  const cards = overview.decisionCards(inbox);
  assert.deepEqual(cards.map((c) => c.id), ["ads"]);
  assert.equal(cards[0].items.length, 3);
  assert.equal(overview.decisionCards(null), null);
});

test("bloc activité : pas de zéro affiché, une source illisible est comptée à part, un module absent est ignoré", () => {
  const { lines, unreadable } = overview.activityLines({ published: 3, reportsBuilt: 0, reportsAutoApproved: 1, runsSucceeded: null, runsFailed: 2, imagesGenerated: undefined, incidentsResolved: 0 });
  assert.deepEqual(json(lines.map((l) => [l.key, l.text, l.tone])), [
    ["published", "3 publications diffusées sur les réseaux", "neutral"],
    ["auto-approved", "1 rapport approuvé automatiquement", "neutral"],
    ["failed", "2 analyses en échec (relancées au prochain passage ou à la main)", "red"],
  ]);
  assert.equal(unreadable, 1);
});

test("bloc agents : état le plus grave par équipe et agents à regarder", () => {
  const teams = overview.teamStatuses([
    { id: "contenu", name: "Contenu", members: [{ name: "Agent Blog", state: "ok" }, { name: "Agent Photo", state: "failed" }, { name: "Agent Vidéo", state: "attention" }] },
    { id: "veille", name: "Veille", members: [{ name: "Agent Veille", state: "manual" }] },
    { id: "vide", name: "Vide", members: [] },
  ]);
  assert.deepEqual(json(teams), [
    { id: "contenu", name: "Contenu", state: "failed", problems: ["Agent Photo", "Agent Vidéo"] },
    { id: "veille", name: "Veille", state: "manual", problems: [] },
  ]);
});

test("page À faire : clients avec un point à régler, blocages d'abord, sans répéter les décisions ; total des trois sources", () => {
  const audits = [
    { clientId: "a", name: "Alpha", problems: [{ id: "decisions", severity: "watch" }, { id: "images", severity: "watch" }] },
    { clientId: "b", name: "Beta", problems: [{ id: "social", severity: "watch" }] },
    { clientId: "c", name: "Gamma", problems: [{ id: "leads", severity: "blocked" }, { id: "site", severity: "watch" }] },
    { clientId: "d", name: "Delta", problems: [] },
  ];
  const todo = overview.todoAudits(audits);
  assert.deepEqual(json(todo.map((a) => [a.name, a.problems.map((p) => p.id)])), [["Gamma", ["leads", "site"]], ["Beta", ["social"]]]);
  assert.equal(overview.todoAudits(null), null);
  assert.equal(overview.todoTotal([{ manual: 2 }], todo, 1), 6);
  assert.equal(overview.todoTotal([], [], 0), 0);
  assert.equal(overview.todoTotal(null, todo, 1), null);
  assert.equal(overview.todoTotal([], todo, null), null);
});

test("page À faire en trois niveaux : urgent (devis, paiement), branchements regroupés par type, entretien à part", () => {
  const p = (id, severity) => ({ id, severity, label: id, detail: "" });
  const split = overview.splitTodo([
    { clientId: "a", name: "Alpha", problems: [p("leads", "blocked"), p("google-business", "blocked"), p("positions", "watch")] },
    { clientId: "b", name: "Beta", problems: [p("google-business", "blocked"), p("reports", "blocked"), p("payment", "watch")] },
    { clientId: "c", name: "Gamma", problems: [p("site", "watch")] },
  ]);
  assert.deepEqual(json(split.urgent.map((c) => [c.name, c.problems.map((x) => x.id)])), [["Alpha", ["leads"]], ["Beta", ["payment"]]]);
  assert.deepEqual(json(split.setup.map((g) => [g.id, g.clients.map((c) => c.name)])), [["google-business", ["Alpha", "Beta"]], ["reports", ["Beta"]]]);
  assert.deepEqual(json(split.upkeep.map((c) => [c.name, c.problems.map((x) => x.id)])), [["Alpha", ["positions"]], ["Gamma", ["site"]]]);
  assert.deepEqual(json(split.counts), { urgent: 2, setup: 3, upkeep: 2 });
});
