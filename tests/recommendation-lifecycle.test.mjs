// Recommandations qui aboutissent : closes seules quand le problème a disparu ou sans décision au bout de 30 jours.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const l = loadTs("lib/recommendations/lifecycle.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));
const now = new Date("2026-12-10T12:00:00Z");
const inc = (n) => `00000000-0000-4000-8000-00000000000${n}`;

test("closures: resolved incident closes, open incident keeps, 30 days without decision expires", () => {
  const rows = [
    { id: "a", created_at: "2026-12-04T00:00:00Z", incident_id: inc(1) },
    { id: "b", created_at: "2026-10-01T00:00:00Z", incident_id: inc(2) },
    { id: "c", created_at: "2026-10-01T00:00:00Z", incident_id: null },
    { id: "d", created_at: "2026-12-01T00:00:00Z", incident_id: null },
    { id: "e", created_at: "2026-10-01T00:00:00Z", incident_id: inc(3) },
  ];
  const incidents = [{ id: inc(1), status: "resolved" }, { id: inc(2), status: "open" }];
  assert.deepEqual(plain(l.planRecommendationClosures(rows, incidents, now)), [{ id: "a", reason: "resolved" }, { id: "c", reason: "expired" }, { id: "e", reason: "expired" }]);
  assert.equal(l.incidentIdOf({ incident_id: inc(1) }), inc(1));
  assert.equal(l.incidentIdOf({ incident_id: "x" }), null);
  assert.equal(l.incidentIdOf(null), null);
});

test("wiring: run in the daily auto-decisions step, archived (reversible), audited", () => {
  const src = readFileSync(new URL("../lib/review/auto-decisions.ts", import.meta.url), "utf8");
  assert.match(src, /summary\.recommendationsClosed = await closeSettledRecommendations\(now\)/);
  assert.match(src, /update\(\{ status: "archived" \}\)\.eq\("id", item\.id\)\.eq\("status", "pending"\)/);
  assert.match(src, /action: "recommendation\.auto_archived"/);
});
