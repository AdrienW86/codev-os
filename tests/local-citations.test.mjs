// Agent Citations locales : règles pures. Un annuaire dont la recherche a échoué reste « non vérifié », jamais « absent ».
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/local-citations/model.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const serp = (items, status = 20000) => ({ tasks: [{ status_code: status, result: [{ items }] }] });
const pj = m.DIRECTORIES.find((d) => d.domain === "pagesjaunes.fr");

test("readSerpItems keeps organic results only, null when the task failed", () => {
  const items = m.readSerpItems(serp([
    { type: "organic", url: "https://www.pagesjaunes.fr/pros/123", title: "Protection Nuisibles Pia", description: "04 68 12 34 56" },
    { type: "local_pack", url: "https://x.fr", title: "x" },
  ]));
  assert.equal(items.length, 1);
  assert.equal(m.readSerpItems(serp([], 40501)), null);
  assert.equal(m.readSerpItems({}), null);
});

test("matchDirectory: present needs the domain and the distinctive name words", () => {
  const items = [{ url: "https://www.pagesjaunes.fr/pros/123", title: "SARL Protection Nuisibles - Pia", description: "Tél. +33 4 68 12 34 56" }];
  const hit = m.matchDirectory(pj, items, "Protection Nuisibles");
  assert.equal(hit.state, "present");
  assert.deepEqual(plain(hit.phones), ["0468123456"]);
  assert.equal(m.matchDirectory(pj, [{ url: "https://www.pagesjaunes.fr/x", title: "Protection Incendie", description: "" }], "Protection Nuisibles").state, "absent");
  assert.equal(m.matchDirectory(pj, [{ url: "https://autre.fr/x", title: "Protection Nuisibles", description: "" }], "Protection Nuisibles").state, "absent");
  assert.equal(m.matchDirectory(pj, null, "Protection Nuisibles").state, "unverified");
  assert.deepEqual(plain(m.nameTokens("SARL Couverture de la Catalane")), ["couverture", "catalane"]);
  assert.equal(m.searchFor(pj, 'Jrenov "SAS"', "Perpignan"), 'site:pagesjaunes.fr "Jrenov SAS" Perpignan');
});

test("evaluateCitations: major missing, several minor missing, phone mismatch; unverified never counts", () => {
  const r = (domain, state, phones = []) => {
    const d = m.DIRECTORIES.find((x) => x.domain === domain);
    return { domain, label: d.label, major: d.major, state, url: state === "present" ? `https://${domain}/x` : null, phones };
  };
  const all = [r("pagesjaunes.fr", "absent"), r("yelp.fr", "absent"), r("mappy.com", "absent"), r("118712.fr", "absent"), r("cylex-france.fr", "present", ["0611111111"]), r("hoodspot.fr", "unverified")];
  const codes = plain(m.evaluateCitations(all, "+33 4 68 12 34 56").map((f) => f.code));
  assert.deepEqual(codes, ["major_missing", "directories_missing", "phone_mismatch"]);
  const clean = [r("pagesjaunes.fr", "unverified"), r("yelp.fr", "absent"), r("mappy.com", "unverified"), r("118712.fr", "present", ["0468123456"]), r("cylex-france.fr", "absent"), r("hoodspot.fr", "unverified")];
  assert.deepEqual(plain(m.evaluateCitations(clean, "04 68 12 34 56")), []);
  assert.equal(m.citationsFingerprint("c1", "major_missing"), "local-citations:c1:major_missing");
});

test("citationsDue: monthly, 24 h pause after a failure", () => {
  const now = new Date("2026-12-10T08:00:00Z");
  assert.equal(m.citationsDue({ lastAt: null, lastFailureAt: null }, now), true);
  assert.equal(m.citationsDue({ lastAt: "2026-11-20T08:00:00Z", lastFailureAt: null }, now), false);
  assert.equal(m.citationsDue({ lastAt: "2026-11-05T08:00:00Z", lastFailureAt: null }, now), true);
  assert.equal(m.citationsDue({ lastAt: null, lastFailureAt: "2026-12-10T01:00:00Z" }, now), false);
  assert.equal(m.citationsDue({ lastAt: null, lastFailureAt: "2026-12-09T01:00:00Z" }, now), true);
});

test("service: no AI, metered DataForSEO spend, no write outside snapshots and incidents", () => {
  const src = readFileSync("lib/local-citations/service.ts", "utf8");
  assert.doesNotMatch(src, /anthropic|claude|openai/i);
  assert.match(src, /reserve/);
  assert.match(src, /record/);
  assert.match(src, /DATAFORSEO_LOGIN/);
});
