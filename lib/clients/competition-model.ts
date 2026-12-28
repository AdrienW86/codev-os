// Onglet « Concurrence » d'une fiche client : où se situe le client face à ses concurrents, partout où un prospect le
// cherche (Google naturel, Google Maps, annonces Google Ads, annonces Local Services) et combien de contacts il reçoit
// (appels de tous les canaux et formulaires). Module PUR : aucune base, aucun réseau, imports de types seulement.
// Règle de l'agence : rien n'est inventé. Une source non relevée est dite « non relevée » avec sa raison, jamais 0 ;
// un classement ne reprend que des entreprises réellement vues dans les relevés datés.
import type { RanksReport, LsaHit, AuctionInsights } from "@/lib/competitor-ranks/model";
import type { GeogridSnapshot } from "@/lib/local-geogrid/model";
import type { CompetitionSnapshot } from "@/lib/local-competition/model";
import type { AdsMapReport } from "@/lib/ads-map/model";
import type { AdsCallSignals, AdsPeriod } from "@/lib/integrations/google-ads/types";

const norm = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const host = (value: string) => value.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
export const sameDomain = (a: string | null | undefined, b: string | null | undefined) => {
  if (!a || !b) return false;
  const x = host(a), y = host(b);
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
};
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null);
const place = (rank: number) => `${rank}${rank === 1 ? "re" : "e"}`;

// ── Annuaires ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Sites qui listent des artisans sans en être un : ils occupent souvent le haut de Google. On ne les « dépasse » pas
// avec une page, on s'y inscrit. Liste fermée, élargie au besoin.
const DIRECTORIES = [
  "pagesjaunes.fr", "mappy.com", "bottin.fr", "travaux.com", "trustup.fr", "starofservice.com", "facebook.com", "instagram.com", "annuaire-pro-btp.fr",
  "telephone.city", "proximeo.com", "obat.fr", "habitatpresto.com", "houzz.fr", "yelp.fr", "societe.com", "infobel.com", "118712.fr", "cylex-france.fr",
  "justacote.com", "hellopro.fr", "linkedin.com", "youtube.com", "leboncoin.fr", "kompass.com", "pappers.fr", "manageo.fr", "verif.com", "ootravaux.fr",
  "quotatis.fr", "123devis.com", "batiweb.com", "artisans-du-batiment.com", "lesbonsartisans.fr", "allovoisins.com", "nextdoor.fr", "wikipedia.org",
  "tripadvisor.fr", "europages.fr", "chaque-artisan.fr", "page-pro.fr", "annuaire-mairie.fr", "artisan-chantier.fr",
];
export const isDirectory = (domain: string) => DIRECTORIES.some((d) => sameDomain(domain, d));

// ── Appels et demandes ────────────────────────────────────────────────────────────────────────────────────────────
export type ContactSource = {
  key: "gbp" | "ads" | "site" | "lsa" | "forms";
  label: string;
  /** null = non relevé (voir detail) ; jamais un zéro inventé. */
  value: number | null;
  detail: string;
};
export type ContactsView = { sources: ContactSource[]; calls: number | null; total: number | null; measured: number; missing: string[] };

export type GbpCallsInput = { periodStart: string; periodEnd: string; calls: number | null; previousCalls: number | null } | null;
export type AdsCallsInput = { ok: true; period: AdsPeriod; signals: AdsCallSignals } | { ok: false; message: string } | null;
export type LeadsInput = { form: number; other: number; since: string } | null;

const range = (start: string, end: string) => `du ${start.slice(8, 10)}/${start.slice(5, 7)} au ${end.slice(8, 10)}/${end.slice(5, 7)}`;

