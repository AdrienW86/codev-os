// Paiements clients via Qonto : montants exacts, rapprochement prudent, retards calculés sur l'échéance, lecture seule.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/load-ts.mjs";

const q = loadTs("lib/finance/qonto-payments.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const STAMP = "2026-12-06T10:00:00.000Z";

test("parse : montant exact en centimes, client Qonto, factures illisibles ignorées", () => {
  const row = q.parseQontoInvoice({ id: "inv-1", number: "F-2026-001", status: "unpaid", total_amount: { value: "1200.5", currency: "EUR" },
    issue_date: "2026-11-01", due_date: "2026-11-30", client: { id: "cl-1", name: "JRenov SARL", email: "Contact@JRenov.com" } }, STAMP);
  assert.equal(row.total_cents, 120050);
  assert.equal(row.qonto_client_id, "cl-1");
  assert.equal(row.qonto_client_email, "contact@jrenov.com");
  assert.equal(row.due_date, "2026-11-30");
  assert.equal(q.amountCents({ total_amount_cents: 999 }), 999);
  assert.equal(q.amountCents({ total_amount: { value: "0.1" } }), 10);
  for (const bad of ["-5", "1.234", "abc", "1e3"]) assert.equal(q.amountCents({ total_amount: { value: bad } }), null);
  assert.equal(q.parseQontoInvoice({ id: "x", status: "unpaid" }, STAMP), null);
  assert.equal(q.parseQontoInvoice({ id: "x", status: "weird", total_amount_cents: 1 }, STAMP), null);
  assert.equal(q.qontoClientName({ first_name: "Jean", last_name: "Dupont" }), "Jean Dupont");
  assert.equal(q.nextPage({ meta: { next_page: 2 } }), 2);
  assert.equal(q.nextPage({ meta: { next_page: null } }), null);
});

test("rapprochement : même nom (forme juridique et accents ignorés) ou même e-mail, jamais en cas de doute", () => {
  const clients = [
    { id: "a", name: "Jrenov", company_name: null, email: "contact@jrenov.com" },
    { id: "b", name: "Couverture Catalane", company_name: "Couverture Catalane SAS", email: null },
    { id: "c", name: "Express Nuisibles", company_name: null, email: null },
    { id: "d", name: "Express Nuisibles", company_name: null, email: null },
  ];
  assert.equal(q.autoMatchClient({ name: "JRENOV SARL", email: null }, clients), "a");
  assert.equal(q.autoMatchClient({ name: "Autre nom", email: "CONTACT@jrenov.com" }, clients), "a");
  assert.equal(q.autoMatchClient({ name: "Couverture Catalane", email: null }, clients), "b");
  assert.equal(q.autoMatchClient({ name: "Express Nuisibles", email: null }, clients), null);
  assert.equal(q.autoMatchClient({ name: "Inconnu", email: null }, clients), null);
  assert.equal(q.normalizeName("Société Élan-Bâtiment, SASU"), "elan batiment");
});

test("état de paiement : retard = échéance passée et non payée ; brouillons et annulées exclus", () => {
  const today = "2026-12-06";
  const inv = (status, total_cents, due_date, extra = {}) => ({ status, total_cents, due_date, paid_at: null, number: null, ...extra });
  const late = plain(q.summarizePayments([inv("unpaid", 30000, "2026-11-01", { number: "F-1" }), inv("unpaid", 20000, "2026-11-20"), inv("unpaid", 5000, "2026-12-20"), inv("paid", 9000, "2026-10-01", { paid_at: "2026-10-02T09:00:00Z" }), inv("draft", 1, null), inv("canceled", 7, "2026-01-01")], today));
  assert.equal(late.state, "late");
  assert.equal(late.overdueCents, 50000);
  assert.equal(late.dueCents, 55000);
  assert.equal(late.overdueCount, 2);
  assert.equal(late.maxDaysLate, 35);
  assert.equal(late.oldestOverdueNumber, "F-1");
  assert.equal(late.nextDueDate, "2026-12-20");
  assert.equal(late.lastPaidAt, "2026-10-02T09:00:00Z");
  assert.match(q.paymentDetail(late), /en retard sur 2 factures Qonto, la plus ancienne depuis 35 jours \(F-1\)/);
  assert.equal(q.summarizePayments([inv("unpaid", 100, today)], today).state, "pending");
  assert.equal(q.summarizePayments([inv("paid", 100, "2026-11-01")], today).state, "ok");
  assert.equal(q.summarizePayments([inv("draft", 100, "2026-11-01")], today).state, "none");
  assert.equal(q.parisDay(new Date("2026-12-06T23:30:00Z")), "2026-12-07");
  assert.equal(q.qontoConfigured({ QONTO_API_LOGIN: "x" }), false);
  assert.equal(q.qontoConfigured({ QONTO_API_LOGIN: "x", QONTO_API_SECRET_KEY: "y" }), true);
});

test("audit du jour : un retard Qonto devient un point avec lien vers les factures, bloquant après 30 jours", () => {
  const audit = loadTs("lib/agency/daily-audit.ts");
  const base = { pendingImages: 0, pendingRecommendations: 0, pendingActions: 0 };
  const summary = (days) => ({ state: "late", dueCents: 1000, overdueCents: 1000, overdueCount: 1, unpaidCount: 1, maxDaysLate: days, oldestOverdueNumber: null, nextDueDate: null, lastPaidAt: null, invoices: 1 });
  const c = { id: "11111111-1111-4111-8111-111111111111", name: "Client" };
  const soon = plain(audit.auditClient(c, [], { ...base, payment: summary(10) })).problems;
  assert.equal(soon.length, 1);
  assert.equal(soon[0].id, "payment");
  assert.equal(soon[0].severity, "watch");
  assert.equal(soon[0].fix.href, `/finance?client=${c.id}#paiements`);
  assert.equal(plain(audit.auditClient(c, [], { ...base, payment: summary(45) })).problems[0].severity, "blocked");
  assert.equal(plain(audit.auditClient(c, [], { ...base, payment: { ...summary(0), state: "pending" } })).problems.length, 0);
});

test("lecture seule : le client Qonto n'envoie que des GET et ne journalise jamais les identifiants", () => {
  const source = readFileSync("lib/finance/qonto.ts", "utf8");
  const methods = [...source.matchAll(/method:\s*"([A-Z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(methods, ["GET"]);
  assert.ok(!/console\.[a-z]+\([^)]*(QONTO_API_SECRET_KEY|authorization)/i.test(source));
  assert.ok(source.includes('"/v2/client_invoices"'));
  const migration = readFileSync("supabase/migrations/20261242000000_finance_qonto_payments.sql", "utf8");
  assert.match(migration, /revoke all on table public\.finance_qonto_invoices,public\.finance_qonto_client_links,public\.finance_qonto_sync_state from public,anon,authenticated/);
});
