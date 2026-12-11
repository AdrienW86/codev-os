import "server-only";
// Rapports : collecte ciblée, génération versionnée, approbation, envoi (désactivé sans fournisseur e-mail).
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { describeAction } from "@/lib/actions/registry";
import { buildReport, periodLabel, previousPeriod, type Period, type RecurringReportKind, type ReportInput } from "@/lib/reports/build";
import { requireAdmin } from "@/lib/require-admin";
import { reportEmailPreview, recipientSchema } from "@/lib/reports/email-preview";
import { clientReportPdfFilename, renderClientReportPdf } from "@/lib/reports/pdf";
import { ProviderError } from "@/lib/providers/errors";
import { requireReportVersionStorage } from "./version-storage";
import { synthesizeReport } from "./synthesis-service";
import { buildClientBilan } from "@/lib/reports/bilan";
import { emailSendingStatus, sendEmail } from "@/lib/providers/email";
import { EMAIL_LOGO_BASE64, EMAIL_LOGO_CID, EMAIL_LOGO_FILENAME } from "@/lib/reports/email-logo";
import type { Json } from "@/lib/supabase/database.types";
import type { ReportKind, ReportRow, ReportStatus } from "@/lib/supabase/core.types";
import { syncVercelAnalytics } from "@/lib/vercel-analytics/sync";
import { addDays, dayCount, normalizeProperty } from "@/lib/integrations/search-console/model";
import { gatherReportDocuments, type DocumentAccess } from "@/lib/reports/documents/gather";
import { clientDocuments, reportDocumentLabels, type ReportDocumentKey } from "@/lib/reports/documents/model";
import { documentPdfFilename, renderReportDocumentPdf } from "@/lib/reports/documents/pdf";
import { documentsSummary } from "@/lib/reports/documents/build";
import { gatherReportExtras } from "@/lib/reports/extras-service";

const db = () => getSupabaseServerClient();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const day = /^\d{4}-\d{2}-\d{2}$/;
const fail = (what: string): never => { throw new Error(`report ${what}`); };

export async function gatherReportInput(clientId: string, period: Period): Promise<ReportInput> {
  const supabase = db();
  await syncVercelAnalytics(clientId, period).catch(() => ({ ok: false as const, reason: "unavailable" as const }));
  const since = `${period.start}T00:00:00Z`;
  const until = new Date(`${period.end}T00:00:00Z`);
  until.setUTCDate(until.getUTCDate() + 1);
  const end = until.toISOString();
  const [client, projects, tasks, publications, recommendations, actions, incidents, runs, checks, metrics] = await Promise.all([
    supabase.from("clients").select("id,name").eq("id", clientId).maybeSingle(),
    supabase.from("projects").select("name,status,progress").eq("client_id", clientId).limit(100),
    supabase.from("tasks").select("title,status,priority,due_date,completed_at,created_at").eq("client_id", clientId).limit(500),
    supabase.from("publications").select("subject,status,updated_at,target_date").eq("client_id", clientId).is("archived_at", null).gte("updated_at", since).limit(300),
    supabase.from("recommendations").select("title,status,severity,created_at").eq("client_id", clientId).order("created_at", { ascending: false }).limit(200),
    supabase.from("actions").select("action_type,parameters,status,created_at,executed_at").eq("client_id", clientId).order("created_at", { ascending: false }).limit(200),
    supabase.from("incidents").select("title,status,severity,detected_at,resolved_at").eq("client_id", clientId).order("detected_at", { ascending: false }).limit(200),
    supabase.from("agent_runs").select("status,started_at,agent:agents(name)").eq("client_id", clientId).gte("started_at", since).lt("started_at", end).limit(500),
    supabase.from("site_checks").select("ok,response_ms,checked_at").eq("client_id", clientId).gte("checked_at", since).lt("checked_at", end).limit(5000),
    supabase.from("metric_snapshots").select("provider,metric_key,period_start,period_end,data").eq("client_id", clientId).neq("provider", "google-analytics").lte("period_start", period.end).gte("period_end", period.start).limit(100),
  ]);
  for (const result of [client, projects, tasks, publications, recommendations, actions, incidents, runs, checks, metrics]) if (result.error) fail("read");
  if (!client.data) fail("client");
  const [searchConsole, extras] = await Promise.all([gatherSearchConsoleHistory(clientId, period), gatherReportExtras(clientId, period)]);
  return {
    client: client.data, period, searchConsole, extras,
    projects: projects.data ?? [], tasks: tasks.data ?? [], publications: publications.data ?? [],
    recommendations: recommendations.data ?? [],
    actions: (actions.data ?? []).map((item) => ({ label: describeAction(item.action_type, item.parameters), status: item.status, created_at: item.created_at, executed_at: item.executed_at })),
    incidents: incidents.data ?? [],
    runs: (runs.data ?? []).map((item) => ({ agent: (item.agent as { name?: string } | null)?.name ?? "Agent", status: item.status, started_at: item.started_at })),
    siteChecks: checks.data ?? [],
    metrics: (metrics.data ?? []).flatMap((item) => {
      if (item.provider === "vercel" && item.metric_key === "web_analytics" && (item.period_start !== period.start || item.period_end !== period.end)) return [];
      return [{ provider: item.provider, metric_key: item.metric_key, period_start: item.period_start, period_end: item.period_end, data: (item.data ?? {}) as Record<string, unknown> }];
    }),
  };
}