export function contactsOf(input: { gbp: GbpCallsInput; gbpState: "ok" | "no_listing" | "no_metrics"; ads: AdsCallsInput; leads: LeadsInput; hasAds: boolean }): ContactsView {
  const sources: ContactSource[] = [];
  const g = input.gbp;
  sources.push({
    key: "gbp", label: "Fiche Google (bouton Appeler)",
    value: input.gbpState === "ok" && g ? g.calls : null,
    detail: input.gbpState === "no_listing" ? "Aucune fiche Google reliée à ce client."
      : input.gbpState === "no_metrics" || !g || g.calls === null ? "Google ne renvoie pas les statistiques de la fiche (API « Business Profile Performance » à activer)."
      : `${range(g.periodStart, g.periodEnd)}${g.previousCalls !== null ? ` · ${g.previousCalls} les 28 jours d’avant` : ""}`,
  });
  const a = input.ads;
  const adsDetail = (fallback: string) => (!input.hasAds ? "Pas de compte Google Ads relié." : a && !a.ok ? a.message : fallback);
  const period = a && a.ok ? range(a.period.start, a.period.end) : "";
  sources.push({ key: "ads", label: "Annonces Google Ads (bouton Appeler)", value: a && a.ok ? a.signals.adCalls : null, detail: a && a.ok ? (a.signals.adCalls === null ? "Indicateur non renvoyé par Google Ads." : period) : adsDetail("Non relevé.") });
  sources.push({ key: "site", label: "Clics sur le numéro du site (après une annonce)", value: a && a.ok ? a.signals.siteCalls : null, detail: a && a.ok ? (a.signals.siteCalls === null ? "Conversions illisibles." : `${period} · conversions « appel » comptées par Google Ads`) : adsDetail("Non relevé.") });
  const lsa = a && a.ok ? a.signals.lsa : null;
  sources.push({
    key: "lsa", label: "Annonces Local Services (appels et messages)",
    // Tous les contacts Local Services (appels, messages, réservations) ; seuls les appels comptent comme appels.
    value: lsa && lsa.available ? lsa.total : null,
    detail: !input.hasAds ? "Pas de compte Google Ads relié." : a && !a.ok ? a.message
      : lsa === null ? "Aucune campagne Local Services sur le compte Google Ads."
      : lsa.available ? `${period} · ${lsa.calls} appel(s)${lsa.messages ? ` · ${lsa.messages} message(s)` : ""}${lsa.bookings ? ` · ${lsa.bookings} réservation(s)` : ""}${lsa.charged !== null ? ` · ${lsa.charged} facturé(s)` : ""}` : lsa.reason,
  });
  const leads = input.leads;
  sources.push({ key: "forms", label: "Formulaires et e-mails reçus", value: leads ? leads.form + leads.other : null, detail: leads ? `depuis le ${leads.since.slice(8, 10)}/${leads.since.slice(5, 7)}${leads.other ? ` · dont ${leads.other} par e-mail ou saisie` : ""} · hors indésirables` : "Demandes de devis illisibles." });
  const measured = sources.filter((s) => s.value !== null);
  const callOf = (s: ContactSource) => (s.key === "lsa" ? (lsa && lsa.available ? lsa.calls : null) : s.key === "forms" ? null : s.value);
  const callValues = sources.map(callOf).filter((v): v is number => v !== null);
  const sum = (rows: ContactSource[]) => Math.round(rows.reduce((t, s) => t + (s.value ?? 0), 0) * 10) / 10;
  return {
    sources, measured: measured.length,
    calls: callValues.length ? Math.round(callValues.reduce((a, b) => a + b, 0) * 10) / 10 : null, total: measured.length ? sum(measured) : null,
    // Une source sans compte (pas de Local Services, pas de Google Ads) n'est pas un manque : seules les sources attendues comptent.
    missing: sources.filter((s) => s.value === null && !(s.key === "lsa" && input.hasAds && lsa === null) && !(!input.hasAds && (s.key === "ads" || s.key === "site" || s.key === "lsa"))).map((s) => s.label),
  };
}

// ── Google naturel ────────────────────────────────────────────────────────────────────────────────────────────────
export type OrganicEntry = { rank: number; domain: string; title: string | null; client: boolean; directory: boolean };
export type OrganicRow = {
  keyword: string; measured: boolean;
  clientRank: number | null; before: number | null;
  /** Sites devant le client (tous les 10 premiers s'il n'y est pas). */
  ahead: OrganicEntry[];
  top10: OrganicEntry[];
  /** false : relevé antérieur, seul le top 3 était gardé. */
  complete: boolean;
  aiOverview: { present: boolean; cited: boolean } | null;
};
export type OrganicView = { checkedAt: string; clientDomain: string | null; localized: boolean | null; rows: OrganicRow[]; inTop10: number; inTop3: number; measured: number } | null;

