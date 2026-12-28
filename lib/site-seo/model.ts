// SEO des sites clients, sans IA et sans aucun fait inventé (règles PURES, sans import) :
// 1. Données structurées (JSON-LD) : l'entreprise (fiche Google réelle + fiche client), chaque article de blog et sa FAQ.
// 2. Maillage interne : chaque article publié renvoie vers les vraies pages du site (lues dans son sitemap) : la page de
//    la prestation, la page de la commune citée, la page contact et un ou deux articles voisins.
// 3. Pages locales : pour chaque commune relevée sur les cartes Google Maps, le site a-t-il déjà une page à son nom ?
// Une page n'est jamais proposée en lien si elle n'est pas dans le sitemap ; une donnée absente n'est jamais remplie.

export const SITE_PAGES_PROVIDER = "site-pages";
export const SITE_PAGES_KEY = "sitemap";
/** Adresses mémorisées par site (les sitemaps des clients en ont jusqu'à quelques centaines). */
export const MAX_SITE_PAGES = 1000;
export const MAX_RELATED_LINKS = 4;

export type SitePages = { checkedAt: string; urls: string[] };
export type RelatedLink = { url: string; label: string; kind: "service" | "commune" | "contact" | "article" };

const STOP = new Set(["les", "des", "une", "pour", "sur", "dans", "avec", "aux", "par", "est", "pas", "qui", "que", "son", "ses", "vos", "votre", "nos", "notre", "the", "and", "html", "php", "fr", "www"]);
/** Pages qui ne sont ni une prestation ni une commune. */
const UTILITY = /^(mentions?-legales?|legal|cgv|cgu|confidentialite|politique|privacy|cookies?|plan-du-site|sitemap|merci|login|admin|connexion|compte|panier|recherche|search|tag|tags|categorie|category|auteur|author|page|feed|rss)$/;

export const normalize = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[’']/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
/** « Saint-Estève » → « saint-esteve ». */
export const slugify = (v: string) => normalize(v).replace(/\s+/g, "-");
const tokens = (v: string) => normalize(v).split(" ").filter((w) => w.length > 2 && !STOP.has(w));
/** Racine tolérante (pluriels, « couvreur »/« couverture » restent distincts). */
const root = (w: string) => (w.length > 5 ? w.slice(0, w.length - 1) : w);
const matches = (a: string, b: string) => { const ra = root(a), rb = root(b); return a === b || ra === rb || (ra.length >= 5 && b.startsWith(ra)) || (rb.length >= 5 && a.startsWith(rb)); };

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return null; } };
export const pathOf = (url: string) => { try { return new URL(url).pathname.replace(/\/+$/, "") || "/"; } catch { return "/"; } };
const segments = (url: string) => pathOf(url).split("/").filter(Boolean).map((s) => { try { return decodeURIComponent(s).toLowerCase(); } catch { return s.toLowerCase(); } });