/** Historique quotidien Search Console de la propriété actuellement associée au client (jamais celle d'un autre client). */
async function gatherSearchConsoleHistory(clientId: string, period: Period): Promise<ReportInput["searchConsole"]> {
  const supabase = db();
  const { data: connection, error } = await supabase.from("client_connections").select("metadata").eq("client_id", clientId).eq("provider", "search-console").maybeSingle();
  if (error) return null;
  const property = normalizeProperty((connection?.metadata as Record<string, unknown> | null)?.property);
  if (!property) return null;
  const length = dayCount(period);
  const history = (columns: string) => supabase.from("search_console_daily_metrics").select(columns).eq("client_id", clientId).eq("property", property)
    .gte("date", addDays(period.start, -length)).lte("date", period.end).order("date", { ascending: true }).limit(800);
  type Day = { date: string; clicks: number; impressions: number; position: number | null; ai_clicks?: number | null; ai_impressions?: number | null };
  let result = await history("date,clicks,impressions,position,ai_clicks,ai_impressions");
  // Colonnes IA absentes (migration 20261247000000 non appliquée) : rapport sans la ligne IA plutôt qu'en échec.
  if (result.error) result = await history("date,clicks,impressions,position");
  // Table absente (migration non appliquée) : le rapport se génère sans section Search Console plutôt que d'échouer.
  if (result.error) return null;
  return { property, days: ((result.data ?? []) as unknown as Day[]).map((row) => ({ date: row.date, clicks: row.clicks, impressions: row.impressions, position: row.position, aiClicks: row.ai_clicks ?? null, aiImpressions: row.ai_impressions ?? null })) };
}

export type GenerateResult = { status: "created" | "updated" | "frozen"; id: string; version: number };

