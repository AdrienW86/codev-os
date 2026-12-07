// Rapports clients : envoi automatique du rapport global le 1er du mois, rapport à la demande (période et service).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/load-ts.mjs";

const plain = (v) => JSON.parse(JSON.stringify(v));

test("monthly send window: from the 1st at 9:00 Paris to the 5th, period = previous calendar month", () => {
  const w = loadTs("lib/reports/monthly-window.ts");
  assert.equal(w.monthlySendWindow(new Date("2027-01-01T07:59:00Z")), null, "avant 9 h (Paris, hiver)");
  assert.deepEqual(plain(w.monthlySendWindow(new Date("2027-01-01T08:00:00Z"))), { start: "2026-12-01", end: "2026-12-31" });
  assert.deepEqual(plain(w.monthlySendWindow(new Date("2026-03-05T20:00:00Z"))), { start: "2026-02-01", end: "2026-02-28" });
  assert.equal(w.monthlySendWindow(new Date("2026-03-06T08:00:00Z")), null, "après le 5 : plus d'envoi automatique");
  assert.deepEqual(plain(w.monthlySendWindow(new Date("2026-07-01T07:00:00Z"))), { start: "2026-06-01", end: "2026-06-30" }, "été : 9 h Paris = 7 h UTC");
});

test("on-demand choice: optional closed period (max one year), optional single service", () => {
  const model = loadTs("lib/reports/documents/model.ts");
  const choice = loadTs("lib/reports/choice.ts", { "@/lib/reports/documents/model": model });
  const today = "2026-12-03";
  assert.deepEqual(plain(choice.reportChoice("", "", "all", today)), { ok: true, service: null });
  assert.deepEqual(plain(choice.reportChoice("2026-11-01", "2026-11-30", "google_ads", today)), { ok: true, period: { start: "2026-11-01", end: "2026-11-30" }, service: "google_ads" });
  assert.equal(choice.reportChoice("2026-11-01", "", "all", today).ok, false);
  assert.equal(choice.reportChoice("2026-11-30", "2026-11-01", "all", today).ok, false);
  assert.equal(choice.reportChoice("2026-11-01", "2026-12-03", "all", today).ok, false, "période close : au plus tard hier");
  assert.equal(choice.reportChoice("2025-01-01", "2026-11-30", "all", today).ok, false);
  assert.equal(choice.reportChoice("", "", "bilan", today).ok, false, "le bilan n'est pas un service");
  assert.deepEqual([...choice.REPORT_SERVICE_CHOICES], ["google_ads", "search", "site", "social"]);
});

test("automatic send: only an approved full-month monthly report, to the client's own email, once per version", () => {
  const service = readFileSync("lib/reports/service.ts", "utf8");
  assert.match(service, /report\.kind !== "monthly" \|\| report\.status !== "approved"/);
  assert.match(service, /recipientSchema\.safeParse\(report\.client\?\.email \?\? ""\)/, "adresse de la fiche client, jamais fournie par l'appelant");
  assert.match(service, /if \(monthlyAuto && \(actor\.kind !== "system" \|\| mode !== "email"\)\)/);
  assert.match(service, /input\.custom \? \{ data: null, error: null \}/, "un rapport à la demande ne remplace jamais le rapport du mois");
  const send = readFileSync("lib/reports/monthly-send.ts", "utf8");
  assert.match(send, /from\("report_deliveries"\)\.select\("report_id"\)/, "déjà tenté : jamais renvoyé");
  const route = readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8");
  assert.ok(route.indexOf('step("monthly_client_reports"') > route.indexOf('step("auto_decisions"'), "après l'approbation automatique");
  const migration = readFileSync("supabase/migrations/20261238000000_reports_custom_monthly_send.sql", "utf8");
  assert.match(migration, /'google_ads','custom'\)\)/);
  assert.match(migration, /'monthDay',1\)/);
  assert.match(readFileSync("lib/automations/definitions.ts", "utf8"), /schedule: \{ time: "06:00", monthDay: 1 \}, config: \{ kind: "monthly" \}/);
});