export function organicOf(report: RanksReport | null): OrganicView {
  if (!report) return null;
  const domain = report.clientDomain;
  const rows: OrganicRow[] = report.keywords.map((row) => {
    const rank = row.client?.rank ?? null;
    const base = row.top10 ?? row.top3.map((item) => ({ ...item, title: null }));
    const list = base.map((item) => ({ rank: item.rank, domain: item.domain, title: item.title ?? null, client: sameDomain(item.domain, domain), directory: isDirectory(item.domain) }));
    // Ancien relevé (top 3) : le client et les concurrents suivis relevés plus bas complètent la liste.
    if (!row.top10) {
      if (rank && rank <= 10 && domain && !list.some((item) => item.client)) list.push({ rank, domain, title: null, client: true, directory: false });
      for (const c of row.competitors) if (c.rank && c.rank <= 10 && !list.some((item) => item.domain === c.domain)) list.push({ rank: c.rank, domain: c.domain, title: null, client: false, directory: isDirectory(c.domain) });
      list.sort((a, b) => a.rank - b.rank);
    }
    return {
      keyword: row.keyword, measured: row.measured, clientRank: rank, before: row.client?.before ?? null,
      ahead: list.filter((item) => !item.client && (rank === null || item.rank < rank)), top10: list, complete: Boolean(row.top10),
      aiOverview: row.aiOverview ?? null,
    };
  });
  const measured = rows.filter((row) => row.measured);
  return {
    checkedAt: report.checkedAt, clientDomain: domain, localized: typeof report.localized === "boolean" ? report.localized : null, rows,
    measured: measured.length, inTop10: measured.filter((row) => row.clientRank !== null && row.clientRank <= 10).length, inTop3: measured.filter((row) => row.clientRank !== null && row.clientRank <= 3).length,
  };
}

// ── Google Maps ───────────────────────────────────────────────────────────────────────────────────────────────────
export type MapsEntry = { name: string; domain: string | null; rating: number | null; reviews: number | null; top3: number; first: number; share: number | null; client: boolean };
export type MapsKeyword = {
  keyword: string; checkedAt: string; measured: number;
  /** Classement des 10 fiches les plus visibles sur la zone : points où la fiche est dans le top 3 de Google Maps. */
  ranking: MapsEntry[];
  /** Place du client dans ce classement (null : hors des 10 premiers ou jamais dans un top 3). */
  clientPlace: number | null;
  client: MapsEntry;
  /** Fiches classées devant le client, avec leur nombre d'avis. */
  ahead: MapsEntry[];
  complete: boolean;
};
export type MapsSearch = { keyword: string; checkedAt: string; rank: number | null; depth: number; leaders: { rank: number; name: string; domain: string | null; rating: number | null; reviews: number | null; client: boolean }[]; complete: boolean };
export type MapsView = { keywords: MapsKeyword[]; search: MapsSearch | null; clientReviews: number | null; clientRating: number | null };