/** Adresses utiles d'un site : même domaine, http(s), sans doublon (avec ou sans « www », barre finale). */
export function sitePages(urls: readonly unknown[], siteUrl: string): string[] {
  const host = hostOf(siteUrl);
  const seen = new Set<string>(), out: string[] = [];
  for (const raw of urls) {
    if (typeof raw !== "string" || !/^https?:\/\//i.test(raw) || raw.length > 500) continue;
    if (!host || hostOf(raw) !== host) continue;
    const key = pathOf(raw);
    if (seen.has(key)) continue;
    seen.add(key); out.push(raw);
    if (out.length >= MAX_SITE_PAGES) break;
  }
  return out;
}

export function readSitePages(data: unknown): SitePages | null {
  const d = data && typeof data === "object" ? data as { checkedAt?: unknown; urls?: unknown } : null;
  if (!d || typeof d.checkedAt !== "string" || !Array.isArray(d.urls)) return null;
  return { checkedAt: d.checkedAt, urls: d.urls.filter((u): u is string => typeof u === "string" && /^https?:\/\//i.test(u)).slice(0, MAX_SITE_PAGES) };
}

/** Page d'article de blog (sous le chemin du blog, ou sous un chemin d'articles courant). */
const isArticle = (url: string, blogPath: string | null) => {
  const p = pathOf(url), base = (blogPath ?? "").replace(/\/+$/, "");
  return (base && p.startsWith(`${base}/`)) || /^\/(blog|conseils|ressources|actualites?|articles?|news)\//.test(p);
};
const isUtility = (url: string) => segments(url).some((s) => UTILITY.test(s));
const isContact = (url: string) => { const s = segments(url); return s.length === 1 && /^(contact|contactez-nous|nous-contacter|devis|devis-gratuit|demande-de-devis)$/.test(s[0]); };

/** Page dédiée à une commune : un segment d'adresse contient le nom de la commune en entier (« couvreur-saint-esteve », « zones-intervention/elne »). */
export function communePage(urls: readonly string[], commune: string, blogPath: string | null = null): string | null {
  const slug = slugify(commune);
  if (slug.length < 3) return null;
  const re = new RegExp(`(^|-)${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(-|$)`);
  const found = urls.filter((u) => !isArticle(u, blogPath) && !isUtility(u) && segments(u).some((s) => re.test(slugify(s))));
  return found.sort((a, b) => pathOf(a).length - pathOf(b).length)[0] ?? null;
}

/** Page de prestation la plus proche (mots de la prestation dans l'adresse) ; jamais un article, une commune connue ou une page légale. */
export function servicePage(urls: readonly string[], service: string, options: { blogPath?: string | null; communes?: readonly string[] } = {}): string | null {
  const need = tokens(service);
  if (!need.length) return null;
  const communeSlugs = (options.communes ?? []).map(slugify).filter((s) => s.length >= 3);
  let best: { url: string; score: number } | null = null;
  for (const url of urls) {
    if (pathOf(url) === "/" || isArticle(url, options.blogPath ?? null) || isUtility(url) || isContact(url)) continue;
    const path = slugify(pathOf(url));
    if (communeSlugs.some((c) => path.includes(c))) continue;
    const words = tokens(pathOf(url).replace(/[/_-]+/g, " "));
    const hit = need.filter((n) => words.some((w) => matches(n, w))).length;
    if (!hit) continue;
    const score = hit / need.length - words.length * 0.01;
    if (!best || score > best.score) best = { url, score };
  }
  return best && best.score >= 0.3 ? best.url : null;
}

/** Libellé lisible tiré de l'adresse : « /services/zinguerie » → « Zinguerie ». */
export function labelOf(url: string): string {
  const last = segments(url).pop() ?? "";
  const text = last.replace(/\.(html?|php)$/, "").replace(/[-_]+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Accueil";
}

type ArticleLite = { slug: string; title: string; service: string | null; url: string | null };
/**
 * Liens internes d'un article publié, 4 au plus, tous présents dans le sitemap (ou articles publiés du même client) :
 * page de la prestation, page de la commune citée dans l'article, page contact, puis articles de la même prestation.
 */
export function relatedLinks(input: {
  article: { slug: string; title: string; service: string | null; markdown: string };
  pages: readonly string[]; blogPath: string | null; communes: readonly string[]; others: readonly ArticleLite[];
}): RelatedLink[] {
  const out: RelatedLink[] = [], used = new Set<string>();
  const push = (url: string | null, label: string, kind: RelatedLink["kind"]) => {
    if (!url || out.length >= MAX_RELATED_LINKS) return;
    const key = pathOf(url);
    if (used.has(key)) return;
    used.add(key); out.push({ url, label: label.slice(0, 90), kind });
  };
  const { article, pages, blogPath, communes } = input;
  const service = article.service?.trim() || "";
  const servicePageUrl = service ? servicePage(pages, service, { blogPath, communes }) : null;
  push(servicePageUrl, service ? `${service.charAt(0).toUpperCase()}${service.slice(1)} : notre prestation` : labelOf(servicePageUrl ?? ""), "service");
  const text = normalize(`${article.title} ${article.markdown}`);
  const cited = communes.filter((c) => slugify(c).length >= 3 && new RegExp(`(^| )${normalize(c)}( |$)`).test(text));
  for (const commune of cited) { const page = communePage(pages, commune, blogPath); if (page) { push(page, `Intervention à ${commune}`, "commune"); break; } }
  push(pages.find(isContact) ?? null, "Demander un devis", "contact");
  const own = new Set([article.slug]);
  const siblings = input.others.filter((o) => o.url && !own.has(o.slug));
  const same = siblings.filter((o) => service && o.service && normalize(o.service) === normalize(service));
  for (const o of [...same, ...siblings]) push(o.url, o.title, "article");
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** Bloc HTML « Pour aller plus loin » ajouté à la fin de l'article (liens relatifs au site du client). */
export function relatedLinksHtml(links: readonly RelatedLink[]): string {
  if (!links.length) return "";
  const href = (url: string) => { try { const u = new URL(url); return esc(u.pathname + u.search); } catch { return "#"; } };
  return `<h2>Pour aller plus loin</h2>\n<ul class="codev-related-links">${links.map((l) => `<li><a href="${href(l.url)}">${esc(l.label)}</a></li>`).join("")}</ul>`;
}

// --- Données structurées (schema.org, JSON-LD) ---

export type BusinessFacts = {
  name: string; siteUrl: string; phone: string | null; activity: string | null; category: string | null; description: string | null;
  address: { street: string; postalCode: string | null; locality: string | null } | null;
  areas: readonly string[]; hours: readonly { day: string; opens: string; closes: string }[]; services: readonly string[];
  mapsUri: string | null; logo: string | null;
};

/** Type schema.org le plus précis connu pour l'activité ; LocalBusiness sinon. */
export function businessType(category: string | null, activity: string | null): string {
  const t = normalize(`${category ?? ""} ${activity ?? ""}`);
  if (/couvreur|toiture|couverture|zingu|charpent/.test(t)) return "RoofingContractor";
  if (/peintre|peinture/.test(t)) return "HousePainter";
  if (/plombier|plomberie/.test(t)) return "Plumber";
  if (/electricien/.test(t)) return "Electrician";
  if (/serrurier/.test(t)) return "Locksmith";
  if (/beaute|esthetique|institut/.test(t)) return "BeautySalon";
  if (/site web|sites web|informatique|programmation|agence web|marketing/.test(t)) return "ProfessionalService";
  return "LocalBusiness";
}

/** Numéro français au format international (+33…) ; null si illisible. */
export function e164(phone: string | null): string | null {
  const digits = (phone ?? "").replace(/[^\d+]/g, "");
  if (/^\+33[1-9]\d{8}$/.test(digits)) return digits;
  if (/^0[1-9]\d{8}$/.test(digits)) return `+33${digits.slice(1)}`;
  return null;
}

const DAYS: Record<string, string> = { MONDAY: "Monday", TUESDAY: "Tuesday", WEDNESDAY: "Wednesday", THURSDAY: "Thursday", FRIDAY: "Friday", SATURDAY: "Saturday", SUNDAY: "Sunday" };
const origin = (url: string) => { try { return new URL(url).origin; } catch { return url.replace(/\/+$/, ""); } };
export const businessId = (siteUrl: string) => `${origin(siteUrl)}/#entreprise`;

/** Entreprise locale : seuls les champs réellement connus sont écrits. Pas de note ni d'avis (Google refuse les avis repris d'un autre site). */
export function businessJsonLd(f: BusinessFacts): Record<string, unknown> {
  const out: Record<string, unknown> = { "@type": businessType(f.category, f.activity), "@id": businessId(f.siteUrl), name: f.name, url: `${origin(f.siteUrl)}/` };
  const tel = e164(f.phone);
  if (tel) out.telephone = tel;
  if (f.description) out.description = f.description.replace(/\s+/g, " ").trim().slice(0, 500);
  if (f.logo) out.logo = f.logo;
  if (f.address) out.address = { "@type": "PostalAddress", streetAddress: f.address.street, ...(f.address.postalCode ? { postalCode: f.address.postalCode } : {}), ...(f.address.locality ? { addressLocality: f.address.locality } : {}), addressCountry: "FR" };
  const areas = [...new Set(f.areas.map((a) => a.trim()).filter(Boolean))].slice(0, 30);
  if (areas.length) out.areaServed = areas.map((name) => ({ "@type": "City", name }));
  const hours = f.hours.filter((h) => DAYS[h.day]);
  if (hours.length) out.openingHoursSpecification = hours.map((h) => ({ "@type": "OpeningHoursSpecification", dayOfWeek: DAYS[h.day], opens: h.opens, closes: h.closes }));
  const services = [...new Set(f.services.map((s) => s.trim()).filter(Boolean))].slice(0, 20);
  if (services.length) out.makesOffer = services.map((name) => ({ "@type": "Offer", itemOffered: { "@type": "Service", name } }));
  if (f.mapsUri) { out.hasMap = f.mapsUri; out.sameAs = [f.mapsUri]; }
  return out;
}

/** Questions-réponses de la partie « Questions fréquentes » d'un article (### question puis paragraphe de réponse). */
export function faqFromMarkdown(md: string): { question: string; answer: string }[] {
  const lines = md.replace(/\r/g, "").split("\n");
  const start = lines.findIndex((l) => /^##\s+.*(questions? fr[eé]quentes|faq)/i.test(l.trim()));
  if (start < 0) return [];
  const out: { question: string; answer: string }[] = [];
  let q: string | null = null, a: string[] = [];
  const flush = () => { const answer = a.join(" ").replace(/\*\*?([^*]+)\*\*?/g, "$1").replace(/^[-*]\s+/gm, "").replace(/\s+/g, " ").trim(); if (q && answer) out.push({ question: q, answer: answer.slice(0, 1000) }); q = null; a = []; };
  for (const raw of lines.slice(start + 1)) {
    const line = raw.trim();
    if (/^##\s/.test(line)) break;
    const m = line.match(/^###\s+(.+)$/);
    if (m) { flush(); q = m[1].replace(/[*_]/g, "").trim().slice(0, 200); continue; }
    if (q && line) a.push(line);
  }
  flush();
  return out.slice(0, 10);
}

/** Graphe d'un article : entreprise, article (BlogPosting), fil d'Ariane et FAQ (comprise par Google et les IA, sans encart enrichi depuis 2026). */
export function articleJsonLd(input: {
  business: Record<string, unknown>; siteUrl: string; blogPath: string; blogLabel?: string;
  article: { url: string; title: string; description: string; publishedAt: string; updatedAt: string; image: { url: string; width: number; height: number } | null; markdown: string; service: string | null };
}): Record<string, unknown> {
  const { article, business } = input;
  const home = `${origin(input.siteUrl)}/`, blog = `${origin(input.siteUrl)}${input.blogPath}`;
  const graph: Record<string, unknown>[] = [business, {
    "@type": "BlogPosting", "@id": `${article.url}#article`, mainEntityOfPage: article.url, url: article.url, headline: article.title.slice(0, 110), description: article.description,
    datePublished: article.publishedAt, dateModified: article.updatedAt, inLanguage: "fr-FR",
    author: { "@id": business["@id"] }, publisher: { "@id": business["@id"] },
    ...(article.image ? { image: { "@type": "ImageObject", url: article.image.url, width: article.image.width, height: article.image.height } } : {}),
    ...(article.service ? { about: { "@type": "Service", name: article.service } } : {}),
  }, {
    "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: "Accueil", item: home },
      { "@type": "ListItem", position: 2, name: input.blogLabel ?? "Blog", item: blog },
      { "@type": "ListItem", position: 3, name: article.title.slice(0, 110), item: article.url },
    ],
  }];
  const faq = faqFromMarkdown(article.markdown);
  if (faq.length >= 2) graph.push({ "@type": "FAQPage", "@id": `${article.url}#faq`, mainEntity: faq.map((f) => ({ "@type": "Question", name: f.question, acceptedAnswer: { "@type": "Answer", text: f.answer } })) });
  return { "@context": "https://schema.org", "@graph": graph };
}

/** Balise script prête à insérer (« < » échappé : le JSON ne peut pas fermer la balise). */
export const jsonLdScript = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;

// --- Pages locales face aux concurrents ---

export type LocalPageRow = { commune: string; keyword: string; status: "won" | "reachable" | "lost"; bestRank: number | null; leader: string | null; page: string | null };
type ZoneLite = { name: string; place: boolean; status: string; bestRank: number | null; leader: { name: string } | null; measured: number };

/**
 * Communes relevées sur les cartes Google Maps (communes réelles seulement, mesurées), avec la page du site qui leur est
 * dédiée ou null. Les communes à créer passent en tête : à conquérir, puis à portée, puis gagnées ; une commune n'apparaît qu'une fois (sa meilleure recherche).
 */
export function localPages(keywords: readonly { keyword: string; communes: readonly ZoneLite[] }[], urls: readonly string[], blogPath: string | null = null): LocalPageRow[] {
  const byCommune = new Map<string, LocalPageRow>();
  const order = { lost: 0, reachable: 1, won: 2 } as const;
  for (const k of keywords) for (const z of k.communes) {
    if (!z.place || !z.measured || !(z.status in order)) continue;
    const row: LocalPageRow = { commune: z.name, keyword: k.keyword, status: z.status as LocalPageRow["status"], bestRank: z.bestRank, leader: z.leader?.name ?? null, page: communePage(urls, z.name, blogPath) };
    const key = slugify(z.name), prev = byCommune.get(key);
    // La recherche retenue est celle où le client est le plus mal placé : c'est elle que la page doit viser.
    if (!prev || order[row.status] < order[prev.status]) byCommune.set(key, row);
  }
  return [...byCommune.values()].sort((a, b) => Number(Boolean(a.page)) - Number(Boolean(b.page)) || order[a.status] - order[b.status] || a.commune.localeCompare(b.commune, "fr"));
}

/** Adresse proposée pour une page à créer, calquée sur une page commune existante du site (« /couvreur-dardilly » → « /couvreur-meyzieu »). */
export function suggestedPath(rows: readonly Pick<LocalPageRow, "commune" | "page">[], commune: string, keyword: string): string {
  const slug = slugify(commune);
  for (const row of rows) {
    if (!row.page) continue;
    const path = pathOf(row.page), own = slugify(row.commune);
    if (own.length >= 3 && path.includes(own)) return path.replace(own, slug);
  }
  // Le métier vient de la recherche, sans les noms de communes (« couvreur perpignan » → « couvreur »).
  const places = new Set([commune, ...rows.map((r) => r.commune)].flatMap((c) => normalize(c).split(" ")));
  const words = normalize(keyword).split(" ").filter((w) => w.length > 1 && !places.has(w) && !["de", "du", "des", "la", "le", "les", "en", "au", "aux", "a"].includes(w));
  return `/${words.slice(0, 2).join("-")}${words.length ? "-" : ""}${slug}`;
}

/** Action « pages à créer » de l'onglet Concurrence : communes à conquérir ou à portée sans page dédiée. null : rien à créer. */
export function localPagesAction(rows: readonly LocalPageRow[], clientName: string): { priority: "haute" | "moyenne"; title: string; gain: string; text: string } | null {
  const missing = rows.filter((r) => !r.page && r.status !== "won");
  if (!missing.length) return null;
  const lost = missing.filter((r) => r.status === "lost").length;
  const names = missing.slice(0, 4).map((r) => r.commune).join(", ");
  return {
    priority: lost ? "haute" : "moyenne",
    title: `Créer ${missing.length === 1 ? "la page" : `${missing.length} pages`} ${missing.length === 1 ? "locale" : "locales"} : ${names}${missing.length > 4 ? "…" : ""}`,
    gain: `${clientName} n’a aucune page à leur nom alors que ${lost ? `${lost} commune(s) sont perdues sur Google Maps` : "ces communes sont à portée du top 3"}.`,
    text: missing.map((r) => `${r.commune} (« ${r.keyword} ») : ${r.bestRank ? `au mieux ${r.bestRank}ᵉ` : "absent des 20 premiers"}${r.leader ? `, 1er : ${r.leader}` : ""}. Adresse proposée : ${suggestedPath(rows, r.commune, r.keyword)}`).join("\n")
      + "\nUne page par commune : la prestation, la commune et ses quartiers, les vraies réalisations du secteur, le téléphone et un lien depuis la page de la prestation.",
  };
}
