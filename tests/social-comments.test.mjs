// Agent Messages et commentaires : commentaires sans réponse de la Page, demandes commerciales en priorité. Lecture seule.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/social-comments/model.ts");
const charter = loadTs("lib/harness/charter.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const now = new Date("2026-12-10T12:00:00Z");
const hoursAgo = (h) => new Date(now.getTime() - h * 3_600_000).toISOString();
const link = (id) => `https://www.facebook.com/${id}`;

test("Facebook and Instagram bodies are read without keeping identities beyond ids", () => {
  const fb = m.readComments({ data: [{ id: "1_2", from: { id: "99" }, created_time: hoursAgo(5), message: "Bonjour, un devis ?", comments: { data: [{ from: { id: "500" } }] } }, { bad: true }] });
  assert.deepEqual(plain(fb), [{ id: "1_2", fromId: "99", createdAt: hoursAgo(5), text: "Bonjour, un devis ?", replyFromIds: ["500"] }]);
  const ig = m.readComments({ data: [{ id: "177", from: { id: "88" }, timestamp: hoursAgo(6), text: "Super", replies: { data: [] } }] });
  assert.equal(ig[0].text, "Super");
  assert.equal(m.readComments({ error: {} }), null);
});

test("unanswered comments from others, after the grace delay, within 30 days", () => {
  const comments = [
    { id: "a", fromId: "99", createdAt: hoursAgo(5), text: "Combien pour un nid de guêpes ?", replyFromIds: [] },
    { id: "b", fromId: "98", createdAt: hoursAgo(10), text: "Bravo !", replyFromIds: [] },
    { id: "c", fromId: "97", createdAt: hoursAgo(10), text: "Dispo samedi ?", replyFromIds: ["500"] },
    { id: "d", fromId: "500", createdAt: hoursAgo(10), text: "Merci à tous", replyFromIds: [] },
    { id: "e", fromId: "96", createdAt: hoursAgo(1), text: "Un devis svp", replyFromIds: [] },
    { id: "f", fromId: "95", createdAt: hoursAgo(24 * 40), text: "vieux", replyFromIds: [] },
  ];
  const s = m.summarizeComments(comments, ["500"], now, link);
  assert.deepEqual(plain(s), { unanswered: 2, requests: 1, oldestUnansweredAt: hoursAgo(10), links: ["https://www.facebook.com/a", "https://www.facebook.com/b"] });
  const f = m.evaluateComments(s);
  assert.equal(f[0].code, "requests_unanswered"); assert.equal(f[0].severity, "high");
  assert.equal(m.evaluateComments({ ...s, requests: 0 })[0].code, "comments_unanswered");
  assert.deepEqual(plain(m.evaluateComments({ unanswered: 0, requests: 0, oldestUnansweredAt: null, links: [] })), []);
  assert.equal(m.isRequest("Vous intervenez à Perpignan ?"), true);
  assert.equal(m.isRequest("Très beau travail"), false);
});

test("wiring: read only, nothing stored about people, no AI", () => {
  assert.equal(m.commentsFingerprint("c", "comments_unanswered"), "social-comments:c:comments_unanswered");
  assert.equal(m.commentsDue(hoursAgo(7), now), true); assert.equal(m.commentsDue(hoursAgo(2), now), false);
  assert.equal(charter.getCharter("social-comments").team, "reputation");
  const service = readFileSync("lib/social-comments/service.ts", "utf8");
  assert.doesNotMatch(service, /structuredResponse|method:\s*["'](POST|DELETE)|text:\s*c\.text/);
  assert.match(service, /if \(!errors\)/, "a partial read never resolves");
  const transport = readFileSync("lib/integrations/publications-meta-stats.ts", "utf8");
  assert.match(transport, /method:'GET'/);
});