export function mapsOf(input: { grids: readonly GeogridSnapshot[]; competition: CompetitionSnapshot | null; clientName: string }): MapsView {
  const comp = input.competition;
  const clientReviews = comp?.client?.reviews ?? null, clientRating = comp?.client?.rating ?? null;
  const keywords = input.grids.map((grid): MapsKeyword => {
    const failed = new Set(grid.failed);
    const measured = grid.cells.length - grid.failed.length;
    const rivals = grid.rivals && grid.podium ? grid.rivals.map((rival, i) => ({
      name: rival.name, domain: rival.domain, rating: rival.rating, reviews: rival.reviews,
      top3: grid.podium!.filter((cell, p) => !failed.has(p) && cell.includes(i)).length, first: grid.podium!.filter((cell, p) => !failed.has(p) && cell[0] === i).length, share: null as number | null, client: false,
    })) : [];
    const client: MapsEntry = {
      name: input.clientName, domain: null, rating: clientRating, reviews: clientReviews,
      top3: grid.cells.filter((rank, p) => !failed.has(p) && rank !== null && rank <= 3).length, first: grid.cells.filter((rank, p) => !failed.has(p) && rank === 1).length, share: null, client: true,
    };
    const all = [...rivals, client].map((entry) => ({ ...entry, share: pct(entry.top3, measured) }))
    // À égalité, le concurrent passe devant le client (lecture prudente).
      .sort((a, b) => b.top3 - a.top3 || b.first - a.first || Number(a.client) - Number(b.client) || (b.reviews ?? 0) - (a.reviews ?? 0));
    const index = all.findIndex((entry) => entry.client);
    const clientEntry = all[index];
    const placeOf = clientEntry.top3 > 0 && index < 10 ? index + 1 : null;
    const ranking = all.slice(0, 10).filter((entry) => entry.top3 > 0 || entry.client);
    return {
      keyword: grid.keyword, checkedAt: grid.checkedAt, measured, ranking, clientPlace: placeOf, client: clientEntry,
      ahead: all.slice(0, index).filter((entry) => entry.top3 > clientEntry.top3 || (entry.top3 === clientEntry.top3 && entry.first > clientEntry.first)), complete: Boolean(grid.rivals && grid.podium),
    };
  });
  let search: MapsSearch | null = null;
  if (comp) {
    const leaders = comp.leaders ?? [...comp.competitors.map((row) => ({ rank: row.rank, name: row.name, domain: row.domain, rating: row.rating, reviews: row.reviews, client: false })),
      ...(comp.rank && comp.client ? [{ rank: comp.rank, name: comp.client.name, domain: null, rating: comp.client.rating, reviews: comp.client.reviews, client: true }] : [])]
      .filter((row) => row.rank >= 1 && row.rank <= 10).sort((a, b) => a.rank - b.rank);
    search = { keyword: comp.keyword, checkedAt: comp.checkedAt, rank: comp.rank, depth: comp.depth, leaders, complete: Boolean(comp.leaders) };
  }
  return { keywords, search, clientReviews, clientRating };
}

// ── Annonces Google Ads ───────────────────────────────────────────────────────────────────────────────────────────
export type AdsAdvertiser = { domain: string; title: string | null; points: number; share: number | null; keywords: string[]; client: boolean };
export type AdsSearchRow = { keyword: string; advertisers: { domain: string; title: string | null; client: boolean }[]; clientShown: boolean; clientPosition: number | null };
export type AdsWeekInput = { cost: number | null; clicks: number | null; conversions: number | null; impressions: number | null; start: string; end: string };
export type AdsView = {
  own: { cost: number | null; clicks: number | null; conversions: number | null; impressions: number | null; from: string; to: string; weeks: number } | null;
  map: { collectedAt: string; measured: number; clientPoints: number; competitorsOnly: number; withAds: number; ranking: AdsAdvertiser[]; clientPlace: number | null; keywords: string[] } | null;
  searches: { checkedAt: string; rows: AdsSearchRow[]; localized: boolean | null } | null;
  auction: AuctionInsights | null;
};

