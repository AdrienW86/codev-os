import "server-only";
// Décisions automatiques du planificateur (étape auto_decisions) : ce qui n'est pas crucial n'attend plus l'administrateur.
// Aujourd'hui : rapports internes hebdomadaires et mensuels « à relire ». Le plus récent de chaque client et type est
// approuvé au nom du planificateur ; les plus anciens, remplacés, sont archivés. Rien n'est envoyé : l'envoi d'un rapport
// au client reste une action de l'administrateur. Les rapports Google Ads (envoi récurrent automatique possible après
// approbation) ne sont jamais touchés ici : ils restent une confirmation cruciale.
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { planReportDecisions } from "./inbox";
import { incidentIdOf, planRecommendationClosures } from "@/lib/recommendations/lifecycle";

export const AUTO_DECISIONS_ACTOR: Actor = { kind: "system", worker: "auto-decisions" };
const LIMIT = 200;

export type AutoDecisionsSummary = { approved: number; archived: number; failed: number; recommendationsClosed?: number };

type ReportRow = { id: string; client_id: string | null; kind: string; period_start: string; version: number };

export async function runAutoDecisions(now = new Date()): Promise<AutoDecisionsSummary> {
  const db = getSupabaseServerClient();
  const summary: AutoDecisionsSummary = { approved: 0, archived: 0, failed: 0 };
  const { data, error } = await db.from("reports").select("id,client_id,kind,period_start,version").eq("status", "ready_for_review").in("kind", ["weekly", "monthly"]).limit(LIMIT);
  if (error || !data) throw new Error("reports read");
  const plan = planReportDecisions(data as ReportRow[]);
  const at = now.toISOString();
  for (const report of plan.archive) {
    const r = await db.from("reports").update({ status: "archived", archived_at: at }).eq("id", report.id).eq("status", "ready_for_review").eq("version", report.version).select("id");
    if (r.error || !r.data?.length) { summary.failed++; continue; }
    summary.archived++;
    await writeAudit(AUTO_DECISIONS_ACTOR, { action: "report.auto_archived", resource_type: "report", resource_id: report.id, metadata: { reason: "superseded" } }).catch(() => undefined);
  }
  for (const report of plan.approve) {
    const r = await db.from("reports").update({ status: "approved", approved_at: at, approved_by: "system:auto-decisions", approved_version: report.version })
      .eq("id", report.id).eq("status", "ready_for_review").eq("version", report.version).select("id");
    if (r.error || !r.data?.length) { summary.failed++; continue; }
    summary.approved++;
    await writeAudit(AUTO_DECISIONS_ACTOR, { action: "report.auto_approved", resource_type: "report", resource_id: report.id, metadata: { version: report.version } }).catch(() => undefined);
  }
  summary.recommendationsClosed = await closeSettledRecommendations(now).catch(() => { summary.failed++; return 0; });
  return summary;
}

/** Recommandations dont le problème a disparu (incident résolu) ou restées sans décision 30 jours : archivées. */
async function closeSettledRecommendations(now: Date): Promise<number> {
  const db = getSupabaseServerClient();
  const { data, error } = await db.from("recommendations").select("id,created_at,payload").eq("status", "pending").order("created_at", { ascending: true }).limit(LIMIT);
  if (error || !data) throw new Error("recommendations read");
  const rows = data.map((row) => ({ id: row.id as string, created_at: row.created_at as string, incident_id: incidentIdOf(row.payload) }));
  const ids = [...new Set(rows.map((row) => row.incident_id).filter((id): id is string => Boolean(id)))];
  const incidents = ids.length ? await db.from("incidents").select("id,status").in("id", ids) : { data: [], error: null };
  if (incidents.error) throw new Error("incidents read");
  let closed = 0;
  for (const item of planRecommendationClosures(rows, (incidents.data ?? []) as { id: string; status: string }[], now)) {
    const r = await db.from("recommendations").update({ status: "archived" }).eq("id", item.id).eq("status", "pending").select("id");
    if (r.error || !r.data?.length) continue;
    closed++;
    await writeAudit(AUTO_DECISIONS_ACTOR, { action: "recommendation.auto_archived", resource_type: "recommendation", resource_id: item.id, metadata: { reason: item.reason } }).catch(() => undefined);
  }
  return closed;
}
