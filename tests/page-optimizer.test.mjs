// Agent Optimisation des pages : lecture des balises, règles pures, garde-fous des réécritures IA.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/page-optimizer/model.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const words = (n) => Array.from({ length: n }, (_, i) => `mot${i}`).join(" ");
const html = ({ title = "Couvreur à Perpignan - Réparation de toiture | Jrenov", description = "Réparation et rénovation de toiture à Perpignan et alentours. Devis gratuit sous 48 h, intervention rapide par une équipe locale.", h1 = ["Couvreur à Perpignan"], body = words(400), extraHead = "", imgs = "" } = {}) =>
  `<html><head><title>${title}</title><meta name="description" content="${description}">${extraHead}</head><body><header><nav>Menu</nav></header>${h1.map((h) => `<h1>${h}</h1>`).join("")}<p>${body}</p>${imgs}<script>var x = "ignored words here";</script></body></html>`;

test("parsePage reads title, description, H1, canonical, noindex, words, alt and JSON-LD", () => {
  const p = m.parsePage(html({ extraHead: `<link rel="canonical" href="https://www.jrenov.com/couvreur"><meta name="robots" content="noindex,follow"><script type="application/ld+json">{"@context":"https://schema.org","@type":["LocalBusiness","RoofingContractor"]}</script>`, imgs: `<img src="a.jpg" alt="Toit"><img src="b.jpg"><img src="c.jpg" alt="">` }));
  assert.equal(p.title, "Couvreur à Perpignan - Réparation de toiture | Jrenov");
  assert.match(p.description, /^Réparation/);
  assert.deepEqual(plain(p.h1), ["Couvreur à Perpignan"]);
  assert.equal(p.canonical, "https://www.jrenov.com/couvreur");
  assert.equal(p.noindex, true);
  assert.ok(p.words >= 400 && p.words < 410, String(p.words));
  assert.equal(p.images, 3); assert.equal(p.imagesNoAlt, 2);
  assert.deepEqual(plain(p.jsonLdTypes), ["LocalBusiness", "RoofingContractor"]);
});

test("clean page: no finding; broken pages: one finding per code listing the pages", () => {
  const home = "https://www.jrenov.com/";
  const good = [{ url: home, parsed: m.parsePage(html({ extraHead: `<script type="application/ld+json">{"@type":"LocalBusiness"}</script>` })), metrics: null }];
  assert.deepEqual(plain(m.evaluatePages(good, home)), []);
  const bad = [
    ...good,
    { url: `${home}a`, parsed: m.parsePage(html({ title: "", description: "", h1: [], body: words(50) })), metrics: null },
    { url: `${home}b`, parsed: m.parsePage(html({ title: "Jrenov", h1: ["Un", "Deux"] })), metrics: null },
    { url: `${home}c`, parsed: m.parsePage(html({ title: "Jrenov" })), metrics: null },
    { url: `${home}d`, parsed: null, metrics: null },
  ];
  const codes = plain(m.evaluatePages(bad, home).map((f) => f.code)).sort();
  assert.deepEqual(codes, ["h1_missing", "h1_multiple", "meta_duplicate", "meta_missing", "thin_content", "title_duplicate", "title_length", "title_missing"].sort());
  const dup = m.evaluatePages(bad, home).find((f) => f.code === "title_duplicate");
  assert.deepEqual(plain(dup.urls), [`${home}b`, `${home}c`]);
});

test("Search Console rules: low CTR at a good position, main search missing from title", () => {
  const home = "https://www.jrenov.com/";
  const parsed = m.parsePage(html({ title: "Accueil | Jrenov SAS rénovation", extraHead: `<script type="application/ld+json">{"@type":"LocalBusiness"}</script>` }));
  const metrics = { clicks: 4, impressions: 900, ctr: 4 / 900, position: 3.2, topQuery: "couvreur perpignan", topQueryImpressions: 400 };
  const codes = plain(m.evaluatePages([{ url: home, parsed, metrics }], home).map((f) => f.code));
  assert.deepEqual(codes, ["low_ctr", "query_not_in_title"]);
  assert.equal(m.lowCtr({ ...metrics, ctr: 0.09 }), false);
  assert.equal(m.lowCtr({ ...metrics, impressions: 100 }), false, "too few impressions to conclude");
  assert.equal(m.queryMissing({ url: home, parsed: m.parsePage(html()), metrics }), false);
});

test("AI rewrites: kept only for given pages, within lengths, with no number absent from the page", () => {
  const page = { url: "https://www.jrenov.com/", parsed: m.parsePage(html({ title: "Accueil" })), metrics: { clicks: 1, impressions: 500, ctr: 0.002, position: 4, topQuery: "couvreur perpignan", topQueryImpressions: 300 } };
  const good = { url: page.url, title: "Couvreur à Perpignan : réparation de toiture | Jrenov", description: "Réparation et rénovation de toiture à Perpignan. Devis gratuit sous 48 h par une équipe locale : demandez votre visite dès aujourd'hui.", reason: "Reprend la recherche principale." };
  const invented = { ...good, description: "Réparation de toiture à Perpignan depuis 1987, garantie 10 ans. Devis gratuit, équipe locale disponible, appelez-nous dès aujourd'hui !" };
  const r = m.acceptRewrites({ pages: [good, { ...good, url: "https://autre.fr/" }, invented, { ...good, title: "Trop court" }] }, [page]);
  assert.equal(r.kept.length, 1); assert.equal(r.rejected, 3);
  assert.equal(m.acceptRewrites({ pages: [invented] }, [page]).kept.length, 0, "1987 and 10 are not on the page");
  const candidates = m.rewriteCandidates([page], m.evaluatePages([page], page.url));
  assert.equal(candidates.length, 1);
  assert.equal(m.rewritePayload(candidates).pages[0].main_search, "couvreur perpignan");
});

test("weekly cadence with 24 h pause after a failure; service never writes to the site", () => {
  const now = new Date("2026-12-12T10:00:00Z");
  assert.equal(m.pagesDue({ lastAt: null, lastFailureAt: null }, now), true);
  assert.equal(m.pagesDue({ lastAt: "2026-12-08T10:00:00Z", lastFailureAt: null }, now), false);
  assert.equal(m.pagesDue({ lastAt: "2026-12-04T10:00:00Z", lastFailureAt: "2026-12-12T02:00:00Z" }, now), false);
  const src = readFileSync("lib/page-optimizer/service.ts", "utf8");
  assert.doesNotMatch(src, /github|octokit|\.put\(|method:\s*"(POST|PUT|PATCH)"/i);
  assert.match(src, /monthly_cap_eur/);
  assert.match(src, /withAiScope\(\{ agent: "page-optimizer"/);
});
