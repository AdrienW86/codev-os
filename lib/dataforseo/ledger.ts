import "server-only";
// DataForSEO : journal des dépenses (coût réel renvoyé par chaque réponse) et plafond mensuel commun à tous les agents.
// Chaque lot d'appels réserve d'abord son coût prévu : au-delà du plafond, rien n'est lancé. Aucune donnée de recherche
// n'est stockée ici, uniquement des compteurs (agent, étape, client, nombre de tâches, coût).
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import { budgetOf, canSpend, monthStart, parseUsdCap, type DataForSeoBudget, type DataForSeoMode } from "./budget";

export const USAGE_TABLE = "dataforseo_usage";
export const SETTINGS_TABLE = "dataforseo_settings";
export const CAP_REACHED_ACTION = "dataforseo.cap_reached";
export const MIGRATION_NAME = "20261231000000_dataforseo_budget";

const missingTable = (error: unknown) => {
  const e = error as { code?: string; message?: string } | null;
  return e?.code === "42P01" || e?.code === "PGRST205" || /could not find the table|does not exist/i.test(e?.message ?? "");
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Dépense du mois. null = suivi non installé (migration non appliquée). Erreur = dépense illisible. */
export async function loadDataForSeoBudget(db: SupabaseClient, now = new Date()): Promise<DataForSeoBudget | null> {
  const since = monthStart(now).toISOString();
  const [usage, settings] = await Promise.all([
    db.from(USAGE_TABLE).select("agent,client_id,tasks,cost_usd").gte("created_at", since).limit(20_000),
    db.from(SETTINGS_TABLE).select("monthly_cap_usd").limit(1).maybeSingle(),
  ]);
  if (usage.error && missingTable(usage.error)) return null;
  if (usage.error || (settings.error && !missingTable(settings.error))) throw new Error("dataforseo budget read");
  const rows = (usage.data ?? []) as { agent: string; client_id: string | null; tasks: number; cost_usd: number | string }[];
  const cap = (settings.data as { monthly_cap_usd?: number | string } | null)?.monthly_cap_usd;
  return budgetOf(rows.map((row) => ({ agent: row.agent, clientId: row.client_id, tasks: row.tasks, usd: Number(row.cost_usd) })), cap === undefined || cap === null ? null : Number(cap));
}

export type SpendRecord = { agent: string; step: string; clientId: string | null; endpoint: string; mode: DataForSeoMode; tasks: number; costUsd: number; estimated: boolean };
/** Garde-fou partagé par les agents qui appellent DataForSEO (injecté dans leurs dépendances). */
export type DataForSeoMeter = {
  /** true : le lot peut partir. false : plafond atteint ou dépense illisible (rien n'est lancé). */
  reserve: (input: { agent: string; step: string; clientId: string | null; estimateUsd: number }) => Promise<boolean>;
  record: (line: SpendRecord) => Promise<void>;
};

export function dataForSeoMeter(db: SupabaseClient = getSupabaseServerClient() as unknown as SupabaseClient, clock: () => Date = () => new Date()): DataForSeoMeter {
  return {
    async reserve({ agent, step, clientId, estimateUsd }) {
      const now = clock();
      let budget: DataForSeoBudget | null;
      try { budget = await loadDataForSeoBudget(db, now); } catch { return false; }
      // Suivi pas encore installé : comportement d'avant (aucun plafond), l'écran Paramètres le signale.
      if (!budget || canSpend(budget, estimateUsd)) return true;
      // Une seule trace par mois : visible dans Paramètres → Connexions et le journal d'audit.
      const since = monthStart(now).toISOString();
      const already = await db.from("audit_logs").select("id").eq("action", CAP_REACHED_ACTION).gte("created_at", since).limit(1);
      if (!already.error && !(already.data ?? []).length) {
        await writeAudit({ kind: "system", worker: "dataforseo-budget" }, { action: CAP_REACHED_ACTION, resource_type: "client", resource_id: clientId && UUID.test(clientId) ? clientId : null,
          metadata: { agent, step, spent: budget.spent, cap: budget.cap, estimate: estimateUsd } }).catch(() => undefined);
      }
      return false;
    },
    async record(line) {
      if (line.tasks <= 0) return;
      const { error } = await db.from(USAGE_TABLE).insert({
        agent: line.agent, step: line.step, client_id: line.clientId && UUID.test(line.clientId) ? line.clientId : null, endpoint: line.endpoint, mode: line.mode,
        tasks: Math.min(10_000, Math.round(line.tasks)), cost_usd: Math.min(100, Math.max(0, line.costUsd)), estimated: line.estimated,
      });
      if (error && !missingTable(error)) console.error("[dataforseo] Dépense non journalisée.");
    },
  };
}

/** Réglage du plafond mensuel (Paramètres → Connexions). */
export async function saveDataForSeoCap(userId: string, value: unknown, db: SupabaseClient = getSupabaseServerClient() as unknown as SupabaseClient): Promise<{ ok: boolean; message: string }> {
  const cap = parseUsdCap(value);
  if (cap === null) return { ok: false, message: "Plafond invalide : un montant en dollars entre 0 et 500." };
  const { error } = await db.from(SETTINGS_TABLE).upsert({ id: true, monthly_cap_usd: cap, updated_by: userId, updated_at: new Date().toISOString() }, { onConflict: "id" });
  if (error) return { ok: false, message: missingTable(error) ? `Suivi DataForSEO non installé : appliquez la migration ${MIGRATION_NAME}.` : "Plafond non enregistré." };
  return { ok: true, message: `Plafond DataForSEO réglé à ${cap.toLocaleString("fr-FR")} $ par mois.` };
}

/** Écran Paramètres : dépense du mois (null = non installé, "unavailable" = illisible). */
export async function dataForSeoBudgetForSettings(now = new Date()): Promise<DataForSeoBudget | null | "unavailable"> {
  try { return await loadDataForSeoBudget(getSupabaseServerClient() as unknown as SupabaseClient, now); } catch { return "unavailable"; }
}
