import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/load-ts.mjs";

const json = (v) => JSON.parse(JSON.stringify(v));
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const providers = loadTs("lib/publications/connections/providers.ts");
const api = loadTs("lib/integrations/buffer-api.ts", { "./publications-retry-after": { publicationRetryAfterSeconds: () => 30 } });
const connection = loadTs("lib/publications/connections/buffer.ts", { "@/lib/integrations/buffer-api": api, "./providers": providers });
const tiktok = loadTs("lib/publications/delivery/tiktok-publisher.ts");
const publisher = loadTs("lib/publications/delivery/buffer-publisher.ts", { "@/lib/integrations/buffer-api": api, "./tiktok-publisher": tiktok });
const model = loadTs("lib/publications/connections/model.ts", { "../editor": { platformLabels: { tiktok: "TikTok" } } });
const KEY = "buffer-key-1234567890abcdef";
const CHANNEL = "64a1b2c3d4e5f60718293a4b", ORG = "5f00aa11bb22cc33dd44ee55";
const credential = (over = {}) => ({ accessToken: KEY, refreshToken: null, expiresAt: null, scopes: [], provider: "buffer", subject: "acc_1", ...over });
const photo = { url: "https://proj.supabase.co/storage/v1/object/sign/publication-images/a.jpg?token=a", mimeType: "image/jpeg" };
const video = { url: "https://proj.supabase.co/storage/v1/object/sign/publication-videos/a.mp4?token=a", mimeType: "video/mp4" };
const input = (over = {}) => ({ platform: "tiktok", account: { externalAccountId: CHANNEL, parentExternalId: ORG }, text: "Toiture refaite à neuf à Narbonne ! #toiture", media: [photo], idempotencyKey: "job-1", credential: credential(), ...over });
function fakeTransport(script = {}) {
  const calls = [];
  return { calls, async wait() {}, async request(r) { calls.push(r); const next = script[r.operation]; const value = typeof next === "function" ? next(r, calls.filter((c) => c.operation === r.operation).length) : next; if (value instanceof Error) throw value; return value ?? { status: 200, body: { data: {} } }; } };
}
const created = (status = "sending") => ({ status: 200, body: { data: { createPost: { __typename: "PostActionSuccess", post: { id: "post_1", status, channelId: CHANNEL, externalLink: null, error: null } } } } });
const postStatus = (status) => ({ status: 200, body: { data: { post: { id: "post_1", status, channelId: CHANNEL } } } });

test("Buffer : transport GraphQL fermé, clé dans l'en-tête seulement, aucune redirection", async () => {
  const seen = [];
  const t = api.bufferTransport(async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify({ data: { account: { id: "acc_1" } } }), { status: 200, headers: { "content-type": "application/json" } }); });
  const r = await t.request({ operation: "account", apiKey: KEY });
  assert.equal(r.status, 200);
  assert.equal(seen[0].url, "https://api.buffer.com");
  assert.equal(seen[0].init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(seen[0].init.redirect, "error");
  assert.ok(!seen[0].init.body.includes(KEY), "la clé ne voyage jamais dans le corps");
  await assert.rejects(t.request({ operation: "deletePost", apiKey: KEY }), (e) => e.kind === "invalid_operation");
  await assert.rejects(t.request({ operation: "account", apiKey: "court" }), (e) => e.kind === "invalid_operation");
  assert.equal(api.isBufferApiKey("a b c d e f g h i j k l"), false);
  for (const op of Object.values(api.BUFFER_OPERATIONS)) assert.doesNotMatch(op, /deletePost|updatePost|createIdea/);
});

