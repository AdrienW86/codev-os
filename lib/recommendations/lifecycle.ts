// Cycle de vie automatique des recommandations (pur, testé) : une recommandation ne traîne plus indéfiniment dans
// « À valider ». Elle se clôt seule quand ce qu'elle signalait n'existe plus, ou quand personne n'en a décidé dans
// le délai : un constat toujours vrai est de nouveau proposé par son agent au relevé suivant.
// - incident lié résolu (le problème a disparu au dernier relevé) → archivée, motif « resolved » ;
// - sans incident lié ouvert, en attente depuis plus de RECOMMENDATION_TTL_DAYS jours → archivée, motif « expired ».
// Une recommandation dont l'incident est encore ouvert reste : le problème est toujours mesuré.
export const RECOMMENDATION_TTL_DAYS = 30;

export type PendingRecommendation = { id: string; created_at: string; incident_id: string | null };
export type IncidentState = { id: string; status: string };
export type RecommendationClosure = { id: string; reason: "resolved" | "expired" };

export function incidentIdOf(payload: unknown): string | null {
  const value = (payload as { incident_id?: unknown } | null)?.incident_id;
  return typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
}

export function planRecommendationClosures(rows: readonly PendingRecommendation[], incidents: readonly IncidentState[], now: Date): RecommendationClosure[] {
  const status = new Map(incidents.map((incident) => [incident.id, incident.status]));
  const limit = now.getTime() - RECOMMENDATION_TTL_DAYS * 86_400_000;
  const out: RecommendationClosure[] = [];
  for (const row of rows) {
    const incident = row.incident_id ? status.get(row.incident_id) : undefined;
    if (incident === "resolved") { out.push({ id: row.id, reason: "resolved" }); continue; }
    if (incident && incident !== "resolved") continue;
    const created = Date.parse(row.created_at);
    if (Number.isFinite(created) && created < limit) out.push({ id: row.id, reason: "expired" });
  }
  return out;
}
