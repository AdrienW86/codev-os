// Demandes d'image à ChatGPT : file, priorité, anti-doublon, contrôle du fichier livré, import en attente de validation.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/load-ts.mjs";

const r = loadTs("lib/publications/photo-agent/requests.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const FOLDER = "1s_fyQDDcU0QNaLGQcYG7tBFQKU7cKP5C", SUB = "1AbCdEfGhIjKlMnOpQrSt", OTHER = "1ZzZzZzZzZzZzZzZzZzZz";

test("priority: urgent when a slot is within 3 days, normal otherwise", () => {
  assert.equal(r.requestPriority(["2026-12-06"], "2026-12-03"), "urgent");
  assert.equal(r.requestPriority(["2026-12-07", null], "2026-12-03"), "normal");
  assert.equal(r.requestPriority([null], "2026-12-03"), "normal");
});

test("requests count as Agent Photo proposals: open blocks a new one, failed counts as a refusal, imported not twice", () => {
  assert.deepEqual(plain(r.requestsAsProposals([{ run_id: "a", status: "pending" }, { run_id: "b", status: "delivered" }, { run_id: "c", status: "failed" }, { run_id: "d", status: "imported" }, { run_id: null, status: "pending" }])),
    [{ run_id: "a", status: "pending_review" }, { run_id: "b", status: "pending_review" }, { run_id: "c", status: "rejected" }]);
});

test("delivered file must be an image of 8 MB at most in the client's folder or one of its direct subfolders", () => {
  const ok = { mimeType: "image/png", size: "200000", trashed: false, parents: [SUB] };
  assert.equal(r.deliveredFileProblem(ok, FOLDER, new Map([[SUB, [FOLDER]]])), null);
  assert.equal(r.deliveredFileProblem({ ...ok, parents: [FOLDER] }, FOLDER, new Map()), null);
  assert.match(r.deliveredFileProblem({ ...ok, parents: [OTHER] }, FOLDER, new Map([[OTHER, ["root"]]])), /dossier Drive du client/);
  assert.match(r.deliveredFileProblem({ ...ok, mimeType: "application/pdf" }, FOLDER, new Map([[SUB, [FOLDER]]])), /PNG/);
  assert.match(r.deliveredFileProblem({ ...ok, size: 9 * 1024 * 1024 }, FOLDER, new Map([[SUB, [FOLDER]]])), /8 Mo/);
  assert.match(r.deliveredFileProblem({ ...ok, trashed: true }, FOLDER, new Map()), /corbeille/);
  assert.match(r.deliveredFileProblem(null, FOLDER, new Map()), /introuvable/);
});

test("stale claim after 3 hours", () => {
  const now = new Date("2026-12-03T15:00:00Z");
  assert.equal(r.isStaleClaim("2026-12-03T11:30:00Z", now), true);
  assert.equal(r.isStaleClaim("2026-12-03T13:00:00Z", now), false);
  assert.equal(r.isStaleClaim(null, now), true);
});

test("migration: RLS, one open request per preparation, ChatGPT only through the four functions, service role only", () => {
  const sql = readFileSync("supabase/migrations/20261239000000_publication_image_requests.sql", "utf8");
  assert.match(sql, /enable row level security/);
  assert.match(sql, /publication_image_requests_one_open on public\.publication_image_requests \(run_id\) where status in \('pending','generating','delivered'\)/);
  for (const fn of ["codev_image_requests_open(integer)", "codev_image_request_claim(uuid)", "codev_image_request_deliver(uuid, text, text)", "codev_image_request_fail(uuid, text)"]) {
    assert.ok(sql.includes(`revoke all on function public.${fn} from public, anon, authenticated`), fn);
    assert.ok(sql.includes(`grant execute on function public.${fn} to service_role`), fn);
  }
  assert.match(sql, /coalesce\(\(scope ->> 'service'\) in/, "custom report scope check hardened against NULL");
});

test("photo agent asks ChatGPT by default, import keeps every image pending the administrator's validation", () => {
  const service = readFileSync("lib/publications/photo-agent/service.ts", "utf8");
  assert.match(readFileSync("lib/integrations/publications-openai-images.ts", "utf8"), /PHOTO_IMAGE_SOURCE\?\.trim\(\)\.toLowerCase\(\)==='openai'\?'openai':'chatgpt'/);
  assert.match(service, /if\(!generate\)return requestFromChatGPT\(/);
  const imports = readFileSync("lib/publications/photo-agent/request-service.ts", "utf8");
  assert.match(imports, /status:'pending_review'/);
  assert.match(imports, /reviewImage\(bytes/);
  assert.doesNotMatch(imports, /attachToPublications|publication_register_image/);
});