test("Buffer : clé vérifiée, chaînes TikTok utilisables normalisées (ni déconnectées ni verrouillées)", async () => {
  const t = fakeTransport({
    account: { status: 200, body: { data: { account: { id: "acc_1", organizations: [{ id: ORG, name: "CODE-V" }] } } } },
    channels: (r) => { assert.deepEqual(json(r.variables), { input: { organizationId: ORG } }); return { status: 200, body: { data: { channels: [
      { id: CHANNEL, name: "codev_website", displayName: "CODE-V", service: "tiktok", organizationId: ORG, isDisconnected: false, isLocked: false },
      { id: "64a1b2c3d4e5f60718293a4c", name: "codev", service: "instagram", organizationId: ORG, isDisconnected: false, isLocked: false },
      { id: "64a1b2c3d4e5f60718293a4d", name: "old_tiktok", service: "tiktok", organizationId: ORG, isDisconnected: true, isLocked: false },
      { id: "64a1b2c3d4e5f60718293a4e", name: "locked", service: "tiktok", organizationId: ORG, isDisconnected: false, isLocked: true }] } } }; },
  });
  const p = connection.createBufferConnectionProvider(t);
  const c = await p.credentialOf(KEY);
  assert.deepEqual(json(c), credential());
  const accounts = model.normalizeBufferAccounts(await p.listChannels(c));
  assert.deepEqual(json(accounts), [{ provider: "buffer", platform: "tiktok", externalAccountId: CHANNEL, displayName: "@codev_website (Buffer)", parentExternalId: ORG, metadata: {} }]);
  assert.deepEqual(json(model.PROVIDER_PLATFORMS.buffer), ["tiktok"]);
  assert.equal(model.connectionProviderOf("tiktok", "buffer"), "buffer");
  assert.equal(model.connectionProviderOf("instagram", "buffer"), "meta", "Buffer ne sert que TikTok");
  assert.equal(model.connectionProviderOf("tiktok", "inconnu"), "tiktok");
  assert.match(model.connectFirstMessage("tiktok"), /TikTok ou Buffer/);
  const revoked = connection.createBufferConnectionProvider(fakeTransport({ account: { status: 200, body: { errors: [{ message: "Access token is not valid", extensions: { code: "UNAUTHENTICATED" } }] } } }));
  await assert.rejects(revoked.credentialOf(KEY), (e) => e.kind === "revoked");
  assert.deepEqual(json(await revoked.validateConnection(credential())), { status: "revoked", externalIdentity: null });
  await assert.rejects(connection.createBufferConnectionProvider(fakeTransport({ account: { status: 503, body: null } })).credentialOf(KEY), (e) => e.kind === "unavailable");
  await assert.rejects(connection.createBufferConnectionProvider(fakeTransport({ account: new Error("net") })).credentialOf(KEY), (e) => e.kind === "unavailable");
});

test("Buffer : photo TikTok publiée en partage immédiat, statut suivi jusqu'à « sent »", async () => {
  const t = fakeTransport({ createPost: created(), post: (r, n) => postStatus(n < 2 ? "sending" : "sent") });
  const r = await publisher.createBufferPublisher(t, { statusIntervalMs: 0 }).publish(input({ media: [photo, { ...photo, url: photo.url + "b" }] }));
  assert.deepEqual(json(r), { ok: true, remoteId: "post_1", simulated: false });
  const create = t.calls.find((c) => c.operation === "createPost");
  assert.equal(create.apiKey, KEY);
  assert.deepEqual(json(create.variables.input), { channelId: CHANNEL, text: input().text, assets: [{ image: { url: photo.url } }, { image: { url: photo.url + "b" } }], schedulingType: "automatic", mode: "shareNow",
    saveToDraft: false, needsApproval: false, source: "codev-os", metadata: { tiktok: { title: "Toiture refaite à neuf à Narbonne !" } } });
  assert.equal(t.calls.filter((c) => c.operation === "createPost").length, 1, "une seule écriture");
});

test("Buffer : vidéo (une seule, MP4), refus et cas incertains", async () => {
  let t = fakeTransport({ createPost: created("sent") });
  assert.deepEqual(json(await publisher.createBufferPublisher(t).publish(input({ media: [video] }))), { ok: true, remoteId: "post_1", simulated: false });
  assert.deepEqual(json(t.calls[0].variables.input.assets), [{ video: { url: video.url } }]);
  assert.equal(t.calls[0].variables.input.metadata, undefined);
  const pub = (script) => publisher.createBufferPublisher(fakeTransport(script), { statusIntervalMs: 0, statusChecks: 2 });
  assert.deepEqual(json(await pub({}).publish(input({ media: [video, photo] }))), { ok: false, errorClass: "invalid_payload", errorCode: "invalid_media", retryAfterSeconds: null });
  assert.deepEqual(json(await pub({}).publish(input({ media: [] }))), { ok: false, errorClass: "invalid_payload", errorCode: "media_required", retryAfterSeconds: null });
  assert.deepEqual(json(await pub({}).publish(input({ media: [{ ...photo, mimeType: "image/png" }] }))), { ok: false, errorClass: "invalid_payload", errorCode: "invalid_media", retryAfterSeconds: null });
  assert.deepEqual(json(await pub({}).publish(input({ credential: credential({ provider: "tiktok" }) }))), { ok: false, errorClass: "auth", errorCode: "credential_invalid", retryAfterSeconds: null });
  assert.deepEqual(json(await pub({}).publish(input({ platform: "instagram" }))), { ok: false, errorClass: "permanent", errorCode: "unsupported_platform", retryAfterSeconds: null });
  assert.deepEqual(json(await pub({ createPost: { status: 200, body: { data: { createPost: { __typename: "LimitReachedError", message: "limit" } } } } }).publish(input())), { ok: false, errorClass: "rate_limit", errorCode: "buffer_limit_reached", retryAfterSeconds: null });
  assert.deepEqual(json(await pub({ createPost: { status: 200, body: { data: { createPost: { __typename: "InvalidInputError", message: "bad" } } } } }).publish(input())), { ok: false, errorClass: "invalid_payload", errorCode: "post_refused", retryAfterSeconds: null });
  assert.deepEqual(json(await pub({ createPost: { status: 401, body: null } }).publish(input())), { ok: false, errorClass: "auth", errorCode: "token_invalid", retryAfterSeconds: null });
  assert.deepEqual(json(await pub({ createPost: { status: 429, body: null, retryAfterSeconds: 120 } }).publish(input())), { ok: false, errorClass: "rate_limit", errorCode: "rate_limited", retryAfterSeconds: 120 });
  assert.deepEqual(json(await pub({ createPost: { status: 502, body: null } }).publish(input())), { ok: false, uncertain: true, errorCode: "provider_5xx" });
  assert.deepEqual(json(await pub({ createPost: Object.assign(new Error("t"), { kind: "timeout" }) }).publish(input())), { ok: false, uncertain: true, errorCode: "timeout_after_dispatch" });
  assert.deepEqual(json(await pub({ createPost: created(), post: postStatus("sending") }).publish(input())), { ok: false, uncertain: true, errorCode: "post_processing" });
  assert.deepEqual(json(await pub({ createPost: created(), post: postStatus("error") }).publish(input())), { ok: false, errorClass: "invalid_payload", errorCode: "post_failed", retryAfterSeconds: null });
});

