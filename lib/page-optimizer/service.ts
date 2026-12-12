import "server-only";
// Agent Optimisation des pages (étape « page_optimization ») : chaque semaine, un site par passage. Lit les pages qui
// reçoivent le plus d'impressions sur Google (Search Console, 28 jours) ou, à défaut, celles du sitemap, et contrôle
// leurs balises (titre, description, H1, canonical, noindex, contenu, images, données structurées). Relevé dans
// metric_snapshots (provider « page-optimizer ») ; un incident « seo » dédoublonné par type d'écart, résolu quand il
// disparaît. Pour un client dont le plafond IA est ouvert : un appel IA propose titres et descriptions réécrits
// (recommandations « À valider »). Ne modifie jamais le site.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { clientContextDenied, getAgentByType, openIncident, recordRecommendation, resolveIncident } from "@/lib/agents/outputs";
import { agentsAiConfigured } from "@/lib/ai/models";
import { structuredResponse, withAiScope } from "@/lib/ai/metered";
import { withCharter } from "@/lib/harness/charter";
import { siteUrl } from "@/lib/monitoring/evaluate";
import { clientProperty } from "@/lib/integrations/search-console/sync";
import { searchConsoleAccess } from "@/lib/integrations/search-console/connection";
import { searchAnalytics } from "@/lib/providers/search-console";
import { fetchSitePage } from "@/lib/integrations/site-health";
import { readSitemap } from "@/lib/site-health/model";
import {
  MAX_PAGES, PAGE_CODES, REWRITE_INSTRUCTIONS, SEARCH_CONSOLE_CODES, acceptRewrites, evaluatePages, pageFingerprint, pagesDue, parsePage, pathOf,
  rewriteCandidates, rewritePayload, rewriteSchema, type PageInput, type PageMetrics, type RewriteProposal,
} from "./model";

export const PAGES_PROVIDER = "page-optimizer";
const ACTOR: Actor = { kind: "system", worker: "page-optimizer-weekly" };
const FAILURE_ACTION = "page_optimizer.read_failed";
const REWRITE_PREFIX = "Optimisation des pages : ";

export type PageOptimizerSummary = { disabled?: "agent"; checked: number; failed: number; pending: number; alerts: number; resolved: number; proposals: number };