/** Génère (ou régénère en nouvelle version) le rapport d'une période. Un rapport envoyé ou archivé n'est jamais modifié. */
export async function generateReport(actor: Actor, input: { clientId: string; kind: RecurringReportKind; today: string; period?: Period; lease?: { jobId: string; worker: string }; service?: ReportDocumentKey | null; custom?: boolean }): Promise<GenerateResult> {
  if (!uuid.test(input.clientId)) fail("client");
  await requireReportVersionStorage();
  const period = input.period ?? previousPeriod(input.kind, input.today);
  const data = await gatherReportInput(input.clientId, period);
  const built = buildReport(input.kind, data, input.today);
  // Rapport complet : un document par agent branché (PDF joint à l'e-mail). Google Ads n'est lu qu'avec une session
  // administrateur ou le bail du job de génération ; sans l'un ni l'autre, il est signalé comme non inclus.
  const access: DocumentAccess | null = actor.kind === "admin" ? { kind: "admin" } : input.lease ? { kind: "system", lease: input.lease } : null;
  const gathered = await gatherReportDocuments(input.clientId, period, data, access ?? { kind: "system", lease: { jobId: "", worker: "" } });
  // Rapport d'un seul service (envoi manuel) : seul le document de ce service est joint.
  if (input.service) gathered.documents = gathered.documents.filter((document) => document.key === input.service);
  if (gathered.documents.length) {
    (built.client as typeof built.client & { documents?: unknown }).documents = gathered.documents;
    built.client.empty = false;
    built.internal.empty = false;
    built.client.summary = documentsSummary(gathered.documents).slice(0, 4000);
  }
  // Rapport mensuel : synthèse rédigée par l'Agent Rapport à partir des seules lignes du rapport client (chiffres
  // vérifiés). Refusée ou indisponible : le résumé calculé reste. Le rapport reste « à valider » avant tout envoi.
  if (input.custom) built.title = `${input.service ? `Rapport ${reportDocumentLabels[input.service]}` : "Rapport global"} — ${data.client?.name ?? ""} — ${periodLabel("custom", period)}`.slice(0, 200);
  if (input.kind === "monthly" && !built.client.empty) {
    const computed = built.client.summary;
    const synthesis = await synthesizeReport(input.clientId, { clientName: data.client?.name ?? "", kind: input.kind, period, highlights: built.client.highlights,
      sections: built.client.sections, documents: gathered.documents.map((document) => ({ title: document.title, summary: document.summary })) });
    if (synthesis.summary) { built.client.summary = synthesis.summary; built.internal.sections.push({ title: "Synthèse rédigée par l’IA (à relire)", lines: [synthesis.summary, `Résumé calculé remplacé : ${computed}`] }); }
    else built.internal.sections.push({ title: "Synthèse IA", lines: [`Non utilisée : ${synthesis.reason}. Résumé calculé conservé.`] });
    // Agent Bilan client : le bilan du mois, premier document joint et corps de l'e-mail d'envoi. Il ne reprend que le
    // travail enregistré et les chiffres déjà calculés ; il suit la même approbation et le même envoi confirmé.
    const bilan = input.service ? null : buildClientBilan({ clientName: data.client?.name ?? "", period, input: data, client: built.client, documents: gathered.documents });
    if (bilan) {
      (built.client as typeof built.client & { documents?: unknown }).documents = [bilan, ...gathered.documents];
      built.internal.sections.push({ title: "Bilan client (à relire avant envoi)", lines: [bilan.summary, ...bilan.tables.flatMap((table) => table.rows.map((row) => row.join(" · "))), ...bilan.notes] });
    } else built.internal.sections.push({ title: "Bilan client", lines: ["Non préparé : aucune activité ni résultat à présenter sur la période."] });
  }
  built.internal.sections.push({ title: "Documents joints (un PDF par agent)", lines: [
    ...(gathered.documents.length ? gathered.documents.map((document) => `${reportDocumentLabels[document.key]} : ${document.summary}`) : ["Aucune source branchée pour ce client : rapport sans document joint."]),
    ...gathered.warnings,
  ] });
  const supabase = db();
  // Rapport à la demande (période ou service choisis) : toujours un nouveau rapport, jamais celui du mois ou de la semaine.
  const { data: existing, error } = input.custom ? { data: null, error: null } : await supabase.from("reports").select("id,status,version,client_content").eq("client_id", input.clientId).eq("kind", input.kind).eq("period_start", period.start).maybeSingle();
  if (error) fail("read");
  const now = new Date().toISOString();
  const content = { internal_content: built.internal as unknown as Json, client_content: built.client as unknown as Json, summary: built.client.summary.slice(0, 4000), title: built.title.slice(0, 200) };
  if (existing && ["sent", "archived"].includes(existing.status)) return { status: "frozen", id: existing.id, version: existing.version };
  if (existing) {
    const version = existing.version + 1;
    const { data: updated, error: updateError } = await supabase.from("reports").update({ ...content, version, status: "ready_for_review", generated_at: now, approved_at: null, approved_by: null, approved_version: null }).eq("id", existing.id).eq("version", existing.version).select("id");
    if (updateError) fail("update");
    if (!updated?.length) fail("stale version");
    await writeAudit(actor, { action: "report.regenerated", resource_type: "report", resource_id: existing.id, metadata: { version } });
    return { status: "updated", id: existing.id, version };
  }
  const { data: created, error: insertError } = await supabase.from("reports").insert({ client_id: input.clientId, kind: input.custom ? "custom" : input.kind, period_start: period.start, period_end: period.end, status: "ready_for_review", version: 1, generated_at: now, ...content, ...(input.custom ? { scope: { service: input.service ?? "all", start: period.start, end: period.end } as Json } : {}) }).select("id").single();
  if (insertError || !created) fail("insert");
  await writeAudit(actor, { action: "report.generated", resource_type: "report", resource_id: created!.id, metadata: { client_id: input.clientId, kind: input.custom ? "custom" : input.kind, period_start: period.start, ...(input.custom ? { service: input.service ?? "all" } : {}) } });
  return { status: "created", id: created!.id, version: 1 };
}

const columns = "id,client_id,kind,period_start,period_end,status,version,title,summary,internal_content,client_content,generated_at,approved_at,approved_by,approved_version,sent_at,archived_at,delivery,created_at,updated_at";
export type ReportRecord = ReportRow & { client: { id: string; name: string } | null };