export function adsOf(input: { weeks: readonly AdsWeekInput[]; map: AdsMapReport | null; ranks: RanksReport | null; clientName: string; clientDomain: string | null }): AdsView {
  // Les bilans hebdomadaires sont des fenêtres glissantes de 7 jours enregistrées chaque jour : on garde des semaines
  // qui ne se chevauchent pas (la plus récente, puis celle qui finit avant son début…), 4 au plus, pour ne rien compter deux fois.
  const weeks: AdsWeekInput[] = [];
  for (const week of [...input.weeks].sort((a, b) => b.start.localeCompare(a.start))) {
    if (weeks.length >= 4) break;
    if (!weeks.length || week.end < weeks[weeks.length - 1].start) weeks.push(week);
  }
  weeks.reverse();
  const add = (key: "cost" | "clicks" | "conversions" | "impressions") => { const values = weeks.map((w) => w[key]).filter((v): v is number => v !== null); return values.length ? Math.round(values.reduce((a, b) => a + b, 0) * 100) / 100 : null; };
  const own = weeks.length ? { cost: add("cost"), clicks: add("clicks"), conversions: add("conversions"), impressions: add("impressions"), from: weeks[0].start, to: weeks.at(-1)!.end, weeks: weeks.length } : null;
  let map: AdsView["map"] = null;
  if (input.map) {
    const m = input.map;
    const all: AdsAdvertiser[] = [...m.advertisers.map((a) => ({ domain: a.domain, title: a.title, points: a.points, share: pct(a.points, m.totals.measured), keywords: a.keywords, client: false })),
      { domain: m.clientDomain ?? input.clientName, title: input.clientName, points: m.totals.client, share: pct(m.totals.client, m.totals.measured), keywords: m.keywords.filter((k) => k.client > 0).map((k) => k.keyword), client: true }]
      .sort((a, b) => b.points - a.points || Number(a.client) - Number(b.client));
    const index = all.findIndex((a) => a.client);
    map = { collectedAt: m.collectedAt, measured: m.totals.measured, clientPoints: m.totals.client, competitorsOnly: m.totals.competitorsOnly, withAds: m.totals.withAds,
      ranking: all.slice(0, 10).filter((a) => a.points > 0 || a.client), clientPlace: all[index].points > 0 && index < 10 ? index + 1 : null, keywords: m.keywords.map((k) => k.keyword) };
  }
  const r = input.ranks;
  const searches = r ? {
    checkedAt: r.checkedAt, localized: typeof r.localized === "boolean" ? r.localized : null,
    rows: r.keywords.filter((row) => row.measured).map((row) => {
      const position = row.ads.findIndex((ad) => sameDomain(ad.domain, input.clientDomain ?? r.clientDomain));
      return { keyword: row.keyword, advertisers: row.ads.map((ad) => ({ domain: ad.domain, title: ad.title, client: sameDomain(ad.domain, input.clientDomain ?? r.clientDomain) })), clientShown: position >= 0, clientPosition: position >= 0 ? position + 1 : null };
    }),
  } : null;
  return { own, map, searches, auction: r ? r.auction : null };
}

// ── Annonces Local Services ───────────────────────────────────────────────────────────────────────────────────────
export type LsaView = {
  /** Recherches relevées avec lecture du bloc Local Services (relevés récents seulement). */
  rows: { keyword: string; businesses: (LsaHit & { client: boolean })[] }[];
  read: boolean;
  ranking: { name: string; domain: string | null; searches: number; best: number; rating: number | null; reviews: number | null; client: boolean }[];
  checkedAt: string | null;
};
export function lsaOf(ranks: RanksReport | null, client: { name: string; domain: string | null }): LsaView {
  if (!ranks) return { rows: [], read: false, ranking: [], checkedAt: null };
  const own = (hit: LsaHit) => sameDomain(hit.domain, client.domain ?? ranks.clientDomain) || (norm(client.name).length > 2 && norm(hit.name).includes(norm(client.name)));
  const readRows = ranks.keywords.filter((row) => row.measured && row.lsa !== undefined);
  const rows = readRows.map((row) => ({ keyword: row.keyword, businesses: (row.lsa ?? []).map((hit) => ({ ...hit, client: own(hit) })) }));
  const byName = new Map<string, LsaView["ranking"][number]>();
  for (const row of rows) row.businesses.forEach((hit, i) => {
    const key = hit.domain ?? norm(hit.name);
    const entry = byName.get(key) ?? { name: hit.name, domain: hit.domain, searches: 0, best: i + 1, rating: hit.rating, reviews: hit.reviews, client: hit.client };
    entry.searches++; entry.best = Math.min(entry.best, i + 1);
    byName.set(key, entry);
  });
  return { rows, read: readRows.length > 0, ranking: [...byName.values()].sort((a, b) => b.searches - a.searches || a.best - b.best).slice(0, 10), checkedAt: ranks.checkedAt };
}

// ── Actions ───────────────────────────────────────────────────────────────────────────────────────────────────────
// Chaque action se lit en une ligne (titre + gain attendu) avec un bouton ; le raisonnement complet reste dans `text`,
// affiché replié. Les recherches Google et les mots-clés Maps sont regroupés en une action chacun (2026-12-16).
export type CompetitionCta = { kind: "launch"; task: string; label: string; confirm?: string } | { kind: "link"; href: string; label: string };
export type CompetitionAction = {
  area: "Appels" | "Google" | "Google Maps" | "Google Ads" | "Local Services" | "Site"; priority: "haute" | "moyenne";
  /** Ce qu'il faut faire, en quelques mots. */
  title: string;
  /** Pourquoi : l'écart mesuré, en une ligne. */
  gain: string;
  /** Détail complet (concurrents, chiffres, méthode). */
  text: string;
  cta?: CompetitionCta;
  /** Lien de lecture vers l'écran concerné (conservé pour compatibilité). */
  href?: string;
};

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