export async function runPageOptimizerTick(now = new Date(), options: { clientId?: string } = {}): Promise<PageOptimizerSummary> {
  const summary: PageOptimizerSummary = { checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0, proposals: 0 };
  // Porté par le registre de l'Agent SEO : SEO en pause = optimisation en pause.
  const agent = await getAgentByType("seo");
  if (!agent || !agent.enabled || agent.status !== "Actif") return { ...summary, disabled: "agent" };
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  const since = new Date(now.getTime() - 9 * 86_400_000).toISOString();
  const [clients, last, failures] = await Promise.all([
    db.from("clients").select("id,name,website").limit(500),
    db.from("metric_snapshots").select("client_id,fetched_at").eq("provider", PAGES_PROVIDER).gte("fetched_at", since).order("fetched_at", { ascending: false }).limit(500),
    db.from("audit_logs").select("resource_id,created_at").eq("action", FAILURE_ACTION).eq("resource_type", "client").gte("created_at", since).order("created_at", { ascending: false }).limit(500),
  ]);
  if (clients.error) throw new Error("clients read");
  const lastAt = new Map<string, string>(), lastFailure = new Map<string, string>();
  for (const row of (last.data ?? []) as { client_id: string; fetched_at: string }[]) if (!lastAt.has(row.client_id)) lastAt.set(row.client_id, row.fetched_at);
  for (const row of (failures.data ?? []) as { resource_id: string | null; created_at: string }[]) if (row.resource_id && !lastFailure.has(row.resource_id)) lastFailure.set(row.resource_id, row.created_at);
  const sites = ((clients.data ?? []) as { id: string; name: string; website: string | null }[])
    .filter((c) => !options.clientId || c.id === options.clientId)
    .flatMap((c) => { const url = siteUrl(c.website); return url ? [{ id: c.id, name: c.name, url }] : []; });
  const due = sites.filter((s) => Boolean(options.clientId) || pagesDue({ lastAt: lastAt.get(s.id) ?? null, lastFailureAt: lastFailure.get(s.id) ?? null }, now))
    .sort((a, b) => (lastAt.get(a.id) ?? "").localeCompare(lastAt.get(b.id) ?? ""));
  if (!due.length) return summary;
  const [site] = due;
  summary.pending = due.length - 1;

  const gathered = await gather(db, site, now).catch(() => null);
  if (!gathered || !gathered.pages.some((p) => p.parsed)) {
    summary.failed++;
    await writeAudit(ACTOR, { action: FAILURE_ACTION, resource_type: "client", resource_id: site.id, metadata: { kind: gathered ? "no_page_read" : "gather" } }).catch(() => undefined);
    return summary;
  }
  const { pages, searchConsole } = gathered;
  const findings = evaluatePages(pages, site.url);
  const canRecommend = (await clientContextDenied(agent, site.id).catch(() => "denied")) === null;
  const rewrites = canRecommend ? await proposeRewrites(db, site.id, pages, findings, now) : { kept: [] as RewriteProposal[], ai: "skipped" as const, rejected: 0 };
  const today = now.toISOString().slice(0, 10);
  const saved = await db.from("metric_snapshots").upsert({ client_id: site.id, provider: PAGES_PROVIDER, metric_key: "weekly", period_start: today, period_end: today,
    data: {
      search_console: searchConsole, read: pages.filter((p) => p.parsed).length, unread: pages.filter((p) => !p.parsed).length,
      pages: pages.map((p) => ({ url: p.url, title: p.parsed?.title ?? null, description: p.parsed?.description ?? null, h1: p.parsed?.h1.length ?? null, words: p.parsed?.words ?? null, metrics: p.metrics })),
      findings: findings.map(({ code, severity, title, urls }) => ({ code, severity, title, urls })), ai: rewrites.ai, proposals: rewrites.kept.length, rejected: rewrites.rejected,
    }, fetched_at: now.toISOString() },
  { onConflict: "client_id,provider,metric_key,period_start,period_end" });
  if (saved.error) throw new Error("page optimizer write");
  summary.checked++;

  const host = new URL(site.url).hostname;
  const open = new Set<string>();
  for (const finding of findings) {
    const fingerprint = pageFingerprint(site.id, finding.code);
    open.add(fingerprint);
    const incident = await openIncident(ACTOR, { clientId: site.id, agentId: agent.id, source: "seo", severity: finding.severity, title: `${host} : ${finding.title}`, fingerprint,
      details: { code: finding.code, detail: finding.detail, fix: finding.fix, urls: finding.urls.slice(0, 20), source: "Agent Optimisation des pages" } });
    if (!incident.created) continue;
    summary.alerts++;
    if (!canRecommend || finding.severity === "low") continue;
    const recommendation = await recordRecommendation(ACTOR, { agentId: agent.id, clientId: site.id, title: `${finding.title} sur ${host}`, severity: finding.severity,
      reason: `${finding.detail} Correction proposée : ${finding.fix}`, payload: { incident_id: incident.id, code: finding.code, urls: finding.urls.slice(0, 20) } });
    await db.from("incidents").update({ recommendation_id: recommendation.id }).eq("id", incident.id);
  }
  for (const proposal of rewrites.kept) {
    const page = pages.find((p) => p.url === proposal.url);
    const created = await recordRecommendation(ACTOR, { agentId: agent.id, clientId: site.id, title: `${REWRITE_PREFIX}${host}${pathOf(proposal.url)}`.slice(0, 200), severity: "medium",
      reason: [
        `Titre actuel : « ${page?.parsed?.title ?? "aucun"} »`, `Titre proposé : « ${proposal.title} »`,
        `Description actuelle : « ${page?.parsed?.description ?? "aucune"} »`, `Description proposée : « ${proposal.description} »`,
        page?.metrics ? `Search Console (28 jours) : ${page.metrics.impressions} impressions, ${page.metrics.clicks} clics, position ${page.metrics.position.toFixed(1)}${page.metrics.topQuery ? `, recherche principale « ${page.metrics.topQuery} »` : ""}.` : "",
        proposal.reason,
      ].filter(Boolean).join("\n"),
      payload: { url: proposal.url, title: proposal.title, description: proposal.description, current_title: page?.parsed?.title ?? null, current_description: page?.parsed?.description ?? null, kind: "page_rewrite" } });
    if (created.created) summary.proposals++;
  }
  // Un écart non revu ne se ferme pas : page non lue → rien ; règle Search Console sans chiffres → rien.
  const complete = pages.every((p) => p.parsed);
  for (const code of PAGE_CODES) {
    const fingerprint = pageFingerprint(site.id, code);
    if (open.has(fingerprint) || !complete || (SEARCH_CONSOLE_CODES.has(code) && !searchConsole)) continue;
    summary.resolved += await resolveIncident(ACTOR, fingerprint);
  }
  return summary;
}

