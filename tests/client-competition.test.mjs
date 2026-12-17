import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

function load(path) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, Intl, Date, Map, Set, Math, Number, Array, Object, JSON, require: (name) => { throw new Error(`Unexpected import: ${name}`); } });
  return exports;
}
const m = load("lib/clients/competition-model.ts");
const calls = load("lib/integrations/google-ads/calls.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));

test("appels : chaque canal dit sa source, jamais de zéro inventé ; total des seules sources mesurées", () => {
  const view = m.contactsOf({
    gbp: { periodStart: "2026-11-16", periodEnd: "2026-12-13", calls: 12, previousCalls: 9 }, gbpState: "ok",
    ads: { ok: true, period: { start: "2026-11-16", end: "2026-12-15", days: 30 }, signals: { adCalls: 4, siteCalls: 3, lsa: { available: true, total: 6, calls: 5, messages: 1, bookings: 0, charged: 5 } } },
    leads: { form: 5, other: 1, since: "2026-11-16" }, hasAds: true,
  });
  assert.equal(view.calls, 24, "appels : fiche 12 + annonces 4 + site 3 + Local Services 5 (messages exclus)");
  assert.equal(view.total, 31, "contacts : appels + message Local Services + 6 formulaires");
  assert.deepEqual(plain(view.missing), []);
  const none = m.contactsOf({ gbp: null, gbpState: "no_metrics", ads: null, leads: { form: 2, other: 0, since: "2026-11-16" }, hasAds: false });
  assert.equal(none.sources.find((s) => s.key === "gbp").value, null);
  assert.match(none.sources.find((s) => s.key === "gbp").detail, /Business Profile Performance/);
  assert.equal(none.calls, null);
  assert.equal(none.total, 2);
  // Pas de compte Google Ads : les sources Ads ne sont pas « manquantes ».
  assert.deepEqual(plain(none.missing), ["Fiche Google (bouton Appeler)"]);
  // Compte Ads sans campagne Local Services : pas un manque non plus.
  const noLsa = m.contactsOf({ gbp: null, gbpState: "no_listing", ads: { ok: true, period: { start: "2026-11-16", end: "2026-12-15", days: 30 }, signals: { adCalls: 0, siteCalls: 2, lsa: null } }, leads: null, hasAds: true });
  assert.equal(noLsa.sources.find((s) => s.key === "lsa").value, null);
  assert.ok(!noLsa.missing.includes("Annonces Local Services (appels et messages)"));
});

test("Google naturel : sites devant le client, annuaires repérés, ancien relevé complété sans rien inventer", () => {
  const report = { version: 1, checkedAt: "2026-12-09T14:30:00Z", postedAt: "x", clientDomain: "jrenov.com", competitors: [], auction: { status: "denied", periodStart: null, periodEnd: null, rows: [] }, gaps: [], searches: 2, localized: true,
    keywords: [
      { keyword: "couvreur meyzieu", measured: true, client: { rank: 6, before: 9 }, competitors: [], top3: [], ads: [],
        top10: [{ rank: 1, domain: "toiture-69.fr", title: "T" }, { rank: 2, domain: "pagesjaunes.fr", title: null }, { rank: 6, domain: "www.jrenov.com", title: "J" }, { rank: 7, domain: "x.fr", title: null }] },
      { keyword: "couvreur décines", measured: true, client: { rank: null, before: null }, competitors: [{ domain: "rival.fr", rank: 8, before: null }], top3: [{ rank: 1, domain: "trustup.fr" }], ads: [] },
    ] };
  const view = m.organicOf(report);
  assert.equal(view.inTop10, 1);
  const first = view.rows[0];
  assert.deepEqual(plain(first.ahead.map((e) => e.domain)), ["toiture-69.fr", "pagesjaunes.fr"]);
  assert.equal(first.top10.find((e) => e.client).rank, 6);
  assert.equal(first.top10.find((e) => e.domain === "pagesjaunes.fr").directory, true);
  const old = view.rows[1];
  assert.equal(old.complete, false);
  assert.deepEqual(plain(old.top10.map((e) => [e.rank, e.domain])), [[1, "trustup.fr"], [8, "rival.fr"]]);
  const actions = m.actionsOf({ clientId: "c", clientName: "Jrenov", contacts: m.contactsOf({ gbp: null, gbpState: "no_listing", ads: null, leads: null, hasAds: false }), organic: view, maps: { keywords: [], search: null, clientReviews: null, clientRating: null }, ads: { own: null, map: null, searches: null, auction: null }, lsa: { rows: [], read: false, ranking: [], checkedAt: null }, hasLsaCampaign: false });
  assert.ok(actions.some((a) => a.area === "Google" && /couvreur meyzieu/.test(a.text) && /toiture-69\.fr/.test(a.text) && !/pagesjaunes\.fr \(/.test(a.text)));
  assert.ok(actions.some((a) => /Annuaires dans le top 5 : pagesjaunes\.fr/.test(a.text)));
  // Une ligne lisible par action (titre + écart mesuré + bouton), les recherches Google regroupées en une seule.
  const google = actions.filter((a) => a.area === "Google" && a.cta?.task === "page-optimizer");
  assert.equal(google.length, 1);
  assert.ok(google[0].title.length < 60 && google[0].gain.length < 90);
  assert.equal(actions.find((a) => /Annuaires/.test(a.text)).cta.task, "local-citations");
  assert.ok(actions.find((a) => /Annuaires/.test(a.text)).cta.confirm);
  for (const a of actions) assert.ok(a.title && a.gain, a.text);
});

test("Google Maps : classement des fiches par points dans le top 3, client placé à son rang", () => {
  // Grille 3×3 : rival 0 dans le top 3 partout, rival 1 sur 2 points, client 1er sur 3 points et top 3 sur 4.
  const grid = { version: 1, keyword: "couvreur", checkedAt: "2026-12-14T09:00:00Z", size: 3, spacingKm: 1.5, depth: 20, center: { lat: 45, lng: 4, origin: "listing" },
    cells: [1, 1, 1, 2, null, null, 5, 8, null], failed: [8], found: 6, top3: 4, average: 3,
    rivals: [{ name: "Hospice", domain: null, rating: 4.6, reviews: 12, lat: null, lng: null }, { name: "Carrere", domain: "c.fr", rating: 5, reviews: 1, lat: null, lng: null }],
    podium: [[0], [0], [0], [0], [0, 1], [0, 1], [0], [0], [0]] };
  const view = m.mapsOf({ grids: [grid], competition: { version: 1, source: "dataforseo-maps", keyword: "couvreur", checkedAt: "2026-12-14T09:15:00Z", depth: 20, rank: 3, client: { name: "Jrenov", rating: 5, reviews: 13 }, competitors: [], medianRating: null, medianReviews: null,
    leaders: [{ rank: 1, name: "Hospice", domain: null, rating: 4.6, reviews: 12, client: false }, { rank: 3, name: "Jrenov", domain: null, rating: 5, reviews: 13, client: true }] }, clientName: "Jrenov" });
  const k = view.keywords[0];
  assert.equal(k.measured, 8);
  assert.deepEqual(plain(k.ranking.map((e) => [e.name, e.top3])), [["Hospice", 8], ["Jrenov", 4], ["Carrere", 2]]);
  assert.equal(k.clientPlace, 2);
  assert.equal(k.client.first, 3);
  assert.equal(k.client.reviews, 13);
  assert.deepEqual(plain(k.ahead.map((e) => e.name)), ["Hospice"]);
  assert.equal(view.search.rank, 3);
  assert.equal(view.search.complete, true);
});

test("Google Ads : annonceurs classés par points, client inséré ; présence par recherche", () => {
  const map = { version: 1, postedAt: "x", collectedAt: "2026-12-09T12:45:00Z", center: { lat: 45, lng: 4, origin: "listing" }, size: 5, spacingKm: 6, device: "desktop", clientDomain: "jrenov.com",
    keywords: [{ keyword: "couvreur", cells: [], measured: 25, withAds: 5, client: 3, competitorsOnly: 2 }],
    advertisers: [{ domain: "mellard-couverture.fr", title: null, description: null, points: 5, keywords: ["couvreur"] }, { domain: "mn-couverture.fr", title: null, description: null, points: 2, keywords: [] }],
    totals: { measured: 72, withAds: 11, client: 5, competitorsOnly: 6 } };
  const ranks = { version: 1, checkedAt: "2026-12-09T14:30:00Z", postedAt: "x", clientDomain: "jrenov.com", competitors: [], auction: { status: "denied", periodStart: null, periodEnd: null, rows: [] }, gaps: [], searches: 1,
    keywords: [{ keyword: "couvreur meyzieu", measured: true, client: null, competitors: [], top3: [], ads: [{ domain: "naveri.fr", title: "N" }, { domain: "jrenov.com", title: "J" }] }] };
  const view = m.adsOf({ weeks: [{ start: "2026-12-09", end: "2026-12-15", cost: 409.27, clicks: 80, conversions: 0, impressions: 3655 }], map, ranks, clientName: "Jrenov", clientDomain: "jrenov.com" });
  assert.deepEqual(plain(view.map.ranking.map((a) => [a.client ? "client" : a.domain, a.points])), [["mellard-couverture.fr", 5], ["client", 5], ["mn-couverture.fr", 2]]);
  assert.equal(view.map.clientPlace, 2);
  assert.equal(view.searches.rows[0].clientPosition, 2);
  assert.equal(view.own.cost, 409.27);
  // Fenêtres glissantes enregistrées chaque jour : jamais additionnées deux fois.
  const rolling = m.adsOf({ weeks: [
    { start: "2026-12-09", end: "2026-12-15", cost: 100, clicks: 1, conversions: 0, impressions: 1 },
    { start: "2026-12-08", end: "2026-12-14", cost: 90, clicks: 1, conversions: 0, impressions: 1 },
    { start: "2026-12-02", end: "2026-12-08", cost: 50, clicks: 1, conversions: 1, impressions: 1 },
    { start: "2026-12-01", end: "2026-12-07", cost: 40, clicks: 1, conversions: 0, impressions: 1 },
  ], map: null, ranks: null, clientName: "Jrenov", clientDomain: null });
  assert.equal(rolling.own.cost, 150);
  assert.equal(rolling.own.weeks, 2);
  assert.equal(rolling.own.from, "2026-12-02");
  const actions = m.actionsOf({ clientId: "c", clientName: "Jrenov", contacts: m.contactsOf({ gbp: null, gbpState: "no_listing", ads: null, leads: null, hasAds: false }), organic: null, maps: { keywords: [], search: null, clientReviews: null, clientRating: null }, ads: view, lsa: { rows: [], read: false, ranking: [], checkedAt: null }, hasLsaCampaign: false });
  assert.ok(actions.some((a) => a.area === "Google Ads" && /6 des 72 points/.test(a.text)));
  assert.ok(actions.some((a) => /409 € dépensés/.test(a.text)));
  assert.equal(actions.find((a) => /409 € dépensés/.test(a.text)).cta.task, "conversion-tracking");
  assert.ok(actions.every((a) => a.title && a.gain && a.cta));
});

test("Local Services : concurrents du bloc classés par recherches ; ancien relevé = non lu", () => {
  const base = { version: 1, checkedAt: "2026-12-16T14:30:00Z", postedAt: "x", clientDomain: "jrenov.com", competitors: [], auction: { status: "denied", periodStart: null, periodEnd: null, rows: [] }, gaps: [], searches: 2 };
  assert.equal(m.lsaOf({ ...base, keywords: [{ keyword: "a", measured: true, client: null, competitors: [], top3: [], ads: [] }] }, { name: "Jrenov", domain: "jrenov.com" }).read, false);
  const view = m.lsaOf({ ...base, keywords: [
    { keyword: "a", measured: true, client: null, competitors: [], top3: [], ads: [], lsa: [{ name: "Toit Pro", domain: null, rating: 4.9, reviews: 40 }, { name: "Jrenov", domain: null, rating: 5, reviews: 13 }] },
    { keyword: "b", measured: true, client: null, competitors: [], top3: [], ads: [], lsa: [{ name: "Toit Pro", domain: null, rating: 4.9, reviews: 40 }] },
    { keyword: "c", measured: true, client: null, competitors: [], top3: [], ads: [], lsa: null },
  ] }, { name: "Jrenov", domain: "jrenov.com" });
  assert.equal(view.read, true);
  assert.deepEqual(plain(view.ranking.map((r) => [r.name, r.searches, r.client])), [["Toit Pro", 2, false], ["Jrenov", 1, true]]);
});

test("appels Google Ads : bouton des annonces, numéro du site sans doubler AD_CALL, leads Local Services par type", () => {
  assert.equal(calls.readAdCalls([{ metrics: { phoneCalls: "7" } }]), 7);
  assert.equal(calls.readAdCalls([{ metrics: {} }]), 0);
  assert.equal(calls.readAdCalls([]), 0);
  assert.equal(calls.readAdCalls([{ customer: {} }]), 0, "ligne reçue sans indicateur = 0 appel");
  assert.equal(calls.readSiteCalls([
    { conversionAction: { type: "AD_CALL", category: "PHONE_CALL_LEAD", name: "Appels depuis annonces" }, metrics: { allConversions: 9 } },
    { conversionAction: { type: "WEBPAGE", category: "PHONE_CALL_LEAD", name: "Clic tel" }, metrics: { allConversions: 2 } },
    { conversionAction: { type: "WEBPAGE", category: "SUBMIT_LEAD_FORM", name: "Formulaire devis" }, metrics: { allConversions: 4 } },
    { conversionAction: { type: "WEBPAGE", category: "DEFAULT", name: "Clic sur le téléphone" }, metrics: { allConversions: 1 } },
    { conversionAction: { type: "UPLOAD_CLICKS", category: "QUALIFIED_LEAD", name: "Appel qualifié importé" }, metrics: { allConversions: 3 } },
  ]), 3);
  const lsa = calls.readLsaLeads([{ localServicesLead: { leadType: "PHONE_CALL", leadCharged: true } }, { localServicesLead: { leadType: "MESSAGE", leadCharged: false } }, { localServicesLead: { leadType: "PHONE_CALL" } }]);
  assert.deepEqual(plain(lsa), { available: true, total: 3, calls: 2, messages: 1, bookings: 0, charged: 1 });
});

test("onglet Concurrence branché sur la fiche client", () => {
  const page = readFileSync(new URL("../app/(cockpit)/clients/[id]/page.tsx", import.meta.url), "utf8");
  assert.match(page, /tab === "competition"/);
  assert.match(page, /loadClientCompetition\(client\)/);
});

test("actions Google Maps : une action pour la carte (tous mots-clés), une pour l'écart d'avis", () => {
  const kw = (keyword, top3) => ({ keyword, measured: 49, clientPlace: 2, client: { top3, first: 2, share: 22 }, ahead: [{ name: "Matray", top3: 15, first: 7, reviews: 19 }] });
  const actions = m.actionsOf({ clientId: "c", clientName: "Jrenov", contacts: m.contactsOf({ gbp: null, gbpState: "no_listing", ads: null, leads: null, hasAds: false }), organic: null,
    maps: { keywords: [kw("couvreur", 11), kw("couvreur meyzieu", 11)], search: null, clientReviews: 13, clientRating: 5 },
    ads: { own: null, map: null, searches: null, auction: null }, lsa: { rows: [], read: false, ranking: [], checkedAt: null }, hasLsaCampaign: false });
  const maps = actions.filter((a) => a.area === "Google Maps");
  assert.equal(maps.length, 2);
  assert.match(maps[0].gain, /11\/49 points.*15 pour Matray/);
  assert.match(maps[0].text, /couvreur meyzieu/);
  assert.equal(maps[0].priority, "haute");
  assert.match(maps[1].gain, /13 avis contre 19 pour Matray/);
});
