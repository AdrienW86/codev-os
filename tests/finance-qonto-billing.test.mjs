// Devis et factures Qonto : formats exacts, brouillon avant tout envoi, aucune opération bancaire.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/load-ts.mjs";

const m = loadTs("lib/finance/qonto-billing-model.ts");
const plain = (v) => JSON.parse(JSON.stringify(v));
const settings = { writes_enabled: true, monthly_drafts: true, vat_rate: "0.2", vat_exemption_reason: null, terms_and_conditions: "Paiement à 30 jours.", payment_days: 30, quote_validity_days: 15 };
const contract = (o) => ({ id: "c", client_id: "k", catalog_item_id: null, name: "Pilotage Google Ads", description: "Optimisations", billing_unit: "mois", billing_frequency: "mensuel", unit_price_cents: 30000, quantity: 1, currency: "EUR", starts_on: "2026-01-01", ends_on: null, status: "active", reference: null, notes: null, updated_by: null, created_at: "", updated_at: "", ...o });

test("lignes : seulement les contrats actifs de la fréquence et en cours à la date ; total HT exact", () => {
  const lines = m.linesFromContracts([contract({}), contract({ status: "paused" }), contract({ billing_frequency: "annuel" }), contract({ starts_on: "2027-01-01" }), contract({ ends_on: "2026-11-30" }), contract({ name: "SEO", unit_price_cents: 12345, quantity: 2.5 })], "mensuel", "2026-12-01");
  assert.equal(lines.length, 2);
  assert.equal(m.totalHtCents(lines), 30000 + 30863);
});

test("facture : brouillon Qonto avec montants en chaînes, TVA en fraction, échéance et IBAN", () => {
  const body = plain(m.invoicePayload({ qontoClientId: "qc", issueDate: "2026-12-01", lines: [{ title: "SEO", description: "", quantity: 2.5, unit_price_cents: 12345 }], settings, iban: "FR7600000000000000000000000", header: "Prestations" }));
  assert.equal(body.client_invoice.client_id, "qc");
  assert.equal(body.client_invoice.due_date, "2026-12-31");
  assert.deepEqual(body.client_invoice.items[0], { title: "SEO", quantity: "2.5", unit_price: { value: "123.45", currency: "EUR" }, vat_rate: "0.2" });
  assert.equal(body.client_invoice.payment_methods.iban, "FR7600000000000000000000000");
  assert.equal(body.client_invoice.status, undefined, "jamais finalisée à la création");
  const exempt = plain(m.invoicePayload({ qontoClientId: "qc", issueDate: "2026-12-01", lines: [{ title: "SEO", description: "x", quantity: 1, unit_price_cents: 5 }], settings: { ...settings, vat_rate: "0", vat_exemption_reason: "TVA non applicable, art. 293 B du CGI" }, iban: null }));
  assert.equal(exempt.client_invoice.items[0].unit_price.value, "0.05");
  assert.equal(exempt.client_invoice.items[0].vat_exemption_reason, "TVA non applicable, art. 293 B du CGI");
  assert.equal(exempt.client_invoice.payment_methods, undefined);
  const quote = plain(m.quotePayload({ qontoClientId: "qc", issueDate: "2026-12-20", lines: [{ title: "Site", description: "", quantity: 1, unit_price_cents: 180000 }], settings }));
  assert.equal(quote.expiry_date, "2027-01-04");
  assert.equal(quote.items[0].unit_price.value, "1800.00");
});

test("client, envoi, période et erreurs Qonto lisibles", () => {
  assert.deepEqual(plain(m.clientPayload({ name: "Jrenov", company_name: "JRENOV SAS", email: " Contact@Jrenov.com " })), { kind: "company", name: "JRENOV SAS", currency: "EUR", locale: "fr", email: "contact@jrenov.com" });
  const send = plain(m.sendPayload("invoice", "a@b.fr", "F-12"));
  assert.deepEqual(send.send_to, ["a@b.fr"]);
  assert.equal(send.copy_to_self, true);
  assert.match(send.email_title, /Facture F-12/);
  assert.equal(m.billingPeriod("2026-12-01"), "2026-12");
  assert.equal(m.periodLabel("2026-12"), "Prestations de décembre 2026");
  assert.equal(m.qontoErrorMessage(422, { errors: [{ detail: "is invalid", source: { pointer: "/items/0/vat_rate" } }] }), "Qonto a refusé les données : is invalid (/items/0/vat_rate)");
  assert.equal(m.qontoErrorMessage(401, null), "Identifiants Qonto refusés");
});

test("garde-fous : écritures coupées par défaut, brouillon d'abord, aucun virement ni marquage payé", () => {
  const src = readFileSync("lib/finance/qonto-billing.ts", "utf8");
  const paths = [...src.matchAll(/qonto\(env, "(GET|POST|DELETE)", ([^,)]+)/g)].map((x) => `${x[1]} ${x[2]}`);
  for (const p of paths) assert.match(p, /\/v2\/(clients|client_invoices|quotes|organization)/, p);
  assert.doesNotMatch(src, /transfers|mark_as_paid|mark_as_canceled|recurring_transfers|beneficiar/);
  assert.match(src, /if \(!settings\.writes_enabled\) throw/);
  assert.match(src, /X-Qonto-Idempotency-Key/);
  // La création n'appelle jamais finalize/send : seule la validation de l'administrateur le fait.
  const create = src.slice(src.indexOf("export async function createQontoDraft"), src.indexOf("async function readDoc"));
  assert.doesNotMatch(create, /finalize|\/send/);
  const migration = readFileSync("supabase/migrations/20261243000000_finance_qonto_documents.sql", "utf8");
  assert.match(migration, /writes_enabled boolean not null default false/);
  assert.match(migration, /monthly_drafts boolean not null default false/);
});

test("audit du jour : brouillons Qonto à valider remontent avec un lien vers la facturation du client", () => {
  const audit = loadTs("lib/agency/daily-audit.ts");
  const c = { id: "11111111-1111-4111-8111-111111111111", name: "Client" };
  const problems = plain(audit.auditClient(c, [], { pendingImages: 0, pendingRecommendations: 0, pendingActions: 0, billingDrafts: 2 })).problems;
  assert.equal(problems[0].id, "billing");
  assert.equal(problems[0].fix.href, `/finance?client=${c.id}#facturation`);
  assert.match(problems[0].detail, /2 devis ou factures Qonto en brouillon/);
});