async function gather(db: SupabaseClient, site: { id: string; url: string }, now: Date): Promise<{ pages: PageInput[]; searchConsole: boolean }> {
  const metrics = await searchConsolePages(db, site.id, now).catch(() => null);
  const host = new URL(site.url).hostname.replace(/^www\./, "");
  const own = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, "") === host; } catch { return false; } };
  let urls: string[];
  if (metrics && metrics.size) urls = [...metrics.entries()].filter(([url]) => own(url)).sort((a, b) => b[1].impressions - a[1].impressions).map(([url]) => url);
  else urls = await sitemapUrls(site.url);
  urls = [site.url, ...urls.filter((u) => u.replace(/\/+$/, "") !== site.url.replace(/\/+$/, ""))].slice(0, MAX_PAGES);
  const pages: PageInput[] = [];
  for (let i = 0; i < urls.length; i += 4) {
    pages.push(...await Promise.all(urls.slice(i, i + 4).map(async (url) => {
      const page = await fetchSitePage(url, 1_500_000).catch(() => null);
      const html = page && page.status === 200 && page.body ? page.body : null;
      return { url, parsed: html ? parsePage(html) : null, metrics: metrics?.get(url) ?? null };
    })));
  }
  return { pages, searchConsole: Boolean(metrics) };
}

async function sitemapUrls(home: string) {
  for (const candidate of [new URL("/sitemap.xml", home).toString(), new URL("/sitemap_index.xml", home).toString()]) {
    const page = await fetchSitePage(candidate).catch(() => null);
    if (!page || page.status !== 200 || !page.body) continue;
    let parsed = readSitemap(page.body);
    if (parsed.index && parsed.urls[0]) { const child = await fetchSitePage(parsed.urls[0]).catch(() => null); parsed = child?.status === 200 ? readSitemap(child.body) : { index: false, urls: [] }; }
    if (parsed.urls.length) return parsed.urls;
  }
  return [];
}

/** Pages Search Console des 28 derniers jours (données consolidées) et recherche principale de chacune ; null sans propriété. */
async function searchConsolePages(db: SupabaseClient, clientId: string, now: Date): Promise<Map<string, PageMetrics> | null> {
  const property = await clientProperty(db as never, clientId).catch(() => null);
  if (!property) return null;
  const access = await searchConsoleAccess().catch(() => null);
  if (!access) return null;
  const day = (offset: number) => new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
  const range = { startDate: day(31), endDate: day(3) };
  const [byPage, byQuery] = await Promise.all([
    searchAnalytics(property, { ...range, dimensions: ["page"], rowLimit: 25 }, { accessToken: access.accessToken }),
    searchAnalytics(property, { ...range, dimensions: ["query", "page"], rowLimit: 1000 }, { accessToken: access.accessToken }),
  ]);
  const out = new Map<string, PageMetrics>();
  for (const row of byPage) if (row.keys[0]) out.set(row.keys[0], { clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position, topQuery: null, topQueryImpressions: 0 });
  for (const row of byQuery) {
    const m = out.get(row.keys[1] ?? "");
    if (m && row.keys[0] && row.impressions > m.topQueryImpressions) { m.topQuery = row.keys[0].slice(0, 120); m.topQueryImpressions = row.impressions; }
  }
  return out;
}

/** Un appel IA pour les pages prioritaires d'un client dont le plafond IA est ouvert ; pages déjà proposées et non traitées exclues. */
async function proposeRewrites(db: SupabaseClient, clientId: string, pages: PageInput[], findings: ReturnType<typeof evaluatePages>, now: Date): Promise<{ kept: RewriteProposal[]; ai: "skipped" | "off" | "used" | "failed" | "budget"; rejected: number }> {
  void now;
  if (!agentsAiConfigured()) return { kept: [], ai: "off", rejected: 0 };
  const cap = await db.from("client_ai_budgets").select("monthly_cap_eur").eq("client_id", clientId).maybeSingle();
  if (!cap.error && cap.data && Number((cap.data as { monthly_cap_eur: unknown }).monthly_cap_eur) === 0) return { kept: [], ai: "off", rejected: 0 };
  const pending = await db.from("recommendations").select("payload").eq("client_id", clientId).eq("status", "pending").like("title", `${REWRITE_PREFIX}%`).limit(200);
  const proposed = new Set(((pending.data ?? []) as { payload: { url?: unknown } | null }[]).map((r) => String(r.payload?.url ?? "")));
  const candidates = rewriteCandidates(pages, findings).filter((p) => !proposed.has(p.url));
  if (!candidates.length) return { kept: [], ai: "skipped", rejected: 0 };
  try {
    const result = await withAiScope({ agent: "page-optimizer", clientId }, () => structuredResponse(withCharter("page-optimizer", REWRITE_INSTRUCTIONS), JSON.stringify(rewritePayload(candidates)), rewriteSchema, { agent: "page-optimizer", clientId, maxOutputTokens: 2000 }));
    const { kept, rejected } = acceptRewrites(result.value, candidates);
    return { kept, ai: "used", rejected };
  } catch (error) {
    return { kept: [], ai: (error as { message?: string } | null)?.message === "ai_budget_exceeded" ? "budget" : "failed", rejected: 0 };
  }
}