test("Buffer : rapprochement en lecture seule par les posts récents de la chaîne (même texte)", async () => {
  const posts = (nodes) => ({ status: 200, body: { data: { posts: { edges: nodes.map((node) => ({ node })) } } } });
  const base = { platform: "tiktok", remoteId: null, idempotencyKey: "", credential: credential(), account: { externalAccountId: CHANNEL, parentExternalId: ORG }, text: input().text, since: "2026-12-03T10:00:00.000Z" };
  let t = fakeTransport({ posts: posts([{ id: "p9", status: "sent", channelId: CHANNEL, text: "Autre texte" }, { id: "p1", status: "sent", channelId: CHANNEL, text: input().text }]) });
  assert.deepEqual(json(await publisher.createBufferReconciler(t).reconcile(base)), { status: "exists", remoteId: "p1" });
  assert.deepEqual(json(t.calls[0].variables), { first: 50, input: { organizationId: ORG, filter: { channelIds: [CHANNEL], createdAt: { start: "2026-12-03T09:59:00.000Z" } }, sort: [{ field: "createdAt", direction: "desc" }] } });
  assert.ok(t.calls.every((c) => c.operation !== "createPost"), "aucune écriture");
  assert.deepEqual(json(await publisher.createBufferReconciler(fakeTransport({ posts: posts([{ id: "p1", status: "sending", channelId: CHANNEL, text: input().text }]) })).reconcile(base)), { status: "unknown", remoteId: null });
  assert.deepEqual(json(await publisher.createBufferReconciler(fakeTransport({ posts: posts([]) })).reconcile(base)), { status: "missing", remoteId: null });
  assert.deepEqual(json(await publisher.createBufferReconciler(fakeTransport({ posts: { status: 500, body: null } })).reconcile(base)), { status: "unknown", remoteId: null });
  assert.deepEqual(json(await publisher.createBufferReconciler(fakeTransport({})).reconcile({ ...base, credential: credential({ provider: "tiktok" }) })), { status: "unknown", remoteId: null });
});

test("Buffer : branchement moteur, registre, écran et migration sans exposer la clé", () => {
  const engine = src("lib/publications/delivery/engine.ts"), registry = src("lib/publications/delivery/registry.ts");
  assert.match(engine, /select\('credential_reference,status,provider'\)/);
  assert.match(engine, /connectionProviderOf\(context\.platform,ref\.provider\)/);
  assert.match(registry, /input\.credential\?\.provider==='buffer'\?registry\.buffer/);
  const service = src("lib/publications/oauth/service.ts");
  assert.match(service, /export async function connectBuffer/);
  assert.match(service, /provider==='buffer'\)return \{ok:false,message:'Connexion invalide\.'\}/, "pas d'OAuth pour Buffer");
  const panel = src("components/publications/connections-panel.tsx");
  assert.match(panel, /type="password" name="api_key"/);
  assert.match(panel, /autoComplete="off"/);
  assert.doesNotMatch(panel, /defaultValue=\{[^}]*key/i, "la clé n'est jamais pré-remplie");
  for (const f of ["lib/publications/connections/buffer.ts", "lib/publications/delivery/buffer-publisher.ts", "lib/integrations/buffer-api.ts"]) assert.doesNotMatch(src(f).replace(/\/\/[^\n]*/g, ""), /console\./, `${f} ne journalise rien`);
  for (const f of ["lib/publications/connections/buffer.ts", "lib/publications/delivery/buffer-publisher.ts"]) assert.doesNotMatch(src(f), /fetch\(/);
  const sql = src("supabase/migrations/20261234000000_publications_buffer.sql");
  assert.match(sql, /p_provider in\('meta','google_business_profile','tiktok','snapchat','buffer'\)/);
  assert.match(sql, /\(p_provider='buffer' and p_platform='tiktok'\)/);
  assert.match(sql, /'provider',c\.provider\)/);
  assert.doesNotMatch(sql, /credential_reference'|api_key/);
});
