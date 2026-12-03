// Fenêtre d'envoi du rapport mensuel (module pur) : du 1er à 9 h au 5 du mois, heure de Paris ; période = mois écoulé.
export const MONTHLY_SEND_HOUR = 9;
export const MONTHLY_SEND_LAST_DAY = 5;

export function monthlySendWindow(now: Date): { start: string; end: string } | null {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const year = get("year"), month = get("month"), day = get("day"), hour = get("hour");
  if (day > MONTHLY_SEND_LAST_DAY || (day === 1 && hour < MONTHLY_SEND_HOUR)) return null;
  const start = new Date(Date.UTC(year, month - 2, 1)), end = new Date(Date.UTC(year, month - 1, 0));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}
