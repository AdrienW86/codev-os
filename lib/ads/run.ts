import "server-only";
import { recordSync } from "@/lib/connections/sync";
// Handler « ads.monitor » : lecture des campagnes (7 jours vs 7 jours précédents), anomalies →
// incident + recommandation + action d'optimisation PRÉPARÉE (validation et réalisation manuelles).
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { campaignMetrics } from "@/lib/providers/google-ads";
import { ProviderError } from "@/lib/providers/errors";
import { ADS_ANOMALY_RULES, adsAnomalyLabels, detectAdsAnomalies, summarize, type AdsAnomaly } from "@/lib/ads/anomalies";
import { notifyServiceAlert } from "@/lib/notifications/alerts";
import { readAdsAnomalies } from "@/lib/ads/daily-reading-service";
import { openIncident, prepareAction, recordRecommendation, resolveIncident } from "@/lib/agents/outputs";
import { RunError, type RunHandler } from "@/lib/runs/types";
import type { Json } from "@/lib/supabase/database.types";
import { readCampaignTracking } from "@/lib/integrations/google-ads/tracking-store";
import { runExpertAndAutopilot } from "@/lib/ads/expert-run";

const day = (date: Date, offset: number) => { const value = new Date(date); value.setUTCDate(value.getUTCDate() + offset); return value.toISOString().slice(0, 10); };

