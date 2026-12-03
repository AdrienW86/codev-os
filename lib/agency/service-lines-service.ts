import "server-only";
// Lecture des faits d'un client pour l'écran « Services du client » (lecture seule, chaque lecture est facultative :
// une table absente ou illisible donne un fait vide, jamais une valeur inventée).
import { getSupabaseServerClient } from "@/lib/supabase/server";
import type { ServiceId } from "@/lib/services/catalog";
import { buildServiceLines, type ServiceLine, type ServiceLineFacts } from "./service-lines";

const DAY = 86_400_000;

export async function loadServiceLines(clientId: string, subscribed: ReadonlySet<ServiceId>, now = new Date()): Promise<ServiceLine[]> {
  const db = getSupabaseServerClient();
  const optional = async <T,>(query: PromiseLike<{ data: T | null; error: unknown }>) => { try { const r = await query; return r.error ? null : r.data; } catch { return null; } };
  const since = new Date(now.getTime() - 60 * DAY).toISOString(), soon = new Date(now.getTime() + 7 * DAY).toISOString(), recent = new Date(now.getTime() - 7 * DAY).toISOString();
  const results = await Promise.all([
    optional(db.from("clients").select("website").eq("id", clientId).maybeSingle()),
    optional(db.from("client_connections").select("provider,status").eq("client_id", clientId)),
    optional(db.from("metric_snapshots").select("provider,fetched_at").eq("client_id", clientId).gte("fetched_at", since).order("fetched_at", { ascending: false }).limit(1000)),
    optional(db.from("automations").select("run_type,client_id,next_run_at,last_run_at").eq("status", "active")),
    optional(db.from("performance_audits").select("analyzed_at").eq("client_id", clientId).order("analyzed_at", { ascending: false }).limit(1).maybeSingle()),
    optional(db.from("local_seo_snapshots").select("fetched_at").eq("client_id", clientId).order("fetched_at", { ascending: false }).limit(1).maybeSingle()),
    optional(db.from("google_review_settings").select("enabled,last_sync_at,last_sync_error").eq("client_id", clientId).maybeSingle()),
    optional(db.from("ads_autopilot_settings").select("mode").eq("client_id", clientId).maybeSingle()),
    optional(db.from("incidents").select("source").eq("client_id", clientId).neq("status", "resolved").limit(500)),
    optional(db.from("publication_client_settings").select("client_id").eq("client_id", clientId).maybeSingle()),
    optional(db.from("publication_deliveries").select("id").eq("client_id", clientId).eq("status", "scheduled").lte("scheduled_for", soon).limit(1000)),
    optional(db.from("publication_deliveries").select("id").eq("client_id", clientId).in("status", ["failed", "blocked", "uncertain"]).gte("updated_at", recent).limit(1000)),
    optional(db.from("publication_deliveries").select("published_at").eq("client_id", clientId).eq("status", "published").order("published_at", { ascending: false }).limit(1).maybeSingle()),
    optional(db.from("acquisition_workspaces").select("id").eq("client_id", clientId).limit(50)),
  ]) as unknown[];
  type Rows<T> = T[] | null;
  const [client, connections, snapshots, automations, audit, localSeo, reviews, autopilot, incidents, pubSettings, scheduled, failed, published, workspaces] = results as [
    { website: string | null } | null, Rows<{ provider: string; status: string }>, Rows<{ provider: string; fetched_at: string }>, Rows<ServiceLineFacts["automations"][number]>,
    { analyzed_at: string } | null, { fetched_at: string } | null, { enabled: boolean; last_sync_at: string | null; last_sync_error: string | null } | null, { mode: string } | null,
    Rows<{ source: string }>, unknown, Rows<unknown>, Rows<unknown>, { published_at: string | null } | null, Rows<{ id: string }>,
  ];
  const workspaceIds = (workspaces ?? []).map((row) => row.id);
  const lastMessage = workspaceIds.length ? await optional(db.from("acquisition_messages").select("created_at").in("workspace_id", workspaceIds).order("created_at", { ascending: false }).limit(1).maybeSingle()) : null;

  const lastByProvider: Record<string, string | null> = {};
  for (const row of snapshots ?? []) if (row.provider && !(row.provider in lastByProvider)) lastByProvider[row.provider] = row.fetched_at;
  const openIncidents: Record<string, number> = {};
  for (const row of incidents ?? []) openIncidents[row.source] = (openIncidents[row.source] ?? 0) + 1;
  const facts: ServiceLineFacts = {
    clientId, website: client?.website ?? null, subscribed,
    connections: Object.fromEntries((connections ?? []).map((row) => [row.provider, row.status])),
    snapshots: lastByProvider,
    automations: (automations ?? []).filter((row) => row.client_id === null || row.client_id === clientId),
    lastPerformanceAudit: audit?.analyzed_at ?? null,
    localSeoAt: localSeo?.fetched_at ?? null,
    reviews: reviews ? { enabled: Boolean(reviews.enabled), lastSyncAt: reviews.last_sync_at ?? null, lastError: reviews.last_sync_error ?? null } : null,
    adsAutopilotMode: autopilot?.mode ?? null,
    openIncidents,
    publication: { configured: Boolean(pubSettings), scheduledNext7Days: (scheduled ?? []).length, failedDeliveries: (failed ?? []).length, lastPublishedAt: published?.published_at ?? null },
    prospection: { workspaces: workspaceIds.length, lastMessageAt: (lastMessage as { created_at?: string } | null)?.created_at ?? null },
  };
  return buildServiceLines(facts, now);
}
