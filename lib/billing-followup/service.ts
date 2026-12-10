import "server-only";
// Agent Facturation (étape « billing_followup ») : une fois par jour à partir de 9 h (Paris), après la synchro Qonto.
// Lecture de la copie locale des factures Qonto (aucun appel Qonto ici, jamais d'écriture chez Qonto) et des tarifs
// mensuels des services actifs. Chaque facture échue ouvre un incident avec une relance prête à envoyer (recommandation
// à valider) ; l'incident se ferme dès que Qonto la voit payée. N'envoie jamais rien au client. Sans IA, sans migration
// (relevé dans metric_snapshots, provider « billing-followup »).
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import type { Actor } from "@/lib/core/actor";
import { getAgentByType, openIncident, recordRecommendation, resolveIncident } from "@/lib/agents/outputs";
import { loadPaymentsOverview } from "@/lib/finance/qonto";
import { parisDay } from "@/lib/finance/qonto-payments";
import { parisHour } from "@/lib/performance/weekly-model";
import { billingFingerprint, evaluateBilling, type BillingInvoice } from "./model";

export const BILLING_PROVIDER = "billing-followup";
const ACTOR: Actor = { kind: "system", worker: "billing-followup-daily" };

export type BillingSummary = { disabled?: "qonto"; outside_window?: 1; done_today?: 1; clients: number; alerts: number; resolved: number };

export async function runBillingFollowupTick(now = new Date(), options: { force?: boolean } = {}): Promise<BillingSummary> {
  const summary: BillingSummary = { clients: 0, alerts: 0, resolved: 0 };
  if (!options.force && parisHour(now) < 9) return { ...summary, outside_window: 1 };
  const db = getSupabaseServerClient() as unknown as SupabaseClient;
  const today = parisDay(now);
  if (!options.force) {
    const done = await db.from("metric_snapshots").select("id").eq("provider", BILLING_PROVIDER).eq("period_end", today).limit(1);
    if (!done.error && done.data?.length) return { ...summary, done_today: 1 };
  }
  const overview = await loadPaymentsOverview(now);
  if (!overview.available || !overview.sync?.last_success_at) return { ...summary, disabled: "qonto" };
  const [clients, services, openRows] = await Promise.all([
    db.from("clients").select("id,name").limit(500),
    db.from("client_services").select("client_id,monthly_fee_eur,lifecycle,status").limit(5000),
    db.from("incidents").select("fingerprint").like("fingerprint", "billing:%").neq("status", "resolved").limit(1000),
  ]);
  if (clients.error) throw new Error("clients read");
  const fees = new Map<string, number>();
  for (const s of (services.data ?? []) as { client_id: string; monthly_fee_eur: number | null; lifecycle?: string | null; status: string }[]) {
    const active = s.lifecycle ? s.lifecycle === "active" : /actif|active/i.test(s.status);
    if (active && typeof s.monthly_fee_eur === "number" && s.monthly_fee_eur > 0) fees.set(s.client_id, (fees.get(s.client_id) ?? 0) + Math.round(s.monthly_fee_eur * 100));
  }
  const agent = await getAgentByType("report").catch(() => null);
  const stillOpen = new Set(((openRows.data ?? []) as { fingerprint: string }[]).map((r) => r.fingerprint));
  for (const client of (clients.data ?? []) as { id: string; name: string }[]) {
    const invoices = (overview.invoicesByClient.get(client.id) ?? []) as BillingInvoice[];
    const monthlyFeesCents = fees.get(client.id) ?? 0;
    if (!invoices.length && !monthlyFeesCents) continue;
    const result = evaluateBilling({ clientName: client.name, today, invoices, monthlyFeesCents });
    summary.clients++;
    await db.from("metric_snapshots").upsert({ client_id: client.id, provider: BILLING_PROVIDER, metric_key: "daily", period_start: today, period_end: today,
      data: { overdue_cents: result.overdueCents, issued_this_month_cents: result.issuedThisMonthCents, monthly_fees_cents: monthlyFeesCents, findings: result.findings.map((f) => ({ code: f.code, severity: f.severity, title: f.title, detail: f.detail, fix: f.fix })) }, fetched_at: now.toISOString() },
    { onConflict: "client_id,provider,metric_key,period_start,period_end" });
    const current = new Set<string>();
    for (const finding of result.findings) {
      const fingerprint = billingFingerprint(client.id, finding.key);
      current.add(fingerprint);
      const incident = await openIncident(ACTOR, { clientId: client.id, agentId: agent?.id ?? null, source: "system", severity: finding.severity, title: `${client.name} : ${finding.title}`, fingerprint,
        details: { code: finding.code, detail: finding.detail, fix: finding.fix, source: "Agent Facturation" } });
      if (!incident.created) continue;
      summary.alerts++;
      if (!agent || !finding.draft) continue;
      const recommendation = await recordRecommendation(ACTOR, { agentId: agent.id, clientId: client.id, title: `Facturation : ${finding.title}`, severity: finding.severity,
        reason: `${finding.detail} ${finding.fix}\n\nRelance proposée (à envoyer vous-même) :\n\n${finding.draft}`, payload: { incident_id: incident.id, code: finding.code } });
      await db.from("incidents").update({ recommendation_id: recommendation.id }).eq("id", incident.id);
    }
    // Facture payée (ou facture du mois émise) : l'incident disparaît des constats du jour et se ferme.
    for (const fingerprint of stillOpen) if (fingerprint.startsWith(`billing:${client.id}:`) && !current.has(fingerprint)) summary.resolved += await resolveIncident(ACTOR, fingerprint);
  }
  return summary;
}
