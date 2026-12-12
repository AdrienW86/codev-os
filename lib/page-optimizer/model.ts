// Agent Optimisation des pages : contrôle des balises qui comptent pour Google sur les pages qui reçoivent des
// impressions (Search Console) ou, à défaut, celles du sitemap. Règles PURES, sans import. Une page non lue n'est
// jamais déclarée conforme ; les règles Search Console ne concluent rien sans chiffres.

export type ParsedPage = {
  title: string | null; description: string | null; h1: string[]; canonical: string | null; noindex: boolean;
  words: number; images: number; imagesNoAlt: number; jsonLdTypes: string[]; text: string;
};
export type PageMetrics = { clicks: number; impressions: number; ctr: number; position: number; topQuery: string | null; topQueryImpressions: number };
export type PageInput = { url: string; parsed: ParsedPage | null; metrics: PageMetrics | null };
export type PageCode =
  | "noindex" | "canonical_other" | "title_missing" | "meta_missing" | "h1_missing" | "low_ctr"
  | "title_length" | "meta_length" | "title_duplicate" | "meta_duplicate" | "h1_multiple" | "thin_content" | "alt_missing" | "query_not_in_title" | "home_schema_missing";
export type PageFinding = { code: PageCode; severity: "high" | "medium" | "low"; title: string; detail: string; fix: string; urls: string[] };

export const PAGE_CODES: readonly PageCode[] = ["noindex", "canonical_other", "title_missing", "meta_missing", "h1_missing", "low_ctr", "title_length", "meta_length", "title_duplicate", "meta_duplicate", "h1_multiple", "thin_content", "alt_missing", "query_not_in_title", "home_schema_missing"];
/** Règles qui ont besoin des chiffres Search Console : jamais résolues sans eux. */
export const SEARCH_CONSOLE_CODES: ReadonlySet<PageCode> = new Set(["low_ctr", "query_not_in_title"]);
export const PAGE_INTERVAL_DAYS = 7;
export const PAGE_RETRY_HOURS = 24;
export const MAX_PAGES = 12;
export const MAX_AI_PAGES = 5;
const TITLE = { min: 25, max: 65 }, META = { min: 70, max: 160 };
/** CTR de référence par position (courbe publique moyenne, prudente) : sert seulement à repérer un écart du simple au double. */
const EXPECTED_CTR = [0, 0.28, 0.15, 0.1, 0.07, 0.05, 0.04, 0.03, 0.03, 0.025, 0.02];

