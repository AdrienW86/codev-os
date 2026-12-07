import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { handoffToEmailProspecting } from "./handoff";
import { approveDrafts, cancelFollowUps } from "./send-service";
import {
  addBusinessDaysTo, assignDays, autoApproveAt, cycleDue, localDate, nextWindow, planCapacity, planPeriod, plannedIso, silentApprovalBlock,
  type BatchWindow,
} from "./monthly-plan";

// Prospection e-mail : cycle mensuel automatique (migration 20261240000000_acquisition_monthly_plan).
// Préparer un lot = répartir les brouillons sur 30 jours selon les paliers (et en rédiger d'autres si la capacité le
// permet). Valider en silence = approuver, à l'échéance de 5 jours, les brouillons propres que l'utilisateur n'a pas
// exclus. Rien n'est envoyé ici : l'envoi reste l'affaire de runProspectingSendTick et de ses verrous.
const db = () => getSupabaseServerClient() as unknown as SupabaseClient;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYSTEM: Actor = { kind: "system", worker: "acquisition-plan" };
type Admin = Actor & { kind: "admin" };
type Outcome = { ok: boolean; message: string };
type Workspace = { id: string; label: string; timezone: string; daily_send_limit: number; autopilot_enabled: boolean; autopilot_follow_up: boolean };
type Batch = BatchWindow & { id: string; status: string; auto_approve_at: string; follow_up: boolean };
const BATCH_COLUMNS = "id,period_start,period_end,status,auto_approve_at,follow_up";

export type PlanCycleResult = { prepared: number; planned: number; autoApproved: number };

const dateOf = (iso: string, timeZone: string) => localDate(new Date(iso), timeZone);

async function latestBatch(workspaceId: string): Promise<Batch | null> {
  const { data } = await db().from("acquisition_send_batches").select(BATCH_COLUMNS).eq("workspace_id", workspaceId).neq("status", "cancelled").order("period_start", { ascending: false }).limit(1);
  return ((data ?? []) as Batch[])[0] ?? null;
}

/** Charge déjà attendue dans la nouvelle période : relances planifiées et relances à venir des messages du lot précédent. */
async function expectedLoad(workspace: Workspace, window: BatchWindow, previous: Batch | null): Promise<Record<string, number>> {
  const load: Record<string, number> = {};
  const add = (date: string) => { if (date >= window.period_start && date <= window.period_end) load[date] = (load[date] ?? 0) + 1; };
  const followUps = await db().from("acquisition_messages").select("scheduled_for").eq("workspace_id", workspace.id).eq("state", "approved").eq("step", 2).not("scheduled_for", "is", null).limit(2000);
  for (const m of (followUps.data ?? []) as { scheduled_for: string }[]) add(dateOf(m.scheduled_for, workspace.timezone));
  if (previous?.follow_up) {
    const parents = await db().from("acquisition_messages").select("scheduled_for").eq("batch_id", previous.id).eq("step", 1).in("state", ["draft", "approved"]).not("scheduled_for", "is", null).limit(2000);
    for (const m of (parents.data ?? []) as { scheduled_for: string }[]) add(addBusinessDaysTo(dateOf(m.scheduled_for, workspace.timezone), 5));
  }
  return load;
}

async function warmupStart(workspace: Workspace): Promise<string | null> {
  const { data } = await db().from("acquisition_senders").select("warmup_started_at").eq("workspace_id", workspace.id).not("warmup_started_at", "is", null).limit(1);
  const started = ((data ?? []) as { warmup_started_at: string }[])[0]?.warmup_started_at;
  return started ? dateOf(started, workspace.timezone) : null;
}

/** Premiers messages libres (brouillons hors lot), dans l'ordre de création. */
async function freeDrafts(workspaceId: string, limit: number) {
  const { data } = await db().from("acquisition_messages").select("id").eq("workspace_id", workspaceId).eq("state", "draft").eq("step", 1).is("batch_id", null).order("created_at", { ascending: true }).limit(limit);
  return ((data ?? []) as { id: string }[]).map((m) => m.id);
}

/**
 * Prépare le lot d'une période : capacité calculée avec les paliers, brouillons existants d'abord, puis nouveaux
 * brouillons rédigés pour les prospects disponibles (adresse vérifiée, hors exclusions) si la capacité le permet.
 */
