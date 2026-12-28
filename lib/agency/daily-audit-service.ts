import "server-only";
// Audit quotidien : lecture de l'état de chaque client suivi (au moins un service souscrit) et notification unique de
// 12 h (heure de Paris). Lecture seule, sauf la ligne de notification du jour (idempotente).
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { buildClientServicesView } from "@/lib/services/client-view";
import type { ServiceId } from "@/lib/services/catalog";
import { loadServiceLines } from "./service-lines-service";
import { loadPaymentsOverview } from "@/lib/finance/qonto";
import { countDraftsByClient } from "@/lib/finance/qonto-billing";
import { LEAD_WAIT_DAYS, auditClient, auditTotals, dailyAuditDayPrefix, dailyAuditDue, dailyAuditKey, type ClientAudit } from "./daily-audit";

const db = () => getSupabaseServerClient();
const countBy = (rows: readonly { client_id: string | null }[] | null) => {
  const out = new Map<string, number>();
  for (const row of rows ?? []) if (row.client_id) out.set(row.client_id, (out.get(row.client_id) ?? 0) + 1);
  return out;
};

/** Audit de tous les clients suivis, ceux qui ont un problème d'abord. */
export async function loadDailyAudit(now = new Date()): Promise<ClientAudit[]> {
  const hourAgo = new Date(now.getTime() - 3_600_000).toISOString(), leadWindow = new Date(now.getTime() - LEAD_WAIT_DAYS * 86_400_000).toISOString();
  const [clients, services, images, recommendations, actions, payments, leads, drafts] = await Promise.all([
    db().from("clients").select("id,name").order("name"),
    db().from("client_services").select("client_id,service_type,status,service_key,lifecycle"),
    db().from("publication_generated_images").select("client_id").eq("status", "pending_review").limit(1000),
    db().from("recommendations").select("client_id").eq("status", "pending").limit(2000),
    db().from("actions").select("client_id").eq("status", "pending_approval").limit(1000),
    loadPaymentsOverview(now).catch(() => null),
    db().from("leads").select("client_id").in("state", ["new", "ready"]).is("first_reply_at", null).lte("received_at", hourAgo).gte("received_at", leadWindow).limit(1000),
    countDraftsByClient().catch(() => new Map<string, number>()),
  ]);
  if (clients.error || services.error) throw new Error("daily audit read");
  const byClient = new Map<string, { service_type: string; status: string; service_key: string | null; lifecycle: string | null }[]>();
  for (const row of (services.data ?? []) as { client_id: string; service_type: string; status: string; service_key: string | null; lifecycle: string | null }[])
    byClient.set(row.client_id, [...(byClient.get(row.client_id) ?? []), row]);
  const pendingImages = countBy(images.error ? null : images.data as { client_id: string | null }[]);
  const pendingRecommendations = countBy(recommendations.error ? null : recommendations.data as { client_id: string | null }[]);
  const pendingActions = countBy(actions.error ? null : actions.data as { client_id: string | null }[]);
  const leadsWaiting = countBy(leads.error ? null : leads.data as { client_id: string | null }[]);

  const audits: ClientAudit[] = [];
  for (const client of (clients.data ?? []) as { id: string; name: string }[]) {
    const view = buildClientServicesView({ services: byClient.get(client.id) ?? [], agents: [], assignedAgentIds: new Set() });
    const subscribed = new Set(view.services.filter((s) => s.status !== "not-subscribed").map((s) => s.id as ServiceId));
    const payment = payments?.byClient.get(client.id) ?? null;
    // Un client sans service suivi n'apparaît que s'il a une facture Qonto en retard.
    const billingDrafts = drafts.get(client.id) ?? 0;
    if (!subscribed.size && payment?.state !== "late" && !billingDrafts) continue;
    const lines = subscribed.size ? await loadServiceLines(client.id, subscribed, now).catch(() => []) : [];
    audits.push(auditClient(client, lines, {
      pendingImages: pendingImages.get(client.id) ?? 0,
      pendingRecommendations: pendingRecommendations.get(client.id) ?? 0,
      pendingActions: pendingActions.get(client.id) ?? 0,
      leadsWaiting: leadsWaiting.get(client.id) ?? 0,
      payment,
      billingDrafts,
    }));
  }
  return audits.sort((a, b) => b.problems.length - a.problems.length || a.name.localeCompare(b.name, "fr"));
}

export type DailyAuditNotice = "not_due" | "already" | "sent" | "failed";

/** Passage du planificateur : à partir de 12 h (Paris), une seule notification par jour avec les comptes de l'audit. */
export async function runDailyAuditNotice(now = new Date()): Promise<DailyAuditNotice> {
  const day = dailyAuditDue(now);
  if (!day) return "not_due";
  const existing = await db().from("admin_notifications").select("id").like("event_key", `${dailyAuditDayPrefix(day)}%`).limit(1);
  if (existing.error) return "failed";
  if (existing.data?.length) return "already";
  const totals = auditTotals(await loadDailyAudit(now));
  const r = await db().from("admin_notifications").upsert({ event_key: dailyAuditKey(day, totals.problems, totals.clients), category: "daily_audit", href: "/audit" } as never, { onConflict: "event_key", ignoreDuplicates: true }).select("id");
  return r.error ? "failed" : r.data?.length ? "sent" : "already";
}
