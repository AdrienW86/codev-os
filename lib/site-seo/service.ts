import "server-only";
// SEO des sites clients (lecture seule, aucune IA) : relit la fiche Google, la fiche client, le sitemap mémorisé par la
// santé technique et le plan de l'Agent Stratège pour fournir aux sites leurs données structurées et leurs liens
// internes, via l'API publique (les sites lisent déjà le flux du blog). Rien n'est écrit chez le client.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { blogSettingsFromRow, type PublicArticle } from "@/lib/blog-agent/model";
import { readStrategy, type StrategyReport } from "@/lib/competitor-strategy/model";
import {
  SITE_PAGES_KEY, SITE_PAGES_PROVIDER, articleJsonLd, businessJsonLd, communePage, jsonLdScript, localPages, readSitePages, relatedLinks, relatedLinksHtml, sitePages,
  type BusinessFacts, type LocalPageRow, type RelatedLink, type SitePages,
} from "./model";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const db = () => getSupabaseServerClient() as unknown as SupabaseClient;
type Profile = { title?: string | null; address?: string | null; postalCode?: string | null; locality?: string | null; phone?: string | null; primaryCategory?: string | null; description?: string | null;
  hours?: { day: string; opens: string; closes: string }[]; serviceNames?: string[]; mapsUri?: string | null };

/** Mémorise les adresses du sitemap d'un site (appelé par la santé technique hebdomadaire). */
export async function saveSitePages(database: SupabaseClient, clientId: string, siteUrl: string, urls: readonly string[], now: Date): Promise<void> {
  const pages = sitePages(urls, siteUrl);
  if (!pages.length) return;
  const today = now.toISOString().slice(0, 10);
  await database.from("metric_snapshots").upsert({ client_id: clientId, provider: SITE_PAGES_PROVIDER, metric_key: SITE_PAGES_KEY, period_start: today, period_end: today, data: { checkedAt: now.toISOString(), urls: pages }, fetched_at: now.toISOString() },
    { onConflict: "client_id,provider,metric_key,period_start,period_end" });
}

export type SiteSeoContext = {
  clientId: string; name: string; siteUrl: string | null; blogPath: string; activity: string | null; area: string | null; phone: string | null;
  profile: Profile | null; pages: SitePages | null; strategy: StrategyReport | null; articles: { slug: string; title: string; service: string | null; url: string | null }[];
};

const latest = (clientId: string, provider: string, key: string) => db().from("metric_snapshots").select("data,fetched_at").eq("client_id", clientId).eq("provider", provider).eq("metric_key", key).order("fetched_at", { ascending: false }).limit(1).maybeSingle();

