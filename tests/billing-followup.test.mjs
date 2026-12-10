// Agent Facturation : relances graduées des factures Qonto échues, facture du mois manquante. Rien n'est envoyé.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/billing-followup/model.ts");
const charter = loadTs("lib/harness/charter.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const inv = (over = {}) => ({ qonto_id: "q1", number: "F-2026-041", status: "unpaid", total_cents: 45000, issue_date: "2026-11-01", due_date: "2026-11-15", paid_at: null, ...over });

test("graduated reminders by days late, with only invoice facts", () => {
  assert.equal(m.reminderLevel(3), 1); assert.equal(m.reminderLevel(15), 2); assert.equal(m.reminderLevel(30), 3);
  const r = m.evaluateBilling({ clientName: "Jrenov", today: "2026-12-10", invoices: [inv()], monthlyFeesCents: 0 });
  assert.equal(r.findings.length, 1);
  const f = r.findings[0];
  assert.equal(f.code, "overdue"); assert.equal(f.severity, "medium");
  assert.match(f.title, /F-2026-041 impayée depuis 25 jours/);
  assert.match(f.draft, /450,00\s€/); assert.match(f.draft, /15\/11\/2026/); assert.match(f.draft, /25 jours de retard/);
  assert.equal(r.overdueCents, 45000);
  const late = m.evaluateBilling({ clientName: "X", today: "2026-12-20", invoices: [inv()], monthlyFeesCents: 0 }).findings[0];
  assert.equal(late.severity, "high"); assert.match(late.draft, /recouvrement/);
});

test("paid, draft, canceled, not yet due or amountless invoices raise nothing", () => {
  const invoices = [inv({ status: "paid", paid_at: "2026-11-20" }), inv({ qonto_id: "q2", status: "draft" }), inv({ qonto_id: "q3", status: "canceled" }), inv({ qonto_id: "q4", due_date: "2026-12-30" }), inv({ qonto_id: "q5", total_cents: 0 }), inv({ qonto_id: "q6", due_date: null })];
  assert.deepEqual(plain(m.evaluateBilling({ clientName: "X", today: "2026-12-10", invoices, monthlyFeesCents: 0 }).findings), []);
});

test("monthly invoice missing from the 10th for a client with a monthly fee", () => {
  const none = m.evaluateBilling({ clientName: "CC", today: "2026-12-10", invoices: [], monthlyFeesCents: 39000 });
  assert.deepEqual(plain(none.findings.map((f) => f.code)), ["invoice_missing"]);
  assert.match(none.findings[0].detail, /390,00\s€/);
  assert.deepEqual(plain(m.evaluateBilling({ clientName: "CC", today: "2026-12-09", invoices: [], monthlyFeesCents: 39000 }).findings), []);
  assert.deepEqual(plain(m.evaluateBilling({ clientName: "CC", today: "2026-12-12", invoices: [inv({ status: "paid", issue_date: "2026-12-02", due_date: "2026-12-30" })], monthlyFeesCents: 39000 }).findings), []);
});

test("wiring: no send, no Qonto write, no AI", () => {
  assert.equal(m.billingFingerprint("c", "overdue:q1"), "billing:c:overdue:q1");
  assert.equal(charter.getCharter("billing").team, "pilotage");
  const service = readFileSync("lib/billing-followup/service.ts", "utf8");
  assert.doesNotMatch(service, /sendEmail|resend|structuredResponse|thirdparty\.qonto|method:\s*["']POST/i);
  assert.match(readFileSync("app/api/internal/scheduler/tick/route.ts", "utf8"), /step\("billing_followup"/);
});