/** Filtres : `from` / `to` portent sur la PÉRIODE COUVERTE (chevauchement), pas sur la date de génération. */
export async function listReports(filters: { status?: ReportStatus; kind?: ReportKind; clientId?: string; includeArchived?: boolean; from?: string; to?: string } = {}): Promise<ReportRecord[]> {
  let query = db().from("reports").select(`${columns},client:clients(id,name)`).order("period_start", { ascending: false }).limit(200);
  if (filters.status) query = query.eq("status", filters.status);
  else if (!filters.includeArchived) query = query.neq("status", "archived");
  if (filters.kind) query = query.eq("kind", filters.kind);
  if (filters.clientId && uuid.test(filters.clientId)) query = query.eq("client_id", filters.clientId);
  if (filters.from && day.test(filters.from)) query = query.gte("period_end", filters.from);
  if (filters.to && day.test(filters.to)) query = query.lte("period_start", filters.to);
  const { data, error } = await query;
  if (error) fail("list");
  return (data ?? []) as unknown as ReportRecord[];
}

export async function getReport(id: string) {
  if (!uuid.test(id)) return null;
  const { data, error } = await db().from("reports").select(`${columns},client:clients(id,name,email)`).eq("id", id).maybeSingle();
  if (error) fail("read");
  return data as unknown as (ReportRecord & { client: { id: string; name: string; email: string | null } | null }) | null;
}

export async function listReportVersions(id: string) {
  if (!uuid.test(id)) return [];
  const { data, error } = await db().from("report_versions").select("version,summary,created_by,created_at").eq("report_id", id).order("version", { ascending: false }).limit(50);
  if (error) fail("versions");
  return data ?? [];
}

export async function getReportDelivery(id: string, version: number) {
  await requireAdmin();
  if (!uuid.test(id)) return null;
  const { data, error } = await db().from("report_deliveries").select("state,created_at,updated_at").eq("report_id", id).eq("version", version).maybeSingle();
  if (["42P01", "PGRST205"].includes(error?.code ?? "")) return { state: "unavailable" };
  if (error) fail("delivery read");
  return data;
}

type Outcome = { ok: true } | { ok: false; message: string };

const kindLabels: Record<string, string> = { weekly: "Rapport hebdomadaire", monthly: "Rapport mensuel", google_ads: "Rapport Google Ads", custom: "Rapport" };
/** Contexte d'en-tête des PDF par agent (version client approuvée uniquement pour l'envoi). */
export function documentPdfContext(report: Pick<ReportRecord, "kind" | "version" | "status" | "approved_version" | "period_start" | "period_end"> & { client: { name: string } | null }) {
  return {
    clientName: report.client?.name ?? "Client", kindLabel: kindLabels[report.kind] ?? "Rapport",
    periodLabel: periodLabel(report.kind, { start: report.period_start, end: report.period_end }), version: report.version,
    finalized: report.approved_version === report.version && ["approved", "sent", "archived"].includes(report.status),
  };
}
/** Pièces jointes : un PDF par agent pour un rapport complet, sinon le PDF client historique. */
export function reportAttachments(report: ReportRecord) {
  const documents = clientDocuments(report.client_content);
  if (!documents.length) return [{ filename: clientReportPdfFilename(report), base64: renderClientReportPdf(report).toString("base64") }];
  const context = documentPdfContext(report);
  return documents.map((document) => ({ filename: documentPdfFilename(context, document, report.period_start), base64: renderReportDocumentPdf(context, document).toString("base64") }));
}

export async function approveReport(actor: Actor & { kind: "admin" }, id: string, expectedVersion: number): Promise<Outcome> {
  await requireAdmin();
  const report = await getReport(id);
  if (!report || report.status !== "ready_for_review" || report.version !== expectedVersion) return { ok: false, message: "Relisez la version actuelle avant de l’approuver." };
  const { data, error } = await db().from("reports").update({ status: "approved", approved_at: new Date().toISOString(), approved_by: actor.userId, approved_version: report.version }).eq("id", id).eq("version", report.version).eq("status", "ready_for_review").select("id");
  if (error) fail("approve");
  if (!data?.length) return { ok: false, message: "Le rapport a changé entre-temps : rechargez-le." };
  await writeAudit(actor, { action: "report.approved", resource_type: "report", resource_id: id, metadata: { version: report.version } });
  return { ok: true };
}

