// SEO des sites clients : données structurées, maillage interne des articles, pages locales face aux communes des
// cartes Google Maps. Règles pures : aucune page proposée hors du sitemap, aucune donnée inventée.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/site-seo/model.ts");
const h = loadTs("lib/site-health/model.ts");
const g = loadTs("lib/gbp-profile/model.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));

const site = "https://www.jrenov.com";
const pages = [
  "https://www.jrenov.com/", "https://www.jrenov.com/services", "https://www.jrenov.com/services/zinguerie", "https://www.jrenov.com/services/reparation-toiture",
  "https://www.jrenov.com/services/demoussage-toiture", "https://www.jrenov.com/couvreur-dardilly", "https://www.jrenov.com/couvreur-decines-charpieu",
  "https://www.jrenov.com/contact", "https://www.jrenov.com/mentions-legales", "https://www.jrenov.com/blog/fuite-solin-cheminee-comment-reparer",
];

test("sitePages keeps the client's own pages once, drops other hosts and junk", () => {
  const out = m.sitePages([...pages, "https://jrenov.com/contact/", "https://autre.fr/x", 42, "ftp://x"], site);
  assert.equal(out.length, pages.length);
  assert.ok(!out.some((u) => u.includes("autre.fr")));
});

test("communePage matches a whole commune name in a URL segment, never a blog article", () => {
  assert.equal(m.communePage(pages, "Décines-Charpieu", "/blog"), "https://www.jrenov.com/couvreur-decines-charpieu");
  assert.equal(m.communePage(pages, "Dardilly"), "https://www.jrenov.com/couvreur-dardilly");
  assert.equal(m.communePage(pages, "Meyzieu"), null);
  assert.equal(m.communePage(["https://x.fr/blog/fuite-a-meyzieu"], "Meyzieu", "/blog"), null);
  assert.equal(m.communePage(["https://x.fr/zones-intervention/elne"], "Elne"), "https://x.fr/zones-intervention/elne");
  assert.equal(m.communePage(["https://x.fr/couvreur-saint-esteve"], "Saint-Estève"), "https://x.fr/couvreur-saint-esteve");
  assert.equal(m.communePage(["https://x.fr/couvreur-pianos"], "Pia"), null, "Pia ≠ pianos");
});

test("servicePage finds the service page, skips commune, legal, contact and blog pages", () => {
  assert.equal(m.servicePage(pages, "zinguerie", { blogPath: "/blog", communes: ["Dardilly"] }), "https://www.jrenov.com/services/zinguerie");
  assert.equal(m.servicePage(pages, "réparation de toiture", { blogPath: "/blog" }), "https://www.jrenov.com/services/reparation-toiture");
  assert.equal(m.servicePage(pages, "désinsectisation", {}), null);
  assert.equal(m.servicePage(["https://x.fr/couvreur-dardilly"], "couvreur", { communes: ["Dardilly"] }), null);
});

test("relatedLinks: service page, cited commune page, contact, sibling articles, max 4, no duplicate", () => {
  const links = m.relatedLinks({
    article: { slug: "fuite-zinc", title: "Fuite d'une gouttière en zinc", service: "zinguerie", markdown: "## Intro\nÀ Dardilly comme ailleurs, la zinguerie…" },
    pages, blogPath: "/blog", communes: ["Dardilly", "Meyzieu"],
    others: [{ slug: "fuite-zinc", title: "moi", service: "zinguerie", url: `${site}/blog/fuite-zinc` }, { slug: "a", title: "Autre", service: "charpente", url: `${site}/blog/a` }, { slug: "b", title: "Zinc et pluie", service: "Zinguerie", url: `${site}/blog/b` }],
  });
  assert.deepEqual(plain(links.map((l) => l.kind)), ["service", "commune", "contact", "article"]);
  assert.equal(links[1].label, "Intervention à Dardilly");
  assert.equal(links[3].url, `${site}/blog/b`, "same service first, never the article itself");
  const html = m.relatedLinksHtml(links);
  assert.match(html, /href="\/services\/zinguerie"/);
  assert.ok(!html.includes("https://"), "relative links");
  assert.equal(m.relatedLinksHtml([]), "");
  assert.equal(m.relatedLinksHtml([{ url: "https://x.fr/a", label: "<b>x</b>", kind: "service" }]).includes("<b>"), false);
});

test("businessJsonLd writes only known facts: no rating, phone in +33, type by trade", () => {
  const ld = plain(m.businessJsonLd({
    name: "Jrenov", siteUrl: site, phone: "07 61 24 27 93", activity: "Couvreur", category: "Couvreur", description: "Couvreur  zingueur",
    address: { street: "48 ancien Chemin des Marais", postalCode: "69150", locality: "Décines-Charpieu" }, areas: ["Décines-Charpieu", "Meyzieu", "Meyzieu"],
    hours: [{ day: "MONDAY", opens: "08:00", closes: "18:00" }, { day: "BAD", opens: "1", closes: "2" }], services: ["Zinguerie"], mapsUri: "https://maps.google.com/?cid=1", logo: null,
  }));
  assert.equal(ld["@type"], "RoofingContractor");
  assert.equal(ld.telephone, "+33761242793");
  assert.equal(ld.address.postalCode, "69150");
  assert.equal(ld.areaServed.length, 2);
  assert.equal(ld.openingHoursSpecification.length, 1);
  assert.equal(ld.openingHoursSpecification[0].dayOfWeek, "Monday");
  assert.equal(ld.aggregateRating, undefined);
  assert.equal(ld["@id"], "https://www.jrenov.com/#entreprise");
  const bare = plain(m.businessJsonLd({ name: "X", siteUrl: "https://x.fr", phone: "abc", activity: "Lutte anti-nuisibles", category: null, description: null, address: null, areas: [], hours: [], services: [], mapsUri: null, logo: null }));
  assert.deepEqual(Object.keys(bare).sort(), ["@id", "@type", "name", "url"]);
  assert.equal(bare["@type"], "LocalBusiness");
  assert.equal(m.businessType("Concepteur de sites Web", null), "ProfessionalService");
  assert.equal(m.e164("+33 4 68 00 00 00"), "+33468000000");
});

test("articleJsonLd: BlogPosting + breadcrumb + FAQ only when 2 questions or more", () => {
  const md = "## Pourquoi ?\nTexte.\n\n## Questions fréquentes\n### Combien de temps ?\nUne **journée** en général.\n### Faut-il un devis ?\nOui, toujours.\n\n## En bref\nFin.";
  assert.deepEqual(plain(m.faqFromMarkdown(md)), [{ question: "Combien de temps ?", answer: "Une journée en général." }, { question: "Faut-il un devis ?", answer: "Oui, toujours." }]);
  const business = m.businessJsonLd({ name: "Jrenov", siteUrl: site, phone: null, activity: "Couvreur", category: null, description: null, address: null, areas: [], hours: [], services: [], mapsUri: null, logo: null });
  const article = { url: `${site}/blog/x`, title: "Titre", description: "Desc", publishedAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-02T10:00:00Z", image: null, markdown: md, service: "zinguerie" };
  const ld = plain(m.articleJsonLd({ business, siteUrl: site, blogPath: "/blog", article }));
  assert.deepEqual(ld["@graph"].map((n) => n["@type"]), ["RoofingContractor", "BlogPosting", "BreadcrumbList", "FAQPage"]);
  assert.equal(ld["@graph"][1].publisher["@id"], business["@id"]);
  const one = plain(m.articleJsonLd({ business, siteUrl: site, blogPath: "/blog", article: { ...article, markdown: "## FAQ\n### Une seule ?\nOui." } }));
  assert.ok(!one["@graph"].some((n) => n["@type"] === "FAQPage"));
  assert.equal(m.jsonLdScript({ a: "</script><b>" }).includes("</script><b>"), false, "cannot close the script tag");
});

test("localPages: one row per real commune, missing pages first, worst keyword kept", () => {
  const keywords = [
    { keyword: "couvreur décines-charpieu", communes: [
      { name: "Meyzieu", place: true, status: "reachable", bestRank: 4, leader: { name: "Matray" }, measured: 9 },
      { name: "Dardilly", place: true, status: "won", bestRank: 1, leader: null, measured: 3 },
      { name: "secteur nord (3 km)", place: false, status: "lost", bestRank: null, leader: null, measured: 2 },
      { name: "Chassieu", place: true, status: "unknown", bestRank: null, leader: null, measured: 0 },
    ] },
    { keyword: "fuite toiture meyzieu", communes: [{ name: "Meyzieu", place: true, status: "lost", bestRank: null, leader: { name: "Lopez" }, measured: 5 }] },
  ];
  const rows = plain(m.localPages(keywords, pages, "/blog"));
  assert.deepEqual(rows.map((r) => r.commune), ["Meyzieu", "Dardilly"]);
  assert.equal(rows[0].status, "lost");
  assert.equal(rows[0].keyword, "fuite toiture meyzieu");
  assert.equal(rows[0].page, null);
  assert.equal(rows[1].page, "https://www.jrenov.com/couvreur-dardilly");
  assert.equal(m.suggestedPath(rows, "Meyzieu", "fuite toiture meyzieu"), "/couvreur-meyzieu", "copies the site's own pattern");
  assert.equal(m.suggestedPath([{ commune: "Perpignan", page: null }], "Saint-Estève", "couvreur perpignan"), "/couvreur-saint-esteve");
  assert.equal(m.suggestedPath([], "Pia", "nid de guêpes"), "/nid-guepes-pia");
  const action = m.localPagesAction(rows, "Jrenov");
  assert.equal(action.priority, "haute");
  assert.match(action.title, /Meyzieu/);
  assert.equal(m.localPagesAction(rows.filter((r) => r.page), "Jrenov"), null);
});

test("site health: AI crawlers blocked and blog articles missing from the sitemap", () => {
  const r = h.readRobots("User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nDisallow: /\n\nUser-agent: ClaudeBot\nDisallow: /");
  assert.deepEqual(plain(r.blockedAiBots), ["GPTBot", "ClaudeBot"]);
  assert.equal(r.blocksAll, false);
  assert.deepEqual(plain(h.readRobots("User-agent: *\nDisallow:").blockedAiBots), []);
  const now = new Date("2026-12-28T02:00:00Z");
  const base = {
    host: "x.fr", homeUrl: "https://x.fr/", now, certificate: null, domainExpiry: undefined, dns: null,
    robots: { status: 200, text: "User-agent: *\nDisallow:\n\nUser-agent: PerplexityBot\nDisallow: /" },
    sitemap: { url: "https://x.fr/sitemap.xml", urls: ["https://x.fr/conseils/a", "https://x.fr/b"] }, crawl: [], vitals: null, inspections: null,
    blogSlugs: ["a", "c"],
  };
  const out = h.evaluateHealth(base);
  const codes = plain(out.findings.map((f) => f.code));
  assert.ok(codes.includes("ai_bots_blocked"));
  assert.ok(codes.includes("blog_not_in_sitemap"), "slug matched whatever the blog path (/blog → /conseils)");
  assert.equal(out.checks.find((c) => c.key === "blog_sitemap").detail, "1 sur 2 listé(s).");
  const clean = h.evaluateHealth({ ...base, robots: { status: 200, text: "User-agent: *\nDisallow:" }, blogSlugs: ["a"] });
  assert.deepEqual(plain(clean.findings.map((f) => f.code)), []);
  assert.ok(!h.evaluateHealth({ ...base, blogSlugs: [] }).checks.some((c) => c.key === "blog_sitemap"));
  assert.ok(h.HEALTH_CODES.includes("ai_bots_blocked") && h.HEALTH_CODES.includes("blog_not_in_sitemap"));
});

test("GBP profile keeps real hours, free-form service names and the Maps link", () => {
  const p = plain(g.readProfile({
    name: "locations/1", title: "Jrenov",
    regularHours: { periods: [{ openDay: "MONDAY", openTime: { hours: 8 }, closeDay: "MONDAY", closeTime: { hours: 18, minutes: 30 } }, { openDay: "SUNDAY", openTime: {}, closeTime: { hours: 24 } }] },
    serviceItems: [{ freeFormServiceItem: { label: { displayName: "Zinguerie" } } }, { structuredServiceItem: { serviceTypeId: "job_type_id:x" } }],
    metadata: { mapsUri: "https://maps.google.com/maps?cid=123" },
  }));
  assert.deepEqual(p.hours, [{ day: "MONDAY", opens: "08:00", closes: "18:30" }, { day: "SUNDAY", opens: "00:00", closes: "23:59" }]);
  assert.deepEqual(p.serviceNames, ["Zinguerie"]);
  assert.equal(p.mapsUri, "https://maps.google.com/maps?cid=123");
  assert.equal(plain(g.readProfile({ name: "locations/1", metadata: { mapsUri: "https://evil.example/x" } })).mapsUri, null);
});

test("public routes: article route falls back to the plain article, schema route is public read-only", () => {
  const article = readFileSync(new URL("../app/api/public/blog/[clientId]/[slug]/route.ts", import.meta.url), "utf8");
  assert.match(article, /enrichArticle/);
  assert.match(article, /catch \{ \/\* article publié tel quel \*\/ \}/);
  const schema = readFileSync(new URL("../app/api/public/schema/[clientId]/route.ts", import.meta.url), "utf8");
  assert.ok(!/export (async )?function (POST|PUT|PATCH|DELETE)/.test(schema));
  const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
  assert.match(proxy, /api\\\/public\\\/schema/);
});
