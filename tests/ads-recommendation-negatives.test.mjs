// Recommandation Google Ads « termes sans conversion » → exclusion en un clic, annulable (journal du pilote).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const n = loadTs("lib/ads/recommendation-negatives.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));
const src = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("terms read from the recommendation items, exact keyword, cost and clicks kept as evidence", () => {
  const payload = { kind: "wasted_terms", campaign_id: "24343617994", items: ["« couvreur lyon » (19,35 €, 6 clics, 0 conversion)", "« couvreur autour de moi » (1 015,58 €, 5 clics, 0 conversion)", "texte libre", 3] };
  assert.deepEqual(plain(n.negativesFromRecommendation(payload)), { campaignId: "24343617994", kind: "wasted_terms", terms: [
    { keyword: "couvreur lyon", cost: 19.35, clicks: 6 }, { keyword: "couvreur autour de moi", cost: 1015.58, clicks: 5 }] });
  const excluded = n.negativesFromRecommendation({ kind: "excluded_terms", campaign_id: "1", items: ["« emploi couvreur » (12,00 €, exclusion « emploi »)"] });
  assert.deepEqual(plain(excluded.terms), [{ keyword: "emploi couvreur", cost: 12, clicks: null }]);
});

test("nothing to exclude: other kinds, no campaign, terms already in the journal, unsafe text", () => {
  assert.equal(n.negativesFromRecommendation({ kind: "low_quality", campaign_id: "1", items: ["« x y » (3 €)"] }), null);
  assert.equal(n.negativesFromRecommendation({ kind: "wasted_terms", campaign_id: null, items: ["« x y »"] }), null);
  assert.equal(n.negativesFromRecommendation({ kind: "wasted_terms", campaign_id: "1", items: ["« Couvreur Lyon » (3 €)"] }, ["couvreur lyon"]), null);
  assert.equal(n.negativesFromRecommendation({ kind: "wasted_terms", campaign_id: "1", items: ['« a "b" » (3 €)'] }), null);
  assert.equal(n.negativesFromRecommendation(null), null);
});

test("wiring: admin click, journal first, only the Ads write switch (not the autopilot switch), undo kept", () => {
  const service = src("lib/ads/autopilot-service.ts");
  assert.match(service, /export async function applyRecommendationNegatives\(recommendationId: string\)/);
  assert.match(service, /await requireAdmin\(\)/);
  assert.match(service, /getActiveScenario\(\)/);
  assert.match(service, /negativesFromRecommendation\(/);
  assert.match(service, /requireAutopilotSwitch: false/);
  assert.match(service, /action: "recommendation\.applied"/);
  assert.match(src("app/(cockpit)/recommendations/[id]/page.tsx"), /ExcludeTermsButton/);
});