/** Modification de la synthèse client : nouvelle version, approbation invalidée. */
export async function editReportSummary(actor: Actor & { kind: "admin" }, id: string, summary: string): Promise<Outcome> {
  await requireAdmin();
  await requireReportVersionStorage();
  const text = summary.trim();
  if (!text || text.length > 4000) return { ok: false, message: "Synthèse vide ou trop longue (4 000 caractères maximum)." };
  const report = await getReport(id);
  if (!report || ["sent", "archived"].includes(report.status)) return { ok: false, message: "Ce rapport ne peut plus être modifié." };
  const clientContent = { ...(report.client_content as Record<string, unknown>), summary: text };
  const version = report.version + 1;
  const { data, error } = await db().from("reports").update({ client_content: clientContent as Json, summary: text, version, status: "ready_for_review", approved_at: null, approved_by: null, approved_version: null }).eq("id", id).eq("version", report.version).select("id");
  if (error) fail("edit");
  if (!data?.length) return { ok: false, message: "Le rapport a changé entre-temps : rechargez-le." };
  await writeAudit(actor, { action: "report.edited", resource_type: "report", resource_id: id, metadata: { version } });
  return { ok: true };
}

export async function archiveReport(actor: Actor & { kind: "admin" }, id: string): Promise<Outcome> {
  await requireAdmin();
  const report = await getReport(id);
  if (!report || report.status === "archived") return { ok: false, message: "Rapport introuvable ou déjà archivé." };
  const { error } = await db().from("reports").update({ status: "archived", archived_at: new Date().toISOString() }).eq("id", id);
  if (error) fail("archive");
  await writeAudit(actor, { action: "report.archived", resource_type: "report", resource_id: id, metadata: {} });
  return { ok: true };
}

/**
 * Envoi de la version APPROUVÉE. Sans fournisseur e-mail configuré ET activé (EMAIL_SENDING_ENABLED=true),
 * aucun e-mail n'est envoyé : l'administrateur peut seulement consigner un envoi manuel.
 */
export async function sendReport(actor: Actor & { kind: "admin" }, id: string, mode: "email" | "manual", preview: { version: number; recipient?: string; digest?: string; confirmed?: boolean }): Promise<Outcome> {
  await requireAdmin();
  return transportApprovedReport(actor, id, mode, preview);
}