export function actionsOf(input: { clientId: string; clientName: string; contacts: ContactsView; organic: OrganicView; maps: MapsView; ads: AdsView; lsa: LsaView; hasLsaCampaign: boolean }): CompetitionAction[] {
  const out: CompetitionAction[] = [];
  const name = input.clientName;
  const base = `/clients/${input.clientId}`;
  // Appels : une source attendue non mesurée fausse le total.
  const gbp = input.contacts.sources.find((s) => s.key === "gbp");
  if (gbp && gbp.value === null && /API/.test(gbp.detail)) out.push({ area: "Appels", priority: "haute", title: "Compter les appels de la fiche Google",
    gain: "Sans eux, le total des contacts est incomplet.",
    text: "Les appels reçus via la fiche Google ne sont pas comptés : activer l’API « Business Profile Performance » dans Google Cloud (projet de l’agence) pour les voir ici." });
  // Google naturel : une seule action pour toutes les recherches où des artisans sont devant.
  const o = input.organic;
  if (o) {
    const behind = o.rows.filter((r) => r.measured && (r.clientRank === null || r.clientRank > 3))
      .map((row) => ({ row, pros: row.ahead.filter((e) => !e.directory).slice(0, 3) }))
      .filter((x) => x.pros.length);
    if (behind.length) {
      const out10 = behind.filter((x) => x.row.clientRank === null || x.row.clientRank > 10).length;
      out.push({ area: "Google", priority: out10 ? "haute" : "moyenne",
        title: behind.length > 1 ? `Créer ou renforcer une page pour ${behind.length} recherches` : `Créer ou renforcer la page « ${behind[0].row.keyword} »`,
        gain: out10 ? `${name} est hors du top 10 sur ${plural(out10, "recherche suivie", "recherches suivies")}.` : `${name} est entre la 4e et la 10e place : la 1re page est à portée.`,
        text: behind.map(({ row, pros }) => `« ${row.keyword} » : ${row.clientRank ? `${name} est ${place(row.clientRank)}` : `${name} n’est pas dans les 20 premiers`}, ${pros.map((e) => `${e.domain} (${place(e.rank)})`).join(", ")} ${pros.length > 1 ? "sont" : "est"} devant.`).join("\n")
          + "\nUne page dédiée par recherche (titre, contenu local, liens internes), via l’Agent Optimisation des pages.",
        cta: { kind: "launch", task: "page-optimizer", label: "Lancer l’optimisation" }, href: `${base}?tab=health` });
    }
    const directories = [...new Set(o.rows.flatMap((r) => r.top10.filter((e) => e.directory && e.rank <= 5).map((e) => e.domain)))].slice(0, 5);
    if (directories.length) out.push({ area: "Google", priority: "moyenne", title: "Compléter les fiches annuaires",
      gain: `${plural(directories.length, "annuaire", "annuaires")} dans le top 5 : une place gagnée sans ${directories.length > 1 ? "les" : "le"} dépasser.`,
      text: `Annuaires dans le top 5 : ${directories.join(", ")}. Vérifier que ${name} y a une fiche complète (avis, photos, lien vers le site) : c’est une place gagnée sans dépasser l’annuaire.`,
      cta: { kind: "launch", task: "local-citations", label: "Vérifier les annuaires", confirm: "6 recherches DataForSEO facturées (quelques centimes). Lancer ?" } });
  }
  // Google Maps : une action pour la présence sur la carte, une pour l'écart d'avis.
  const mapRows = input.maps.keywords.filter((k) => k.ahead[0]);
  if (mapRows.length) {
    const main = mapRows[0];
    const leader = main.ahead[0];
    out.push({ area: "Google Maps", priority: mapRows.some((k) => k.clientPlace === null || k.client.share === null || k.client.share < 30) ? "haute" : "moyenne",
      title: "Publier sur la fiche Google en citant les communes manquantes",
      gain: `« ${main.keyword} » : top 3 sur ${main.client.top3}/${main.measured} points, contre ${leader.top3} pour ${leader.name}.`,
      text: mapRows.map((k) => `« ${k.keyword} » : ${k.ahead[0].name} est dans le top 3 sur ${k.ahead[0].top3} points (1er sur ${k.ahead[0].first}), ${name} sur ${k.client.top3} (1er sur ${k.client.first}), sur ${k.measured} points relevés.`).join("\n")
        + `\nPublier sur la fiche Google en citant les communes où ${name} n’apparaît pas.`,
      cta: { kind: "link", href: `/analytics?source=local&client=${input.clientId}#carte-concurrents`, label: "Voir la carte" } });
    const reviewsLeader = mapRows.map((k) => k.ahead[0]).find((l) => l.reviews !== null && input.maps.clientReviews !== null && l.reviews > input.maps.clientReviews);
    if (reviewsLeader) out.push({ area: "Google Maps", priority: "moyenne", title: "Demander un avis à chaque chantier terminé",
      gain: `${input.maps.clientReviews} avis contre ${reviewsLeader.reviews} pour ${reviewsLeader.name}.`,
      text: `${reviewsLeader.name} a ${reviewsLeader.reviews} avis contre ${input.maps.clientReviews} : demander un avis à chaque chantier terminé.`,
      cta: { kind: "link", href: `/avis?client=${input.clientId}`, label: "Avis Google" } });
  }
  // Google Ads : zones où seuls les concurrents s'affichent.
  const map = input.ads.map;
  if (map && map.competitorsOnly > 0) out.push({ area: "Google Ads", priority: map.clientPoints === 0 ? "haute" : "moyenne", title: "Revoir zone, budget et enchères des annonces",
    gain: `Seuls des concurrents s’affichent sur ${map.competitorsOnly}/${map.measured} points.`,
    text: `Sur ${map.competitorsOnly} des ${map.measured} points relevés, seuls des concurrents s’affichent en annonce${map.ranking[0] && !map.ranking[0].client ? ` (le plus présent : ${map.ranking[0].domain}, ${map.ranking[0].points} points)` : ""}. Vérifier zone de ciblage, budget et enchères des campagnes (proposition à valider).`,
    cta: { kind: "link", href: `${base}?tab=ads`, label: "Ouvrir les campagnes" }, href: `${base}?tab=ads` });
  const own = input.ads.own;
  if (own && (own.cost ?? 0) > 0 && (own.conversions ?? 0) === 0) out.push({ area: "Google Ads", priority: "haute", title: "Faire compter les appels et formulaires dans Google Ads",
    gain: `${Math.round(own.cost ?? 0).toLocaleString("fr-FR")} € dépensés en ${own.weeks} semaine(s), 0 conversion comptée.`,
    text: `${Math.round(own.cost ?? 0).toLocaleString("fr-FR")} € dépensés en ${own.weeks} semaine(s) sans conversion comptée : vérifier le suivi des appels et formulaires avant d’ajuster les enchères.`,
    cta: { kind: "launch", task: "conversion-tracking", label: "Vérifier la mesure" }, href: `${base}?tab=ads` });
  // Local Services : concurrents présents dans le bloc, client absent.
  const lsaRivals = input.lsa.ranking.filter((r) => !r.client);
  if (lsaRivals.length && !input.lsa.ranking.some((r) => r.client)) out.push({ area: "Local Services", priority: input.hasLsaCampaign ? "moyenne" : "haute",
    title: input.hasLsaCampaign ? "Revoir la campagne Local Services" : "Ouvrir une campagne Local Services",
    gain: `${plural(lsaRivals.length, "concurrent affiché", "concurrents affichés")}, pas ${name}.`,
    text: `${lsaRivals.slice(0, 3).map((r) => r.name).join(", ")} ${lsaRivals.length > 1 ? "apparaissent" : "apparaît"} dans les annonces Local Services${input.hasLsaCampaign ? `, pas ${name} : vérifier budget, zone et horaires de la campagne Local Services.` : ` : ${name} n’a pas de campagne Local Services. Badge « Vérifié par Google » et campagne à ouvrir (vérifications au nom de l’entreprise).`}`,
    cta: { kind: "link", href: `${base}?tab=ads`, label: "Ouvrir la publicité" } });
  const rank = { haute: 0, moyenne: 1 } as const;
  return out.sort((a, b) => rank[a.priority] - rank[b.priority]).slice(0, 10);
}
