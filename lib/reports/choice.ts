// Rapport à la demande (module pur) : période choisie (du / au) et service choisi, ou tous les services.
import type { Period } from "@/lib/reports/build";
import { reportDocumentKeys, type ReportDocumentKey } from "@/lib/reports/documents/model";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const REPORT_SERVICE_CHOICES = reportDocumentKeys.filter((key) => key !== "bilan");
export const MAX_REPORT_DAYS = 366;

export function reportChoice(from: string, to: string, service: string, today: string):
  { ok: true; period?: Period; service: ReportDocumentKey | null } | { ok: false; message: string } {
  const chosenService = service && service !== "all" ? (REPORT_SERVICE_CHOICES as readonly string[]).includes(service) ? service as ReportDocumentKey : undefined : null;
  if (chosenService === undefined) return { ok: false, message: "Service inconnu." };
  if (!from && !to) return { ok: true, service: chosenService };
  if (!DAY.test(from) || !DAY.test(to)) return { ok: false, message: "Indiquez les deux dates de la période (du / au)." };
  if (from > to) return { ok: false, message: "La date de début doit précéder la date de fin." };
  if (to >= today) return { ok: false, message: "La période doit être close : elle s’arrête au plus tard hier." };
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 > MAX_REPORT_DAYS) return { ok: false, message: "Période limitée à un an." };
  return { ok: true, period: { start: from, end: to }, service: chosenService };
}
