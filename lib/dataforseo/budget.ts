// DataForSEO : règles pures du suivi des dépenses et du plafond mensuel (tous clients et agents confondus).
// Aucune lecture, aucun appel. Montants en dollars US (devise de facturation DataForSEO).
export { monthStart } from "@/lib/ai/budget";

/** Plafond appliqué tant qu'aucun plafond n'est réglé (filet de sécurité, en dollars par mois). */
export const DEFAULT_MONTHLY_CAP_USD = 20;
export const MAX_MONTHLY_CAP_USD = 500;

export type DataForSeoMode = "live" | "priority" | "standard";
/** Tarifs publics DataForSEO SERP (Google organique et Google Maps), par tâche de 10 résultats, novembre 2026. */
export const BASE_PRICE_USD: Record<DataForSeoMode, number> = { live: 0.002, priority: 0.0012, standard: 0.0006 };

/** Coût prévu d'une tâche : prix de base × nombre de tranches de 10 résultats demandées (profondeur 20 = 2 × base). */
export function estimateTaskUsd(mode: DataForSeoMode, depth: number): number {
  const pages = Math.max(1, Math.ceil((Number.isFinite(depth) ? depth : 10) / 10));
  return round(BASE_PRICE_USD[mode] * pages);
}

/** Coût réellement facturé, renvoyé par DataForSEO dans chaque réponse (champ « cost » de l'enveloppe). */
export function responseCostUsd(body: unknown): number | null {
  const cost = (body as { cost?: unknown } | null)?.cost;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 && cost <= 100 ? round(cost) : null;
}

export type SpendLine = { agent: string; clientId: string | null; usd: number };
export type DataForSeoBudget = {
  cap: number; capIsDefault: boolean; spent: number; remaining: number;
  byAgent: Record<string, number>; byClient: Record<string, number>; tasks: number;
};

export function budgetOf(lines: readonly (SpendLine & { tasks?: number })[], cap: number | null): DataForSeoBudget {
  const byAgent: Record<string, number> = {}, byClient: Record<string, number> = {};
  let spent = 0, tasks = 0;
  for (const line of lines) {
    const usd = Number.isFinite(line.usd) && line.usd > 0 ? line.usd : 0;
    byAgent[line.agent] = round((byAgent[line.agent] ?? 0) + usd);
    const client = line.clientId ?? "none";
    byClient[client] = round((byClient[client] ?? 0) + usd);
    spent += usd;
    tasks += Number.isInteger(line.tasks) && (line.tasks ?? 0) > 0 ? line.tasks! : 0;
  }
  const effective = cap !== null && Number.isFinite(cap) && cap >= 0 ? cap : DEFAULT_MONTHLY_CAP_USD;
  spent = round(spent);
  return { cap: effective, capIsDefault: cap === null, spent, remaining: round(Math.max(0, effective - spent)), byAgent, byClient, tasks };
}

/** Un lot d'appels n'est lancé que s'il ne peut pas faire dépasser le plafond. */
export const canSpend = (budget: DataForSeoBudget, estimateUsd: number) => round(budget.spent + Math.max(0, estimateUsd)) <= budget.cap;

/** Saisie du plafond : dollars, 0 à 500, deux décimales (virgule acceptée). */
export function parseUsdCap(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(",", ".");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const cap = Number(text);
  return cap >= 0 && cap <= MAX_MONTHLY_CAP_USD ? cap : null;
}

function round(value: number) {
  return Math.round(value * 1_000_000) / 1_000_000;
}