export async function prepareBatch(workspace: Workspace, kind: "first" | "next", now: Date): Promise<{ batchId: string; planned: number } | null> {
  const previous = await latestBatch(workspace.id);
  const window = nextWindow(kind, previous, localDate(now, workspace.timezone));
  const plan = planPeriod({ ...window, start: window.period_start, workspaceLimit: workspace.daily_send_limit, warmupStart: await warmupStart(workspace), followUp: workspace.autopilot_follow_up, load: await expectedLoad(workspace, window, previous) });
  const capacity = planCapacity(plan);
  let ids = await freeDrafts(workspace.id, capacity);
  if (ids.length < capacity) {
    // Nouveaux prospects de l'espace : rédaction personnalisée en tâche de fond (Agent Rédacteur prospection).
    const handoff = await handoffToEmailProspecting({ workspaceId: workspace.id, filter: {}, limit: Math.min(200, capacity - ids.length), personalize: true }).catch(() => null);
    if (handoff?.ok) ids = await freeDrafts(workspace.id, capacity);
  }
  const { data, error } = await db().from("acquisition_send_batches").insert({
    workspace_id: workspace.id, period_start: window.period_start, period_end: window.period_end, status: "pending_review",
    auto_approve_at: autoApproveAt(now), follow_up: workspace.autopilot_follow_up, planned_count: ids.length,
  }).select("id").single();
  if (error || !data) return null; // lot déjà créé par un passage concurrent (index unique) : rien de plus
  const batchId = (data as { id: string }).id;
  const days = assignDays(plan, ids.length);
  const byDay = new Map<string, string[]>();
  days.forEach((day, i) => byDay.set(day, [...(byDay.get(day) ?? []), ids[i]]));
  for (const [day, dayIds] of byDay) {
    await db().from("acquisition_messages").update({ batch_id: batchId, scheduled_for: plannedIso(day, workspace.timezone) }).eq("workspace_id", workspace.id).eq("state", "draft").is("batch_id", null).in("id", dayIds);
  }
  await writeAudit(SYSTEM, { action: "acquisition_batch.prepared", resource_type: "acquisition_workspace", resource_id: workspace.id, metadata: { batch_id: batchId, ...window, planned: ids.length, capacity } });
  return { batchId, planned: ids.length };
}

/** Valide en silence les brouillons propres d'un lot (échéance passée), sans toucher aux exclusions de l'utilisateur. */
async function approveBatchDrafts(workspace: Workspace, batch: Batch): Promise<number> {
  const { data } = await db().from("acquisition_messages").select("id,prospect_id,subject,body_text,draft_source,last_error").eq("batch_id", batch.id).eq("state", "draft").neq("draft_source", "ai_pending").limit(1000);
  const drafts = (data ?? []) as { id: string; prospect_id: string; subject: string; body_text: string; draft_source: string; last_error: string | null }[];
  if (!drafts.length) return 0;
  const names = await db().from("acquisition_prospects").select("id,company_name").in("id", drafts.map((d) => d.prospect_id));
  const company = new Map(((names.data ?? []) as { id: string; company_name: string }[]).map((p) => [p.id, p.company_name]));
  const eligible = drafts.filter((d) => !silentApprovalBlock(d, company.get(d.prospect_id))).map((d) => d.id);
  let approved = 0;
  for (let i = 0; i < eligible.length; i += 100) approved += (await approveDrafts(SYSTEM, workspace.id, eligible.slice(i, i + 100), { followUp: batch.follow_up })).approved.length;
  return approved;
}

