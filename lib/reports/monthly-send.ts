import "server-only";
// Envoi automatique du rapport global mensuel à chaque client (demande de l'administrateur, 2026-12-03) : sans action,
// le client reçoit le 1er du mois, à partir de 9 h (heure de Paris), le rapport du mois écoulé à l'adresse e-mail de sa
// fiche. Rattrapage jusqu'au 5 si le rapport n'était pas encore prêt. Une seule tentative par version (claim en base).
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { sendMonthlyReportToClient } from "./service";
import { monthlySendWindow } from "./monthly-window";

export const MAX_MONTHLY_SENDS_PER_TICK = 10;
export type MonthlySendSummary = { due: boolean; sent: number; failed: number; noEmail: number };

export async function runMonthlyClientReports(now = new Date()): Promise<MonthlySendSummary> {
  const window = monthlySendWindow(now);
  const summary: MonthlySendSummary = { due: Boolean(window), sent: 0, failed: 0, noEmail: 0 };
  if (!window) return summary;
  const db = getSupabaseServerClient();
  const { data, error } = await db.from("reports").select("id").eq("kind", "monthly").eq("status", "approved").eq("period_start", window.start).eq("period_end", window.end).not("client_id", "is", null).limit(200);
  if (error) throw new Error("monthly reports read");
  const ids = (data ?? []).map((row) => row.id as string);
  if (!ids.length) return summary;
  const tried = await db.from("report_deliveries").select("report_id").in("report_id", ids);
  if (tried.error) throw new Error("monthly deliveries read");
  const done = new Set((tried.data ?? []).map((row) => row.report_id as string));
  for (const id of ids.filter((value) => !done.has(value)).slice(0, MAX_MONTHLY_SENDS_PER_TICK)) {
    const outcome = await sendMonthlyReportToClient(id).catch(() => ({ ok: false as const, message: "", skipped: undefined }));
    if (outcome.ok) summary.sent++; else if (outcome.skipped === "no_email") summary.noEmail++; else summary.failed++;
  }
  return summary;
}