/** Server-only transport shared with the scheduler. System sends require a transactional occurrence authorization. */
export async function transportApprovedReport(actor: Actor, id: string, mode: "email" | "manual", preview: { version: number; recipient?: string; digest?: string; confirmed?: boolean }, occurrenceId?: string, lease?: { jobId: string; worker: string }, monthlyAuto = false): Promise<Outcome> {
  if (actor.kind === "system" && !monthlyAuto && (mode !== "email" || !occurrenceId || !lease)) return { ok: false, message: "Autorisation d’échéance requise." };
  if (monthlyAuto && (actor.kind !== "system" || mode !== "email")) return { ok: false, message: "Envoi mensuel automatique : transport système par e-mail seulement." };
  const report = await getReport(id);
  if (!report || report.status !== "approved" || report.approved_version !== report.version || report.version !== preview.version) return { ok: false, message: "Seule la version approuvée et prévisualisée d’un rapport peut être envoyée." };
  const delivery: Record<string, unknown> = { mode: "manual", recorded_by: actor.kind === "system" ? "scheduler" : actor.userId };
  if (mode === "email") {
    const status = emailSendingStatus();
    if (!status.enabled) return { ok: false, message: status.reason };
    const parsed = recipientSchema.safeParse(preview.recipient);
    if (!parsed.success || !preview.confirmed || !report.client_id) return { ok: false, message: "Confirmez une adresse destinataire unique pour ce client." };
    const email = reportEmailPreview(report);
    if (email.digest !== preview.digest) return { ok: false, message: "Le contenu a changé : rechargez la prévisualisation." };
    // Render the same approved CLIENT version before claiming delivery. Never attach internal_content.
    let attachments: { filename: string; base64: string }[];
    try {
      attachments = reportAttachments(report);
    } catch {
      return { ok: false, message: "PDF client indisponible : aucun e-mail envoyé. Vérifiez le contenu du rapport." };
    }
    const token = crypto.randomUUID();
    const { data: claimed, error: claimError } = await (actor.kind === "system" && occurrenceId && !monthlyAuto
      ? db().rpc("codev_claim_recurring_delivery", { p_occurrence: occurrenceId, p_job: lease!.jobId, p_worker: lease!.worker, p_report_id: id, p_version: report.version, p_token: token, p_recipient: parsed.data, p_subject: email.subject, p_body: email.text, p_content: report.client_content })
      : db().rpc("codev_claim_report_delivery", { p_report_id: id, p_version: report.version, p_token: token, p_recipient: parsed.data, p_subject: email.subject, p_body: email.text, p_content: report.client_content }));
    if (claimError) return { ok: false, message: "Envoi indisponible : vérifiez la migration locale de suivi des envois." };
    if (!claimed) return { ok: false, message: "Une tentative existe déjà ou la version a changé. Aucun nouvel e-mail envoyé." };
    let providerId: string;
    try {
      providerId = (await sendEmail({ to: parsed.data, subject: email.subject, text: email.text, html: email.html, inline: [{ filename: EMAIL_LOGO_FILENAME, base64: EMAIL_LOGO_BASE64, contentId: EMAIL_LOGO_CID }], attachments, idempotencyKey: `report-${report.id}-v${report.version}` })).id;
    } catch (error) {
      // Network/timeouts and malformed success are ambiguous: never retry automatically.
      const definite = error instanceof ProviderError && ["unauthorized", "rate_limited", "rejected", "not_found"].includes(error.kind) && error.status !== null && error.status < 500 && error.status !== 409;
      await db().rpc("codev_finish_report_delivery", { p_report_id: id, p_version: report.version, p_token: token, p_state: definite ? "failed" : "uncertain", p_provider_id: null });
      return { ok: false, message: definite ? "Envoi refusé par le fournisseur. Cette tentative ne sera pas répétée automatiquement." : "Résultat d’envoi incertain. Vérifiez Resend avant toute intervention ; le rapport reste figé." };
    }
    const { data: finished, error: finishError } = await db().rpc("codev_finish_report_delivery", { p_report_id: id, p_version: report.version, p_token: token, p_state: "accepted", p_provider_id: providerId });
    if (finishError || !finished) return { ok: false, message: "Resend a accepté l’e-mail, mais la confirmation locale a échoué. Aucun nouvel envoi : vérifiez Resend." };
    await writeAudit(actor, { action: "report.email_accepted", resource_type: "report", resource_id: id, metadata: { version: report.version, mode } });
    return { ok: true };
  }
  const { data, error } = await db().from("reports").update({ status: "sent", sent_at: new Date().toISOString(), delivery: delivery as Json }).eq("id", id).eq("status", "approved").eq("version", report.version).select("id");
  if (error) fail("send");
  if (!data?.length) return { ok: false, message: "Le rapport a changé entre-temps : rechargez-le." };
  await writeAudit(actor, { action: "report.marked_sent", resource_type: "report", resource_id: id, metadata: { version: report.version, mode } });
  return { ok: true };
}

/**
 * Envoi automatique du rapport global du mois au client (demande de l'administrateur, 2026-12-03) : seulement un rapport
 * MENSUEL couvrant un mois civil entier, APPROUVÉ, envoyé à l'adresse e-mail de la fiche client (jamais une adresse
 * fournie par l'appelant). Une seule tentative par version (claim en base), comme l'envoi manuel.
 */
export async function sendMonthlyReportToClient(id: string): Promise<Outcome & { skipped?: "no_email" | "not_eligible" }> {
  const report = await getReport(id);
  if (!report || report.kind !== "monthly" || report.status !== "approved" || report.approved_version !== report.version || !report.client_id) return { ok: false, message: "Rapport non éligible.", skipped: "not_eligible" };
  if (!isCalendarMonth(report.period_start, report.period_end)) return { ok: false, message: "Période hors mois civil.", skipped: "not_eligible" };
  const recipient = recipientSchema.safeParse(report.client?.email ?? "");
  if (!recipient.success) return { ok: false, message: "Adresse e-mail du client absente ou invalide.", skipped: "no_email" };
  return transportApprovedReport({ kind: "system", worker: "monthly-client-report" }, id, "email", { version: report.version, recipient: recipient.data, digest: reportEmailPreview(report).digest, confirmed: true }, undefined, undefined, true);
}

/** Vrai si [start, end] est exactement un mois civil (du 1er au dernier jour). */
export function isCalendarMonth(start: string | null | undefined, end: string | null | undefined): boolean {
  if (!start || !end || !/^\d{4}-\d{2}-01$/.test(start)) return false;
  const next = new Date(`${start}T00:00:00Z`); next.setUTCMonth(next.getUTCMonth() + 1); next.setUTCDate(0);
  return next.toISOString().slice(0, 10) === end;
}