/** Passage du planificateur : préparer les lots dus et valider les lots arrivés à échéance. */
export async function runSendPlanCycle(now = new Date()): Promise<PlanCycleResult> {
  const result: PlanCycleResult = { prepared: 0, planned: 0, autoApproved: 0 };
  const { data, error } = await db().from("acquisition_workspaces").select("id,label,timezone,daily_send_limit,autopilot_enabled,autopilot_follow_up").eq("autopilot_enabled", true).limit(20);
  if (error) return result; // migration 20261240000000 non appliquée : rien à faire
  for (const workspace of (data ?? []) as Workspace[]) {
    const latest = await latestBatch(workspace.id);
    const due = cycleDue(latest, localDate(now, workspace.timezone));
    if (due) {
      const prepared = await prepareBatch(workspace, due, now);
      if (prepared) { result.prepared++; result.planned += prepared.planned; }
    }
    // Échéance atteinte sans réponse : le lot est validé. Ensuite, chaque passage valide aussi les brouillons du lot
    // terminés plus tard (rédaction personnalisée achevée, correction faite) tant que la période n'est pas finie.
    const today = localDate(now, workspace.timezone);
    const { data: open } = await db().from("acquisition_send_batches").select(BATCH_COLUMNS).eq("workspace_id", workspace.id).in("status", ["pending_review", "approved"]).gte("period_end", today).lte("auto_approve_at", now.toISOString()).limit(5);
    for (const batch of (open ?? []) as Batch[]) {
      if (batch.status === "pending_review") {
        await db().from("acquisition_send_batches").update({ status: "approved", approved_at: now.toISOString(), approved_by: "auto:sans-reponse-5-jours", updated_at: now.toISOString() }).eq("id", batch.id).eq("status", "pending_review");
        await writeAudit(SYSTEM, { action: "acquisition_batch.auto_approved", resource_type: "acquisition_workspace", resource_id: workspace.id, metadata: { batch_id: batch.id } });
      }
      result.autoApproved += await approveBatchDrafts(workspace, batch);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// Actions de l'administrateur (boîte d'envoi).

/** Valide les e-mails cochés : ils partent le jour prévu par le plan (ou au prochain créneau s'ils sont hors plan). */
export async function validateSelection(actor: Admin, workspaceId: string, ids: string[]): Promise<Outcome> {
  if (!UUID.test(workspaceId)) return { ok: false, message: "Espace invalide." };
  const { data } = await db().from("acquisition_workspaces").select("autopilot_follow_up").eq("id", workspaceId).maybeSingle();
  const followUp = (data as { autopilot_follow_up?: boolean } | null)?.autopilot_follow_up ?? true;
  return (await approveDrafts(actor, workspaceId, ids, { followUp })).outcome;
}

/** Exclut les e-mails cochés (brouillons ou planifiés pas encore partis) ; leur relance est annulée aussi. */
export async function excludeSelection(actor: Admin, workspaceId: string, ids: string[]): Promise<Outcome> {
  const unique = [...new Set(ids.filter((id) => UUID.test(id)))].slice(0, 500);
  if (!UUID.test(workspaceId) || !unique.length) return { ok: false, message: "Aucun e-mail sélectionné." };
  const { data, error } = await db().from("acquisition_messages").update({ state: "cancelled", cancelled_reason: "excluded" }).eq("workspace_id", workspaceId).in("state", ["draft", "approved"]).in("id", unique).select("id");
  if (error) return { ok: false, message: "Exclusion impossible." };
  for (const row of (data ?? []) as { id: string }[]) await cancelFollowUps(row.id, "excluded");
  await writeAudit(actor, { action: "acquisition_message.excluded", resource_type: "acquisition_workspace", resource_id: workspaceId, metadata: { count: data?.length ?? 0 } });
  return { ok: true, message: `${data?.length ?? 0} e-mail(s) exclu(s) : ils ne partiront pas.` };
}

/**
 * Active ou coupe le cycle automatique. Activer = consentement à la validation en silence (5 jours sans réponse) ;
 * le premier lot est préparé tout de suite. Couper ne retire aucune validation déjà faite.
 */
export async function setAutopilot(actor: Admin, workspaceId: string, input: { enabled: boolean; followUp: boolean }): Promise<Outcome> {
  if (!UUID.test(workspaceId)) return { ok: false, message: "Espace invalide." };
  const now = new Date();
  const { data, error } = await db().from("acquisition_workspaces").update({
    autopilot_enabled: input.enabled, autopilot_follow_up: input.followUp, autopilot_enabled_at: input.enabled ? now.toISOString() : null, updated_at: now.toISOString(),
  }).eq("id", workspaceId).select("id,label,timezone,daily_send_limit,autopilot_enabled,autopilot_follow_up").maybeSingle();
  if (error || !data) return { ok: false, message: "Migration 20261240000000_acquisition_monthly_plan à appliquer." };
  await writeAudit(actor, { action: input.enabled ? "acquisition_autopilot.enabled" : "acquisition_autopilot.disabled", resource_type: "acquisition_workspace", resource_id: workspaceId, metadata: { follow_up: input.followUp } });
  if (!input.enabled) {
    // Les lots en attente de relecture ne seront plus validés en silence.
    await db().from("acquisition_send_batches").update({ status: "cancelled", updated_at: now.toISOString() }).eq("workspace_id", workspaceId).eq("status", "pending_review");
    await db().from("acquisition_messages").update({ batch_id: null }).eq("workspace_id", workspaceId).eq("state", "draft").not("batch_id", "is", null);
    return { ok: true, message: "Cycle automatique coupé : plus rien n'est validé sans vous. Les e-mails déjà validés restent planifiés." };
  }
  const workspace = data as Workspace;
  const due = cycleDue(await latestBatch(workspaceId), localDate(now, workspace.timezone));
  const prepared = due ? await prepareBatch(workspace, due, now) : null;
  return { ok: true, message: prepared
    ? `Cycle automatique activé : ${prepared.planned} e-mail(s) planifié(s) sur 30 jours. Sans action de votre part, ils seront validés dans 5 jours.`
    : "Cycle automatique activé." };
}