export const monitorAdsRun: RunHandler = async ({ job, agent, actor, now, runId }) => {
  if (!job.client_id) throw new RunError("Client requis pour la veille Google Ads.", false);
  const supabase = getSupabaseServerClient();
  const { data: connection, error } = await supabase.from("client_connections").select("id,client_id,status,external_account_id,metadata").eq("client_id", job.client_id).eq("provider", "google_ads").maybeSingle();
  if (error) throw new RunError("Connexion Google Ads illisible.");
  if (!connection?.external_account_id || connection.status !== "connected") return { status: "skipped", summary: "Compte Google Ads non connecté pour ce client." };
  const tracking = await readCampaignTracking(connection);
  if (!tracking.available) throw new RunError("Migration de suivi des campagnes requise.", false);
  const manager = (connection.metadata as { manager_customer_id?: string } | null)?.manager_customer_id ?? null;
  const current = { start: day(now, -7), end: day(now, -1) }, previous = { start: day(now, -14), end: day(now, -8) };
  if (runId) {
    const { error: snapshotError } = await supabase.from("agent_runs").update({ metadata: { run_type: "ads.monitor", engine: "deterministic", provider: "google-ads", scope: { accountId: connection.external_account_id, period: current, campaignIds: tracking.ids, trackingRevision: tracking.revision }, instruction_mode: "not_used_by_deterministic_rules" } }).eq("id", runId).eq("client_id", job.client_id).eq("agent_id", agent.id).eq("status", "running");
    if (snapshotError) throw new RunError("Instantané du périmètre indisponible.", false);
  }
  let thisWeek, lastWeek;
  try {
    [thisWeek, lastWeek] = await Promise.all([campaignMetrics(connection.external_account_id, current, { managerId: manager }), campaignMetrics(connection.external_account_id, previous, { managerId: manager })]);
    await recordSync(job.client_id, "google_ads", null);
  } catch (failure) {
    await recordSync(job.client_id, "google_ads", failure);
    if (failure instanceof ProviderError) throw new RunError(failure.message, failure.retryable);
    throw failure;
  }
  const selected = (row: { id: string }) => tracking.ids === null || tracking.ids.includes(row.id);
  thisWeek = thisWeek.filter((row) => selected(row) && row.type !== "LOCAL_SERVICES"); lastWeek = lastWeek.filter((row) => selected(row) && row.type !== "LOCAL_SERVICES");
  const totals = summarize(thisWeek);
  await supabase.from("metric_snapshots").upsert({ client_id: job.client_id, provider: "google-ads", metric_key: "weekly_summary", period_start: current.start, period_end: current.end, data: totals as unknown as Json }, { onConflict: "client_id,provider,metric_key,period_start,period_end" });
  // Plafond de CPC du client (migration 20261236000000 ; colonne absente : aucune alerte de plafond).
  const capRow = await supabase.from("ads_autopilot_settings").select("max_cpc_eur").eq("client_id", job.client_id).maybeSingle().then((r) => r, () => ({ data: null, error: true }));
  const maxCpc = !capRow.error && capRow.data ? Number((capRow.data as { max_cpc_eur?: unknown }).max_cpc_eur) || null : null;
  const anomalies = detectAdsAnomalies(thisWeek, lastWeek, { maxCpc });
  // Incidents d'abord : seules les anomalies nouvelles (incident créé) reçoivent une recommandation, et donc une lecture IA.
  const opened: { anomaly: AdsAnomaly; incidentId: string }[] = [];
  for (const anomaly of anomalies) {
    const incident = await openIncident(actor, { clientId: job.client_id, agentId: agent.id, source: "ads", severity: anomaly.severity, title: `${anomaly.campaign} : ${adsAnomalyLabels[anomaly.rule]}`, fingerprint: `ads:${job.client_id}:${anomaly.campaignId}:${anomaly.rule}`, details: { detail: anomaly.detail, period: current } });
    if (incident.created) {
      opened.push({ anomaly, incidentId: incident.id });
      // Défaillance de campagne : une notification par incident ouvert (règle du 2026-12-03).
      await notifyServiceAlert("ads_alert", job.client_id, incident.id);
    }
  }
  // Retour à la normale : l'incident d'une règle qui ne se déclenche plus sur une campagne active est résolu, pour qu'une
  // nouvelle défaillance plus tard soit de nouveau signalée.
  const firing = new Set(anomalies.map((anomaly) => `${anomaly.campaignId}:${anomaly.rule}`));
  for (const campaign of thisWeek.filter((row) => row.status === "ENABLED"))
    for (const rule of ADS_ANOMALY_RULES) if (!firing.has(`${campaign.id}:${rule}`)) await resolveIncident(actor, `ads:${job.client_id}:${campaign.id}:${rule}`);
  const ai = opened.length ? await readAdsAnomalies(job.client_id, opened.map((item) => item.anomaly), thisWeek, lastWeek) : null;
  for (const { anomaly, incidentId } of opened) {
    const proposed = anomaly.rule === "spend_without_conversions"
      ? { check: "Vérifier les conversions principales (appels/formulaires), le déclenchement des balises et les termes de recherche.", expected: "Fiabiliser le suivi avant une optimisation des mots-clés ou des enchères." }
      : anomaly.rule === "clicks_drop"
        ? { check: "Vérifier l'état de diffusion, les changements récents de stratégie d'enchères ou de plafond de CPC, le budget et les annonces refusées.", expected: "Rétablir le volume de clics habituel sans dépasser le plafond d'enchère du client." }
      : anomaly.rule === "cpc_above_cap"
        ? { check: "Vérifier que la stratégie d'enchères garde une limite de CPC au plafond du client (ex. « Maximiser les clics » plafonné) ; tout changement de stratégie reste à valider.", expected: "Revenir sous le plafond de coût par clic fixé pour le client." }
      : anomaly.rule === "cpc_spike"
        ? { check: "Comparer la stratégie d'enchères (plafond de CPC), le niveau de qualité, la part d'impressions perdue et les requêtes coûteuses.", expected: "Revenir à un coût par clic compatible avec le budget (plafond du client)." }
      : anomaly.rule === "cpa_spike"
        ? { check: "Comparer les requêtes, appareils, zones, taux de conversion et changements récents avant d'ajuster les enchères.", expected: "Identifier la source de la hausse du coût par conversion sans couper les prospects qualifiés." }
        : { check: "Comparer le volume et les CPC, les requêtes non pertinentes et les changements de ciblage ou de budget.", expected: "Déterminer la cause des dépenses supplémentaires avant toute exclusion ou réduction." };
    const reading = ai?.readings?.get(anomaly.campaignId) ?? null;
    const check = reading ? `Causes possibles (à vérifier) : ${reading.reading} À regarder en premier : ${reading.check}` : proposed.check;
    const recommendation = await recordRecommendation(actor, { agentId: agent.id, clientId: job.client_id, title: `Revoir la campagne « ${anomaly.campaign} »`, reason: `${anomaly.detail} ${check} Proposition sans exécution automatique ; vérifier la qualité réelle des leads.`, severity: anomaly.severity, payload: { campaign_id: anomaly.campaignId, rule: anomaly.rule, incident_id: incidentId, ai_reading: reading ? true : false } });
    await supabase.from("incidents").update({ recommendation_id: recommendation.id }).eq("id", incidentId);
    await prepareAction(actor, { recommendationId: recommendation.id, type: "ads.optimization", parameters: { campaign: anomaly.campaign, change: reading ? reading.check : proposed.check, expected_effect: proposed.expected }, incidentId });
  }
  const aiText = !ai ? "" : ai.readings ? ` Lecture IA ajoutée à ${ai.readings.size} anomalie(s).` : ` Lecture IA non ajoutée (${ai.reason}).`;
  // Diagnostic expert sur 30 jours + pilote automatique : une panne ici n'annule pas la veille (résultat partiel).
  let expert: Awaited<ReturnType<typeof runExpertAndAutopilot>> | null = null;
  try { expert = await runExpertAndAutopilot({ job, agent, actor, now }, { external_account_id: connection.external_account_id, metadata: connection.metadata }, tracking.ids); }
  catch { expert = null; }
  const expertText = expert ? ` Diagnostic expert : ${expert.findings} levier(s), ${expert.recommendations} nouvelle(s) recommandation(s).${expert.autopilot ? ` Pilote automatique : ${expert.autopilot.applied} mot(s)-clé(s) négatif(s) appliqué(s)${expert.autopilot.paused ? `, ${expert.autopilot.paused} mot(s)-clé(s) coûteux mis en pause` : ""}${expert.autopilot.uncertain ? `, ${expert.autopilot.uncertain} incertain(s)` : ""}${expert.autopilot.skipped ? `, ${expert.autopilot.skipped} non appliqué(s) (écriture désactivée côté serveur ou doublon)` : ""}.` : ""}` : " Diagnostic expert indisponible pour cette exécution.";
  return { status: "succeeded", summary: `${totals.campaigns} campagne(s) hors Local Services analysée(s) : ${totals.cost.toFixed(2)} € dépensés, ${totals.conversions} conversion(s), ${anomalies.length} anomalie(s).${aiText}${expertText}`, data: { anomalies: anomalies.length, expert } };
};
