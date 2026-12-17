import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/load-ts.mjs";

const todo = loadTs("lib/assistant/todo-voice.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));
const input = {
  decisions: [{ label: "Publications à valider", href: "/publications/review", manual: 3 }, { label: "Avis Google", href: "/avis", manual: 0 }],
  urgent: [{ name: "Jrenov", problems: [
    { id: "leads", label: "Devis", detail: "2 demandes de devis sans réponse", fix: { kind: "link", href: "/leads?client=x", label: "Répondre" } },
    { id: "payment", label: "Paiement", detail: "Facture en retard de 12 jours", fix: { kind: "launch", task: "qonto-sync", label: "Relire les paiements" } },
  ] }],
  alerts: [{ id: "a1", label: "Publication ou envoi en échec", href: "/notifications" }],
  setupCount: 4, upkeepCount: 0,
};

test("À faire is read in page order, numbered, with the useful voice commands", () => {
  const entries = plain(todo.todoEntries(input));
  assert.deepEqual(entries.map((e) => [e.number, e.kind, e.href]), [[1, "decision", "/publications/review"], [2, "client", "/leads?client=x"], [3, "client", "/dashboard"], [4, "alert", "/notifications"]]);
  assert.deepEqual(entries[2].launch, { task: "qonto-sync", label: "Relire les paiements", client: "Jrenov" });
  const speech = todo.todoSpeech(input);
  assert.match(speech, /^4 points urgents\. 1\. Publications à valider : 3 décisions à prendre\. 2\. Jrenov : 2 demandes de devis sans réponse\./);
  assert.match(speech, /Moins pressé : 4 branchements à faire une fois\./);
  assert.match(speech, /« ouvre le 1 », « relance le 3 », « marque les alertes comme lues »/);
});

test("An empty or unreadable list is said as such, never invented", () => {
  assert.equal(todo.todoSpeech({ decisions: [], urgent: [], alerts: [], setupCount: 0, upkeepCount: 0 }), "Rien d’urgent : l’agence tourne seule.");
  assert.match(todo.todoSpeech({ decisions: null, urgent: [], alerts: null, setupCount: null, upkeepCount: null }), /Illisible pour le moment : les décisions, les alertes\./);
});

test("Spoken numbers: digits, cardinals and ordinals", () => {
  for (const [text, number] of [["ouvre le 2", 2], ["ouvre le deuxième", 2], ["montre la première", 1], ["relance le numéro trois", 3], ["ouvre", null]]) assert.equal(todo.spokenNumber(text), number, text);
});

test("Voice intents: list, open and relaunch by number only inside the À faire list", () => {
  const intents = loadTs("lib/assistant/intents.ts", { "@/lib/assistant/ads-intents": loadTs("lib/assistant/ads-intents.ts", { "@/lib/assistant/text": loadTs("lib/assistant/text.ts") }), "@/lib/assistant/text": loadTs("lib/assistant/text.ts"), "@/lib/assistant/publications-intents": { parsePublicationsIntent: () => null } });
  const parse = (text, context = {}) => plain(intents.parseIntent(text, "2026-12-17", context));
  assert.deepEqual(parse("Qu'est-ce que j'ai à faire aujourd'hui ?"), { tool: "todo_overview", input: {} });
  assert.deepEqual(parse("ouvre le deuxième", { view: "todo" }), { tool: "todo_open", input: { number: 2 } });
  assert.deepEqual(parse("relance le 3", { view: "todo" }), { tool: "todo_fix", input: { number: 3 } });
  assert.deepEqual(parse("Marque les alertes comme lues"), { tool: "alerts_mark_read", input: {} });
  assert.notDeepEqual(parse("ouvre le 2"), { tool: "todo_open", input: { number: 2 } });
});