const decode = (v: string) => v.replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const clean = (v: string) => decode(v.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const attr = (tag: string, name: string) => { const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i")); return m ? decode(m[2] ?? m[3] ?? "").trim() : null; };
const metaTag = (html: string, key: string, value: string) => [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]).find((tag) => (attr(tag, key) ?? "").toLowerCase() === value) ?? null;

export function parsePage(html: string): ParsedPage {
  const head = html.slice(0, 400_000);
  const titleMatch = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const description = metaTag(head, "name", "description");
  const robots = metaTag(head, "name", "robots");
  const canonicalTag = [...head.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((tag) => (attr(tag, "rel") ?? "").toLowerCase().split(/\s+/).includes("canonical"));
  const body = (head.match(/<body[\s\S]*$/i)?.[0] ?? head).replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ");
  const main = body.replace(/<(header|footer|nav)\b[\s\S]*?<\/\1>/gi, " ");
  const text = clean(main);
  const images = [...body.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const jsonLdTypes = [...head.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].flatMap((m) => [...m[1].matchAll(/"@type"\s*:\s*(\[[^\]]*\]|"[^"]+")/g)].flatMap((t) => t[1].match(/"([^"]+)"/g)?.map((s) => s.slice(1, -1)) ?? []));
  return {
    title: titleMatch ? clean(titleMatch[1]) || null : null,
    description: description ? attr(description, "content") || null : null,
    h1: [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => clean(m[1])).filter(Boolean),
    canonical: canonicalTag ? attr(canonicalTag, "href") : null,
    noindex: robots ? /noindex/i.test(attr(robots, "content") ?? "") : false,
    words: text ? text.split(" ").filter((w) => /[a-zà-ÿ0-9]/i.test(w)).length : 0,
    images: images.length, imagesNoAlt: images.filter((tag) => !(attr(tag, "alt") ?? "")).length,
    jsonLdTypes: [...new Set(jsonLdTypes)].slice(0, 20), text: text.slice(0, 1500),
  };
}

const normalize = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const STOP = new Set(["les", "des", "une", "pour", "sur", "dans", "avec", "aux", "par", "est", "pas", "qui", "que", "son", "ses", "the", "and", "prix", "tarif"]);
export const queryTokens = (q: string) => normalize(q).split(" ").filter((w) => w.length > 2 && !STOP.has(w));
const sameUrl = (a: string, b: string) => { try { const x = new URL(a), y = new URL(b); return x.hostname.replace(/^www\./, "") === y.hostname.replace(/^www\./, "") && x.pathname.replace(/\/+$/, "") === y.pathname.replace(/\/+$/, ""); } catch { return false; } };
export const pathOf = (url: string) => { try { return new URL(url).pathname || "/"; } catch { return url; } };
const list = (urls: string[]) => `${urls.slice(0, 5).map(pathOf).join(", ")}${urls.length > 5 ? ` et ${urls.length - 5} autre(s)` : ""}`;
export const expectedCtr = (position: number) => EXPECTED_CTR[Math.min(10, Math.max(1, Math.round(position)))];

export function lowCtr(m: PageMetrics | null) {
  return Boolean(m && m.impressions >= 200 && m.position <= 10 && m.ctr < expectedCtr(m.position) / 2);
}
export function queryMissing(p: PageInput) {
  const m = p.metrics, title = p.parsed?.title;
  if (!m?.topQuery || m.topQueryImpressions < 50 || !title) return false;
  const tokens = queryTokens(m.topQuery), inTitle = ` ${normalize(title)} `;
  return tokens.length > 0 && tokens.filter((t) => inTitle.includes(` ${t} `) || inTitle.includes(` ${t}s `) || inTitle.includes(` ${t.replace(/s$/, "")} `)).length < Math.ceil(tokens.length / 2);
}

export function evaluatePages(pages: readonly PageInput[], homeUrl: string): PageFinding[] {
  const read = pages.filter((p): p is PageInput & { parsed: ParsedPage } => p.parsed !== null);
  const findings: PageFinding[] = [];
  const add = (code: PageCode, severity: PageFinding["severity"], urls: string[], title: string, detail: string, fix: string) => { if (urls.length) findings.push({ code, severity, title, detail: detail.replace("{pages}", list(urls)), fix, urls }); };
  const where = (test: (p: PageInput & { parsed: ParsedPage }) => boolean) => read.filter(test).map((p) => p.url);
  add("noindex", "high", where((p) => p.parsed.noindex), "Pages interdites à Google (noindex)", "Ces pages demandent à Google de ne pas les afficher : {pages}.", "Retirer la balise robots « noindex » des pages qui doivent être trouvées.");
  add("canonical_other", "medium", where((p) => Boolean(p.parsed.canonical) && !sameUrl(new URL(p.parsed.canonical!, p.url).toString(), p.url)), "Pages qui renvoient Google vers une autre adresse (canonical)", "La balise canonical désigne une autre page : Google peut ignorer {pages}.", "Faire pointer la balise canonical de chaque page vers sa propre adresse.");
  add("title_missing", "medium", where((p) => !p.parsed.title), "Pages sans titre", "Aucune balise <title> : Google invente le titre affiché pour {pages}.", "Écrire un titre unique de 50 à 60 caractères avec le service et la ville.");
  add("meta_missing", "medium", where((p) => !p.parsed.description), "Pages sans description", "Aucune meta description : Google prend un extrait au hasard pour {pages}.", "Écrire une description de 120 à 155 caractères qui donne envie d'appeler ou de demander un devis.");
  add("h1_missing", "medium", where((p) => p.parsed.h1.length === 0), "Pages sans titre principal (H1)", "Aucun titre H1 sur {pages}.", "Ajouter un seul titre H1 qui nomme le service et la ville.");
  const ctr = pages.filter((p) => lowCtr(p.metrics));
  if (ctr.length) findings.push({ code: "low_ctr", severity: "medium", title: "Pages vues sur Google mais peu cliquées",
    detail: `${ctr.slice(0, 5).map((p) => `${pathOf(p.url)} : ${p.metrics!.impressions} impressions, position ${p.metrics!.position.toFixed(1)}, ${(p.metrics!.ctr * 100).toFixed(1)} % de clics`).join(" ; ")} (28 jours, Search Console). Le taux de clics est moins de la moitié de celui attendu à cette position.`,
    fix: "Réécrire le titre et la description pour reprendre la recherche principale, la ville et un bénéfice concret.", urls: ctr.map((p) => p.url) });
  add("title_length", "low", where((p) => Boolean(p.parsed.title) && (p.parsed.title!.length < TITLE.min || p.parsed.title!.length > TITLE.max)), "Titres trop courts ou trop longs", `Titre hors de ${TITLE.min}-${TITLE.max} caractères (tronqué ou trop pauvre dans Google) : {pages}.`, "Viser 50 à 60 caractères : service, ville, nom.");
  add("meta_length", "low", where((p) => Boolean(p.parsed.description) && (p.parsed.description!.length < META.min || p.parsed.description!.length > META.max)), "Descriptions trop courtes ou trop longues", `Description hors de ${META.min}-${META.max} caractères : {pages}.`, "Viser 120 à 155 caractères.");
  const dup = (key: (p: PageInput & { parsed: ParsedPage }) => string | null) => {
    const groups = new Map<string, string[]>();
    for (const p of read) { const k = key(p); if (k) groups.set(normalize(k), [...(groups.get(normalize(k)) ?? []), p.url]); }
    return [...groups.values()].filter((g) => g.length > 1).flat();
  };
  add("title_duplicate", "low", dup((p) => p.parsed.title), "Titres identiques sur plusieurs pages", "Même titre sur {pages} : Google ne sait pas quelle page montrer.", "Donner à chaque page un titre propre à son service ou à sa ville.");
  add("meta_duplicate", "low", dup((p) => p.parsed.description), "Descriptions identiques sur plusieurs pages", "Même description sur {pages}.", "Écrire une description propre à chaque page.");
  add("h1_multiple", "low", where((p) => p.parsed.h1.length > 1), "Plusieurs titres H1 sur une page", "Plusieurs H1 sur {pages}.", "Garder un seul H1 par page ; passer les autres en H2.");
  add("thin_content", "low", where((p) => p.parsed.words < 250 && !sameUrl(p.url, homeUrl)), "Pages au contenu très court", "Moins de 250 mots de texte sur {pages} : peu de chances de se positionner.", "Étoffer avec ce que le client fait vraiment : prestations, zone, délais, photos de chantiers, questions fréquentes.");
  add("alt_missing", "low", where((p) => p.parsed.images >= 3 && p.parsed.imagesNoAlt / p.parsed.images >= 0.3), "Images sans texte alternatif", "Au moins 30 % des images sans attribut alt sur {pages}.", "Décrire chaque image en quelques mots (ce qu'elle montre, la ville du chantier).");
  add("query_not_in_title", "low", pages.filter(queryMissing).map((p) => p.url), "Recherche principale absente du titre", `${pages.filter(queryMissing).slice(0, 5).map((p) => `${pathOf(p.url)} : « ${p.metrics!.topQuery} » (${p.metrics!.topQueryImpressions} impressions)`).join(" ; ")}. La recherche qui amène le plus d'impressions n'est pas dans le titre.`, "Reprendre cette recherche, telle quelle ou presque, dans le titre de la page.");
  const home = read.find((p) => sameUrl(p.url, homeUrl));
  if (home && !home.parsed.jsonLdTypes.some((t) => /LocalBusiness|Organization|HomeAndConstructionBusiness|Contractor|Roofing|PestControl|Plumber|Electrician|Locksmith|Store|ProfessionalService/i.test(t)))
    add("home_schema_missing", "low", [home.url], "Données structurées de l'entreprise absentes", "La page d'accueil ne décrit pas l'entreprise à Google (aucun schéma LocalBusiness) : {pages}.", "Ajouter un bloc JSON-LD LocalBusiness avec le nom, l'adresse, le téléphone, les horaires et la zone, identiques à la fiche Google.");
  return findings;
}

export const pageFingerprint = (clientId: string, code: PageCode) => `page-optimizer:${clientId}:${code}`;

export function pagesDue(row: { lastAt: string | null; lastFailureAt: string | null }, now: Date) {
  const last = row.lastAt ? Date.parse(row.lastAt) : NaN, failure = row.lastFailureAt ? Date.parse(row.lastFailureAt) : NaN;
  if (Number.isFinite(failure) && now.getTime() - failure < PAGE_RETRY_HOURS * 3_600_000 && (!Number.isFinite(last) || failure > last)) return false;
  return !Number.isFinite(last) || now.getTime() - last >= PAGE_INTERVAL_DAYS * 86_400_000;
}

/** Pages à réécrire en priorité (titre / description), les plus vues d'abord. */
export function rewriteCandidates(pages: readonly PageInput[], findings: readonly PageFinding[]) {
  const codes: PageCode[] = ["low_ctr", "query_not_in_title", "title_missing", "meta_missing", "title_length", "meta_length", "title_duplicate", "meta_duplicate"];
  const flagged = new Set(findings.filter((f) => codes.includes(f.code)).flatMap((f) => f.urls));
  return pages.filter((p) => p.parsed && flagged.has(p.url)).sort((a, b) => (b.metrics?.impressions ?? 0) - (a.metrics?.impressions ?? 0)).slice(0, MAX_AI_PAGES);
}

// --- Réécriture IA (clients dont le plafond IA est ouvert) ------------------------------------------------------------

export const REWRITE_INSTRUCTIONS = [
  "Tu es consultant SEO local. Pour chaque page fournie, propose un nouveau titre (balise title) et une nouvelle meta description.",
  "Titre : 45 à 60 caractères, commence par le service, contient la ville quand la page en cite une, et reprend la recherche principale si elle est fournie. Description : 120 à 155 caractères, bénéfice concret et appel à l'action (devis, appel).",
  "N'utilise QUE des faits présents dans le texte de la page ou ses balises actuelles : aucun prix, chiffre, délai, label, garantie ou ville absent de la source.",
  "Une page par entrée, en reprenant son url exacte. reason : une phrase sur ce que change la proposition.",
].join("\n");

export const rewriteSchema = {
  type: "object", additionalProperties: false, required: ["pages"],
  properties: {
    pages: {
      type: "array", maxItems: MAX_AI_PAGES,
      items: { type: "object", additionalProperties: false, required: ["url", "title", "description", "reason"],
        properties: { url: { type: "string" }, title: { type: "string" }, description: { type: "string" }, reason: { type: "string" } } },
    },
  },
} as const;

export type RewriteProposal = { url: string; title: string; description: string; reason: string };

export function rewritePayload(candidates: readonly PageInput[]) {
  return { pages: candidates.map((p) => ({
    url: p.url, current_title: p.parsed?.title ?? null, current_description: p.parsed?.description ?? null, h1: p.parsed?.h1.slice(0, 2) ?? [],
    main_search: p.metrics?.topQuery ?? null, text: p.parsed?.text ?? "",
  })) };
}

/** Garde une proposition seulement si elle vise une page fournie, respecte les longueurs et n'ajoute aucun chiffre absent de la source. */
export function acceptRewrites(value: unknown, candidates: readonly PageInput[]): { kept: RewriteProposal[]; rejected: number } {
  const raw = (value as { pages?: unknown } | null)?.pages;
  const items = Array.isArray(raw) ? raw : [];
  const kept: RewriteProposal[] = [];
  let rejected = 0;
  for (const item of items) {
    const p = item as Partial<RewriteProposal>;
    const page = candidates.find((c) => c.url === p.url);
    const title = typeof p.title === "string" ? p.title.trim() : "", description = typeof p.description === "string" ? p.description.trim() : "";
    const source = page ? normalize(`${page.parsed?.title ?? ""} ${page.parsed?.description ?? ""} ${page.parsed?.h1.join(" ") ?? ""} ${page.parsed?.text ?? ""} ${page.metrics?.topQuery ?? ""}`) : "";
    const numbers = `${title} ${description}`.match(/\d+/g) ?? [];
    const ok = page && title.length >= 30 && title.length <= 65 && description.length >= 90 && description.length <= 165
      && numbers.every((n) => source.includes(n)) && !kept.some((k) => k.url === page.url)
      && (title !== page.parsed?.title || description !== page.parsed?.description);
    if (ok) kept.push({ url: page.url, title, description, reason: typeof p.reason === "string" ? p.reason.trim().slice(0, 300) : "" });
    else rejected++;
  }
  return { kept, rejected };
}