export async function loadSiteSeo(clientId: string): Promise<SiteSeoContext | null> {
  if (!UUID.test(clientId)) return null;
  const [client, agent, profile, pages, strategy, articles] = await Promise.all([
    db().from("clients").select("name,company_name,activity,geographic_area,phone,website").eq("id", clientId).maybeSingle(),
    db().from("client_blog_agents").select("site_url,blog_path").eq("client_id", clientId).maybeSingle(),
    latest(clientId, "gbp-profile", "weekly"),
    latest(clientId, SITE_PAGES_PROVIDER, SITE_PAGES_KEY),
    latest(clientId, "competitor-strategy", "weekly"),
    db().from("blog_articles").select("slug,title,service").eq("client_id", clientId).eq("status", "published").order("published_at", { ascending: false }).limit(30),
  ]);
  if (client.error) throw new Error("site_seo_unavailable");
  const c = client.data as { name: string; company_name: string | null; activity: string | null; geographic_area: string | null; phone: string | null; website: string | null } | null;
  if (!c) return null;
  const settings = agent.data ? blogSettingsFromRow(agent.data as Record<string, unknown>) : null;
  const siteUrl = settings?.siteUrl ?? (c.website && /^https?:\/\//.test(c.website) ? c.website.replace(/\/+$/, "") : null);
  const blogPath = settings?.blogPath ?? "/blog";
  const p = (profile.data as { data?: { profile?: Profile } } | null)?.data?.profile ?? null;
  return {
    clientId, name: p?.title?.trim() || c.company_name?.trim() || c.name, siteUrl, blogPath, activity: c.activity, area: c.geographic_area, phone: p?.phone ?? c.phone,
    profile: p, pages: readSitePages((pages.data as { data?: unknown } | null)?.data), strategy: readStrategy((strategy.data as { data?: unknown } | null)?.data),
    articles: ((articles.data ?? []) as { slug: string; title: string; service: string | null }[]).map((a) => ({ ...a, url: siteUrl ? `${siteUrl}${blogPath}/${a.slug}` : null })),
  };
}

/** Communes des cartes Google Maps du client (communes réelles). */
const mapCommunes = (ctx: SiteSeoContext) => [...new Set((ctx.strategy?.keywords ?? []).flatMap((k) => k.communes.filter((z) => z.place).map((z) => z.name)))];

/** Zones servies déclarées par le client lui-même : commune de la fiche, zone de la fiche client, communes qui ont leur page sur le site. */
export function servedAreas(ctx: SiteSeoContext): string[] {
  const declared = (ctx.area ?? "").split(/,|\bet\b|\//).map((s) => s.replace(/\(.*?\)/g, "").trim()).filter((s) => s.length >= 3 && s.length <= 60 && !/^france$/i.test(s));
  const withPage = ctx.pages ? mapCommunes(ctx).filter((name) => communePage(ctx.pages!.urls, name, ctx.blogPath)) : [];
  return [...new Set([ctx.profile?.locality ?? "", ...declared, ...withPage].map((s) => s.trim()).filter(Boolean))];
}

export function businessFacts(ctx: SiteSeoContext): BusinessFacts | null {
  if (!ctx.siteUrl) return null;
  const p = ctx.profile;
  return {
    name: ctx.name, siteUrl: ctx.siteUrl, phone: ctx.phone, activity: ctx.activity, category: p?.primaryCategory ?? null, description: p?.description || null,
    address: p?.address ? { street: p.address, postalCode: p.postalCode ?? null, locality: p.locality ?? null } : null,
    areas: servedAreas(ctx), hours: p?.hours ?? [], services: p?.serviceNames ?? [], mapsUri: p?.mapsUri ?? null, logo: null,
  };
}

/** JSON-LD de l'entreprise, à insérer sur la page d'accueil du site (null : client inconnu ou sans site). */
export async function publicBusinessSchema(clientId: string): Promise<Record<string, unknown> | null> {
  const ctx = await loadSiteSeo(clientId);
  const facts = ctx ? businessFacts(ctx) : null;
  return facts ? { "@context": "https://schema.org", ...businessJsonLd(facts) } : null;
}

export type EnrichedArticle = PublicArticle & { relatedLinks: RelatedLink[]; jsonLd: Record<string, unknown> | null };

/**
 * Article public enrichi : liens internes (bloc « Pour aller plus loin ») et données structurées ajoutés à la fin de son
 * HTML, pour que les sites qui affichent déjà ce HTML en profitent sans aucune modification ; aussi fournis à part.
 */
export function enrichArticle(article: PublicArticle, ctx: SiteSeoContext): EnrichedArticle {
  const markdown = article.markdown ?? "";
  const links = ctx.pages ? relatedLinks({ article: { slug: article.slug, title: article.title, service: article.service, markdown }, pages: ctx.pages.urls, blogPath: ctx.blogPath, communes: mapCommunes(ctx), others: ctx.articles }) : [];
  const facts = businessFacts(ctx);
  const jsonLd = facts && article.url ? articleJsonLd({ business: businessJsonLd(facts), siteUrl: facts.siteUrl, blogPath: ctx.blogPath, article: { url: article.url, title: article.title, description: article.description, publishedAt: article.publishedAt, updatedAt: article.updatedAt, image: article.image, markdown, service: article.service } }) : null;
  const html = [article.html ?? "", relatedLinksHtml(links), jsonLd ? jsonLdScript(jsonLd) : ""].filter(Boolean).join("\n");
  return { ...article, ...(article.html !== undefined ? { html } : {}), relatedLinks: links, jsonLd };
}

/** Pages locales du client face aux communes de ses cartes Google Maps (onglet Concurrence). null : pas encore de sitemap ou de plan. */
export async function clientLocalPages(clientId: string): Promise<{ rows: LocalPageRow[]; sitemapAt: string; planAt: string } | null> {
  const ctx = await loadSiteSeo(clientId).catch(() => null);
  if (!ctx?.pages || !ctx.strategy) return null;
  return { rows: localPages(ctx.strategy.keywords, ctx.pages.urls, ctx.blogPath), sitemapAt: ctx.pages.checkedAt, planAt: ctx.strategy.checkedAt };
}
