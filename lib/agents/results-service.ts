import "server-only";
// Lecture des compteurs de « Ce que les agents ont fait et rapporté » (30 jours, tous clients). Lecture seule ;
// chaque compteur illisible devient null (jamais 0). Aucune IA, aucun appel externe.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { RESULTS_WINDOW_DAYS, buildAgentResults, type AgentResult, type ResultsCounts } from "./results";

type Counted = { count: number | null; error: unknown };
const safe = async <T>(run: () => PromiseLike<T>, fallback: T): Promise<T> => { try { return await run(); } catch { return fallback; } };
const num = (r: Counted) => (r.error ? null : r.count ?? 0);

export async function loadAgentResults(now = new Date()): Promise<{ results: AgentResult[]; since: string }> {
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  const since = new Date(now.getTime() - RESULTS_WINDOW_DAYS * 86_400_000).toISOString();
  const count = (table: string, build: (q: ReturnType<SupabaseClient["from"]>["select"] extends (...a: never[]) => infer R ? R : never) => PromiseLike<Counted>) =>
    safe(() => build(db.from(table).select("id", { count: "exact", head: true }) as never), { count: null, error: true } as Counted).then(num);
  const empty = { data: null, error: true } as { data: unknown[] | null; error: unknown };

  const [publicationsPublished, publicationsFailed, blogPublished, blogWritten, reviewsNew, reviewRepliesPublished, reviewRequestsSent, reviewSettings,
    leadsReceived, leadsReplied, leadsWaitingRows, leadsWon, leadSettings, adsChanges, adsAutopilotClients, adsPendingRecommendations,
    prospectionSent, prospectionReplied, monitoringResolved, monitoringOpen, recommendationsDecided, recommendationsPendingRows, clients] = await Promise.all([
    count("publication_deliveries", (q) => q.eq("status", "published").gte("published_at", since)),
    count("publication_deliveries", (q) => q.eq("status", "failed").gte("updated_at", since)),
    count("blog_articles", (q) => q.not("published_at", "is", null).gte("published_at", since)),
    safe(() => db.from("audit_logs").select("metadata").eq("action", "blog_agent.article_written").gte("created_at", since).limit(500), empty),
    count("google_reviews", (q) => q.gte("first_seen_at", since)),
    count("google_reviews", (q) => q.gte("published_at", since)),
    count("google_review_requests", (q) => q.gte("sent_at", since)),
    safe(() => db.from("google_review_settings").select("client_id,enabled,last_sync_error").eq("enabled", true).limit(500), empty),
    count("leads", (q) => q.gte("received_at", since).neq("state", "spam")),
    count("leads", (q) => q.gte("received_at", since).not("first_reply_at", "is", null)),
    safe(() => db.from("leads").select("received_at").in("state", ["new", "ready"]).is("first_reply_at", null).gte("received_at", since).order("received_at", { ascending: true }).limit(200), empty),
    safe(() => db.from("leads").select("won_amount_eur").gte("won_at", since).limit(500), empty),
    safe(() => db.from("lead_settings").select("client_id,enabled,notify_email").eq("enabled", true).limit(500), empty),
    safe(() => db.from("ads_autopilot_changes").select("evidence").eq("status", "applied").gte("applied_at", since).limit(1000), empty),
    count("ads_autopilot_settings", (q) => q.neq("mode", "off")),
    count("recommendations", (q) => q.eq("status", "pending").in("payload->>kind", ["wasted_terms", "excluded_terms"])),
    count("acquisition_messages", (q) => q.gte("sent_at", since)),
    count("acquisition_messages", (q) => q.gte("replied_at", since)),
    count("incidents", (q) => q.eq("source", "monitoring").gte("resolved_at", since)),
    count("incidents", (q) => q.eq("source", "monitoring").eq("status", "open")),
    count("recommendations", (q) => q.neq("status", "pending").gte("updated_at", since)),
    safe(() => db.from("recommendations").select("created_at").eq("status", "pending").order("created_at", { ascending: true }).limit(500), empty),
    safe(() => db.from("clients").select("id,name").limit(500), empty),
  ]);

  const names = new Map(((clients.error ? [] : clients.data ?? []) as { id: string; name: string }[]).map((c) => [c.id, c.name]));
  const rows = <T>(r: { data: unknown[] | null; error: unknown }) => (r.error ? null : (r.data ?? []) as T[]);
  const written = rows<{ metadata: { target_query?: unknown } | null }>(blogWritten);
  const waiting = rows<{ received_at: string }>(leadsWaitingRows);
  const won = rows<{ won_amount_eur: number | string | null }>(leadsWon);
  const settings = rows<{ client_id: string; notify_email: string | null }>(leadSettings);
  const changes = rows<{ evidence: { cost?: unknown } | null }>(adsChanges);
  const reviews = rows<{ client_id: string; last_sync_error: string | null }>(reviewSettings);
  const pending = rows<{ created_at: string }>(recommendationsPendingRows);
  const oldest = waiting?.[0] ? (now.getTime() - Date.parse(waiting[0].received_at)) / 3_600_000 : 0;

  const counts: ResultsCounts = {
    publicationsPublished, publicationsFailed, blogPublished,
    blogTargeted: written ? written.filter((r) => typeof r.metadata?.target_query === "string" && r.metadata.target_query).length : null,
    reviewsNew, reviewRepliesPublished, reviewRequestsSent,
    reviewSyncErrors: reviews ? reviews.filter((r) => r.last_sync_error).map((r) => ({ client: names.get(r.client_id) ?? "Client", error: String(r.last_sync_error).slice(0, 80) })) : null,
    leadsReceived, leadsReplied,
    // Demande sans réponse depuis plus d'une heure : l'Agent Leads promet une réponse en quelques minutes.
    leadsWaiting: waiting ? { count: waiting.filter((r) => now.getTime() - Date.parse(r.received_at) > 3_600_000).length, oldestHours: oldest } : null,
    leadsWonEur: won ? won.reduce((sum, r) => sum + (Number(r.won_amount_eur) || 0), 0) : null,
    leadsAlertMissing: settings ? settings.filter((s) => !s.notify_email).map((s) => names.get(s.client_id) ?? "Client") : null,
    adsChangesApplied: changes ? changes.length : null,
    adsWastedCostCut: changes ? Math.round(changes.reduce((sum, r) => sum + (Number(r.evidence?.cost) || 0), 0) * 100) / 100 : null,
    adsAutopilotClients, adsPendingRecommendations,
    prospectionSent, prospectionReplied, monitoringResolved, monitoringOpen,
    recommendationsDecided, recommendationsPending: pending ? pending.length : null,
    recommendationsOldestDays: pending?.[0] ? Math.floor((now.getTime() - Date.parse(pending[0].created_at)) / 86_400_000) : null,
  };
  return { results: buildAgentResults(counts), since };
}
