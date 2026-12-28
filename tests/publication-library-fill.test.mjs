// Photo de la photothèque pour les brouillons restés sans photo (2026-12-28) : modèle pur, aucun réseau.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/publications/library-fill/model.ts");
const now = new Date("2026-12-28T16:00:00.000Z");
const at = (hours) => new Date(now.getTime() + hours * 3600_000).toISOString();
const row = (over = {}) => ({ id: "p1", client_id: "c1", project_id: "pr1", status: "draft", archived_at: null, creation_origin: "agent", current_revision_id: "r1", scheduled_for: at(17), ...over });

test("fill candidates: agent drafts with an upcoming slot only, nearest first", () => {
  const out = m.fillCandidates([row({ id: "late", scheduled_for: at(72) }), row({ id: "soon" })], now);
  assert.deepEqual(out.map((c) => c.publicationId), ["soon", "late"]);
  assert.equal(m.fillCandidates([row({ status: "pending_review" })], now).length, 0, "already submitted");
  assert.equal(m.fillCandidates([row({ archived_at: at(-1) })], now).length, 0, "archived");
  assert.equal(m.fillCandidates([row({ creation_origin: "manual" })], now).length, 0, "a manual draft stays with the admin");
  assert.equal(m.fillCandidates([row({ scheduled_for: at(-1) })], now).length, 0, "slot passed");
  assert.equal(m.fillCandidates([row({ scheduled_for: at(1) })], now).length, 0, "too close to its slot");
  assert.equal(m.fillCandidates([row({ scheduled_for: at(24 * 50) })], now).length, 0, "beyond the preparation horizon");
  assert.equal(m.fillCandidates([row({ scheduled_for: null })], now).length, 0, "no slot");
  assert.equal(m.fillCandidates([row({ project_id: null })], now).length, 0);
});

test("photo choice: closest description to the text, library order on ties, never twice in a tick", () => {
  const photos = [
    { id: "a", source: "library", used: false, description: "Façade d'immeuble", categories: ["photo validée"] },
    { id: "b", source: "library", used: false, description: "Pose d'appâts contre les rongeurs dans une cave", categories: ["dératisation"] },
    { id: "c", source: "catalog", used: false, description: "rongeurs dératisation", categories: [] },
  ];
  assert.equal(m.pickLibraryPhoto(photos, "Comment détecter une infestation de rongeurs ? Dératisation à Perpignan", new Set()).id, "b");
  assert.equal(m.pickLibraryPhoto(photos, "Texte sans rapport", new Set()).id, "a", "no match: first in library order");
  assert.equal(m.pickLibraryPhoto(photos, "rongeurs", new Set(["b"])).id, "a", "a photo taken in this tick is not reused");
  assert.equal(m.pickLibraryPhoto(photos, "rongeurs", new Set(["a", "b"])), null, "catalog media are never picked here");
  assert.ok(!m.words("Perpignan Pyrénées-Orientales").size, "place names do not count as a match");
});

test("scheduler: library photos run before the AI photo agent, in the same step", () => {
  const route = readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8");
  const step = route.slice(route.indexOf('step("publication_photo"'));
  assert.ok(step.indexOf("fillDraftsFromLibrary") < step.indexOf("runPhotoAgentTick"));
  const service = readFileSync("lib/publications/library-fill/service.ts", "utf8");
  assert.ok(service.includes("publication_submit_manual") && !service.includes("publication_review_manual"), "submitted for review, never approved");
  assert.ok(service.includes("delegatedActor") && service.includes("rights_confirmed"), "delegated admin and photo rights required");
});
