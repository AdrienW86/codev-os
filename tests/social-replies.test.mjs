import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/load-ts.mjs";

const style = loadTs("lib/copywriter/style.ts");
const comments = loadTs("lib/social-comments/model.ts");
const model = loadTs("lib/social-replies/model.ts", { "@/lib/copywriter/style": style, "@/lib/social-comments/model": comments });
const j = (v) => JSON.parse(JSON.stringify(v));
const NOW = new Date("2026-12-12T10:00:00Z");
const ago = (h) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const PAGE = "1111";
const ctx = (over = {}) => ({ business: { name: "MONÉA", activity: "Institut de beauté", zone: "Perpignan", facts: "Site : https://www.institut-monea.fr\nPrestation : extensions de cils", tone: "", signature: "" },
  comment: { author: "Julie", text: "Magnifique travail sur mes cils, merci !", platform: "facebook" }, exclusions: [], address: "vous", recent: [], ...over });

test("lecture des commentaires : prénom Facebook seul, aucun nom Instagram, réponse de la Page détectée", () => {
  const fb = model.readCommentsForReply({ data: [
    { id: "10_1", from: { id: "22", name: "Julie Martin" }, created_time: ago(2), message: "Bravo !", comments: { data: [] } },
    { id: "10_2", from: { id: "23", name: "Paul Durand" }, created_time: ago(3), message: "Combien ?", comments: { data: [{ from: { id: PAGE } }] } },
    { id: "../x", from: { id: "24" }, created_time: ago(1), message: "x" },
  ] }, "facebook", PAGE);
  assert.equal(fb.length, 2);
  assert.equal(fb[0].author, "Julie");
  assert.equal(fb[1].repliedByOwner, true);
  const ig = model.readCommentsForReply({ data: [{ id: "179", from: { id: "55", username: "julie_m" }, timestamp: ago(1), text: "Trop beau 😍" }] }, "instagram", "999");
  assert.equal(ig[0].author, null);
  assert.equal(ig[0].text, "Trop beau 😍");
  assert.equal(model.readCommentsForReply({ error: {} }, "facebook", PAGE), null);
});

test("plan de relevé : ignore la Page, les commentaires répondus ou trop anciens ; marque ceux répondus entre-temps", () => {
  const c = (id, over = {}) => ({ platform: "facebook", commentId: id, fromId: "22", author: null, text: "Super", createdAt: ago(5), repliedByOwner: false, ...over });
  const plan = model.planCommentSync([c("1"), c("2", { fromId: PAGE }), c("3", { repliedByOwner: true }), c("4", { createdAt: ago(24 * 8) }), c("5", { repliedByOwner: true })],
    PAGE, [{ id: "row5", comment_id: "5", status: "draft" }], NOW);
  assert.deepEqual(j(plan.inserts.map((x) => x.commentId)), ["1"]);
  assert.deepEqual(j(plan.answered), ["row5"]);
});

test("contrôle des réponses : catégorie exigée, spam sans réponse, rien d'inventé ni de promis", () => {
  assert.equal(model.validateReply({ category: "nope", reply: "Merci" }, ctx()).reason, "category");
  const spam = model.validateReply({ category: "spam", refused: false, reply: "" }, ctx());
  assert.equal(spam.ok, true); assert.equal(spam.reply, null);
  assert.equal(model.validateReply({ category: "request", refused: false, reply: "Le tarif est de 45 € la pose." }, ctx()).reason, "unknown_number");
  assert.equal(model.validateReply({ category: "positive", refused: false, reply: "Merci, la prochaine séance est offerte !" }, ctx()).reason, "promise");
  assert.equal(model.validateReply({ category: "positive", refused: false, reply: "Merci Julie ! #beaute" }, ctx()).reason, "hashtag");
  assert.equal(model.validateReply({ category: "question", refused: false, reply: "Écrivez-nous sur https://autre-site.fr" }, ctx()).reason, "unknown_contact");
  const ok = model.validateReply({ category: "request", refused: false, reply: "Merci pour votre message, vous pouvez réserver sur https://www.institut-monea.fr ou nous écrire en privé." }, ctx());
  assert.equal(ok.ok, true);
  assert.equal(model.validateReply({ category: "positive", refused: false, reply: "Merci beaucoup pour ce joli message, à très bientôt à l'institut." },
    ctx({ recent: ["Merci beaucoup pour ce joli message, au plaisir !"] })).reason, "repetitive");
});

test("publication automatique : seulement un compliment, sans question, demande commerciale ni mot négatif", () => {
  const s = { autoPublish: true, autoPublishDelayHours: 4 };
  assert.equal(model.autoPublishAt(s, "positive", "Magnifique, merci !", NOW), new Date(NOW.getTime() + 4 * 3_600_000).toISOString());
  assert.equal(model.autoPublishAt(s, "positive", "Super, c'est combien ?", NOW), null);
  assert.equal(model.autoPublishAt(s, "positive", "Beau travail, je veux un devis", NOW), null);
  assert.equal(model.autoPublishAt(s, "positive", "Franchement déçue du résultat", NOW), null);
  for (const category of ["question", "request", "criticism", "spam", "other"]) assert.equal(model.autoPublishAt(s, category, "Merci", NOW), null);
  assert.equal(model.autoPublishAt({ ...s, autoPublish: false }, "positive", "Merci", NOW), null);
});

test("réglages par défaut et erreurs Meta lisibles", () => {
  const d = model.settingsFromRow(null);
  assert.equal(d.enabled, true); assert.equal(d.autoPublish, true); assert.equal(d.autoPublishDelayHours, 4);
  assert.match(model.replyErrorLabel(403, { error: { code: 200 } }, "facebook"), /Reconnectez Facebook/);
  assert.match(model.replyErrorLabel(400, { error: { code: 10 } }, "instagram"), /Reconnectez Instagram/);
  assert.match(model.replyErrorLabel(400, { error: { code: 100 } }, "facebook"), /supprimé/);
});

test("transport de réponse : POST unique, bon chemin par réseau, jeton en en-tête, appsecret_proof", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ id: "1_2" }), { status: 200 }); };
  const t = loadTs("lib/integrations/meta-comment-replies.ts", { "server-only": {}, "./publications-oauth/config": { META_GRAPH_VERSION: "v26.0" }, "./publications-oauth/http": {} });
  const transport = t.metaCommentReplyTransport({ appSecret: "s".repeat(32) }, fetchImpl);
  assert.equal((await transport.reply({ platform: "facebook", commentId: "10_1", message: "Merci !", token: "TOKEN123" })).status, 200);
  await transport.reply({ platform: "instagram", commentId: "179", message: "Merci !", token: "TOKEN123" });
  assert.equal(calls[0].url, "https://graph.facebook.com/v26.0/10_1/comments");
  assert.equal(calls[1].url, "https://graph.facebook.com/v26.0/179/replies");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer TOKEN123");
  assert.match(calls[0].init.body, /appsecret_proof=[0-9a-f]{64}/);
  assert.doesNotMatch(calls[0].url, /TOKEN123/);
  await assert.rejects(transport.reply({ platform: "facebook", commentId: "../me", message: "x", token: "T" }));
  await assert.rejects(transport.reply({ platform: "facebook", commentId: "1", message: "", token: "T" }));
});

test("câblage : étape planifiée, budget IA propre, section À faire, migration avec contrainte de publication automatique", () => {
  const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  assert.match(src("lib/scheduler/heartbeat.ts"), /"social_comments", "social_replies"/);
  assert.match(src("lib/ai/budget.ts"), /"social-comments": 3/);
  assert.match(src("lib/review/inbox.ts"), /id: "social-comments".*crucial: "public-reply"/);
  const sql = src("supabase/migrations/20261248000000_social_comment_replies.sql");
  assert.match(sql, /published_by is distinct from 'auto' or category = 'positive'/);
  assert.match(sql, /revoke all on public\.social_comment_settings, public\.social_comments from public, anon, authenticated/);
  assert.match(src("lib/integrations/publications-oauth/http.ts"), /'pages_manage_engagement','instagram_manage_comments'/);
});
