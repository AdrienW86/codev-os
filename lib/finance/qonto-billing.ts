import "server-only";
// Devis et factures Qonto (Finance étape 3). Écritures limitées à : créer un client, créer/supprimer un BROUILLON de
// devis ou de facture, valider (finaliser) puis envoyer une facture, envoyer un devis. Jamais de virement, jamais de
// marquage « payé », jamais d'annulation automatique. Tout est coupé tant que writes_enabled = false.
import { randomUUID } from "node:crypto";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import type { FinanceContractRow, FinanceQontoDocumentRow, FinanceQontoLinkRow } from "@/lib/supabase/finance.types";
import { QONTO_API_BASE, parisDay, qontoConfigured } from "./qonto-payments";
import { syncQontoInvoices, type QontoSyncResult } from "./qonto";
import {
  billingPeriod, clientPayload, invoicePayload, linesFromContracts, periodLabel, qontoErrorMessage, quotePayload, sendPayload, totalHtCents,
  type BillingLine, type QontoBillingSettings,
} from "./qonto-billing-model";

const db = () => getSupabaseServerClient();
type Env = Record<string, string | undefined>;

export class QontoBillingError extends Error {
  constructor(message: string) { super(message); this.name = "QontoBillingError"; }
}

export type QontoDocumentRow = FinanceQontoDocumentRow;

const DEFAULT_SETTINGS: QontoBillingSettings = { writes_enabled: false, monthly_drafts: false, vat_rate: "0.2", vat_exemption_reason: null, terms_and_conditions: "Paiement à réception de facture.", payment_days: 30, quote_validity_days: 30 };

export async function readBillingSettings(): Promise<QontoBillingSettings | null> {
  const r = await db().from("finance_qonto_settings").select("*").eq("id", 1).maybeSingle();
  if (r.error) return null;
  return { ...DEFAULT_SETTINGS, ...(r.data as Partial<QontoBillingSettings> | null ?? {}) };
}

/** Appel Qonto authentifié. Clé d'idempotence sur les créations (une relance ne crée jamais un doublon). */
async function qonto(env: Env, method: "GET" | "POST" | "DELETE", path: string, body?: unknown, idempotencyKey?: string): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { Authorization: `${env.QONTO_API_LOGIN?.trim()}:${env.QONTO_API_SECRET_KEY?.trim()}`, Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["X-Qonto-Idempotency-Key"] = idempotencyKey;
  let response: Response;
  try {
    response = await fetch(new URL(path, QONTO_API_BASE), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(25_000) });
  } catch { throw new QontoBillingError("Qonto ne répond pas, réessayez dans un instant."); }
  const json = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) throw new QontoBillingError(qontoErrorMessage(response.status, json));
  return json ?? {};
}

async function writable(env: Env): Promise<QontoBillingSettings> {
  if (!qontoConfigured(env)) throw new QontoBillingError("Qonto n'est pas relié (QONTO_API_LOGIN / QONTO_API_SECRET_KEY dans Vercel).");
  const settings = await readBillingSettings();
  if (!settings) throw new QontoBillingError("Réglages indisponibles : appliquer la migration finance_qonto_documents.");
  if (!settings.writes_enabled) throw new QontoBillingError("Écritures Qonto désactivées : activez-les dans les réglages de facturation.");
  return settings;
}

/** Client Qonto du client CODE-V OS : lien existant, sinon création dans Qonto puis lien manuel. */
async function ensureQontoClient(env: Env, clientId: string): Promise<{ qontoClientId: string; email: string | null }> {
  const [client, link] = await Promise.all([
    db().from("clients").select("id,name,company_name,email").eq("id", clientId).maybeSingle(),
    db().from("finance_qonto_client_links").select("*").eq("client_id", clientId).limit(1),
  ]);
  if (client.error || !client.data) throw new QontoBillingError("Client introuvable.");
  const row = client.data as { id: string; name: string; company_name: string | null; email: string | null };
  const existing = (link.data ?? [])[0] as FinanceQontoLinkRow | undefined;
  if (existing) return { qontoClientId: existing.qonto_client_id, email: row.email };
  const created = await qonto(env, "POST", "/v2/clients", clientPayload(row), `codev-client-${clientId}`);
  const id = (created.client as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string") throw new QontoBillingError("Création du client Qonto : réponse illisible.");
  await db().from("finance_qonto_client_links").upsert({ qonto_client_id: id, qonto_client_name: clientPayload(row).name, client_id: clientId, source: "manual" }, { onConflict: "qonto_client_id" });
  return { qontoClientId: id, email: row.email };
}

/** IBAN du compte principal (affiché sur la facture). Lecture seule ; absent si illisible. */
async function organizationIban(env: Env): Promise<string | null> {
  try {
    const org = (await qonto(env, "GET", "/v2/organization")).organization as { bank_accounts?: { iban?: unknown; main?: unknown; status?: unknown }[] } | undefined;
    const accounts = (org?.bank_accounts ?? []).filter((a) => typeof a.iban === "string" && a.status !== "closed");
    const main = accounts.find((a) => a.main === true) ?? accounts[0];
    return typeof main?.iban === "string" ? main.iban : null;
  } catch { return null; }
}

async function updateDoc(id: string, values: Partial<QontoDocumentRow>) {
  await db().from("finance_qonto_documents").update({ ...values, updated_at: new Date().toISOString() }).eq("id", id);
}

/** Crée un brouillon de devis ou de facture dans Qonto. La ligne locale est écrite AVANT l'appel (idempotence). */
export async function createQontoDraft(input: { kind: "quote" | "invoice"; clientId: string; lines: BillingLine[]; title: string; actor: string | null; source?: "manual" | "monthly"; period?: string | null; now?: Date; env?: Env; existingId?: string }): Promise<QontoDocumentRow> {
  const env = input.env ?? process.env;
  const settings = await writable(env);
  if (!input.lines.length) throw new QontoBillingError("Aucune ligne à facturer.");
  if (input.lines.some((l) => !(l.quantity > 0) || l.unit_price_cents < 0 || l.title.trim().length < 2)) throw new QontoBillingError("Ligne invalide (intitulé, quantité ou prix).");
  const issueDate = parisDay(input.now ?? new Date());
  const id = input.existingId ?? randomUUID();
  if (!input.existingId) {
    const insert = await db().from("finance_qonto_documents").insert({ id, kind: input.kind, client_id: input.clientId, status: "pending", source: input.source ?? "manual", period: input.period ?? null,
      title: input.title.slice(0, 200), lines: input.lines, total_ht_cents: totalHtCents(input.lines), issue_date: issueDate, created_by: input.actor });
    if (insert.error) throw new QontoBillingError(insert.error.code === "23505" ? "Facture du mois déjà préparée pour ce client." : "Écriture locale impossible (migration finance_qonto_documents ?).");
  }
  try {
    const { qontoClientId } = await ensureQontoClient(env, input.clientId);
    const header = input.title;
    const response = input.kind === "invoice"
      ? (await qonto(env, "POST", "/v2/client_invoices", invoicePayload({ qontoClientId, issueDate, lines: input.lines, settings, iban: await organizationIban(env), header }), `codev-doc-${id}`)).client_invoice
      : (await qonto(env, "POST", "/v2/quotes", quotePayload({ qontoClientId, issueDate, lines: input.lines, settings, header }), `codev-doc-${id}`)).quote;
    const doc = response as { id?: unknown; due_date?: unknown; expiry_date?: unknown; number?: unknown; quote_number?: unknown } | undefined;
    if (typeof doc?.id !== "string") throw new QontoBillingError("Réponse Qonto illisible.");
    const due = typeof doc.due_date === "string" ? doc.due_date : typeof doc.expiry_date === "string" ? doc.expiry_date : null;
    const number = typeof doc.number === "string" ? doc.number : typeof doc.quote_number === "string" ? doc.quote_number : null;
    await updateDoc(id, { qonto_id: doc.id, qonto_client_id: qontoClientId, status: "draft", due_date: due, number, error: null });
  } catch (error) {
    const message = error instanceof QontoBillingError ? error.message : "Création impossible dans Qonto.";
    await updateDoc(id, { status: "failed", error: message });
    throw new QontoBillingError(message);
  }
  return (await db().from("finance_qonto_documents").select("*").eq("id", id).single()).data as QontoDocumentRow;
}

async function readDoc(id: string): Promise<QontoDocumentRow> {
  const r = await db().from("finance_qonto_documents").select("*").eq("id", id).maybeSingle();
  if (r.error || !r.data) throw new QontoBillingError("Document introuvable.");
  return r.data as QontoDocumentRow;
}

/** Validation par l'administrateur : facture finalisée (numéro attribué) puis envoyée ; devis envoyé. */
export async function validateAndSend(docId: string, env: Env = process.env): Promise<QontoDocumentRow> {
  await writable(env);
  const doc = await readDoc(docId);
  if (doc.status !== "draft" || !doc.qonto_id) throw new QontoBillingError("Seul un brouillon présent dans Qonto peut être validé.");
  const client = await db().from("clients").select("email").eq("id", doc.client_id).maybeSingle();
  const email = (client.data as { email: string | null } | null)?.email?.trim();
  if (!email) throw new QontoBillingError("Pas d'e-mail pour ce client : renseignez-le dans sa fiche avant l'envoi.");
  let number = doc.number;
  if (doc.kind === "invoice") {
    const finalized = (await qonto(env, "POST", `/v2/client_invoices/${encodeURIComponent(doc.qonto_id)}/finalize`)).client_invoice as { number?: unknown; invoice_number?: unknown; due_date?: unknown } | undefined;
    number = typeof finalized?.number === "string" ? finalized.number : typeof finalized?.invoice_number === "string" ? finalized.invoice_number : number;
    // Facture finalisée : elle n'est plus un brouillon même si l'envoi échoue ensuite.
    await updateDoc(doc.id, { number, status: "sent", error: null });
    await qonto(env, "POST", `/v2/client_invoices/${encodeURIComponent(doc.qonto_id)}/send`, sendPayload("invoice", email, number))
      .catch(async (error) => { await updateDoc(doc.id, { error: `Facture validée dans Qonto mais e-mail non envoyé : ${(error as Error).message}`.slice(0, 480) }); throw error; });
  } else {
    await qonto(env, "POST", `/v2/quotes/${encodeURIComponent(doc.qonto_id)}/send`, sendPayload("quote", email, number));
  }
  await updateDoc(doc.id, { status: "sent", sent_at: new Date().toISOString(), number, error: null });
  return readDoc(doc.id);
}

/** Supprime un brouillon (dans Qonto puis ici). Un document validé ne se supprime jamais. */
export async function deleteDraft(docId: string, env: Env = process.env): Promise<void> {
  await writable(env);
  const doc = await readDoc(docId);
  if (doc.status === "sent") throw new QontoBillingError("Document déjà validé : il ne se supprime pas (annulation à faire dans Qonto).");
  if (doc.qonto_id && doc.status === "draft")
    await qonto(env, "DELETE", doc.kind === "invoice" ? `/v2/client_invoices/${encodeURIComponent(doc.qonto_id)}` : `/v2/quotes/${encodeURIComponent(doc.qonto_id)}`);
  await updateDoc(doc.id, { status: "deleted" });
}

/** Relance d'une création échouée (même clé d'idempotence : pas de doublon si Qonto avait déjà créé le document). */
export async function retryDraft(docId: string, actor: string | null, env: Env = process.env): Promise<QontoDocumentRow> {
  const doc = await readDoc(docId);
  if (doc.status !== "failed" && doc.status !== "pending") throw new QontoBillingError("Rien à relancer.");
  return createQontoDraft({ kind: doc.kind, clientId: doc.client_id, lines: doc.lines, title: doc.title, actor, source: doc.source, period: doc.period, env, existingId: doc.id });
}

export async function listClientDocuments(clientId: string): Promise<QontoDocumentRow[] | null> {
  const r = await db().from("finance_qonto_documents").select("*").eq("client_id", clientId).neq("status", "deleted").order("created_at", { ascending: false }).limit(100);
  return r.error ? null : r.data as QontoDocumentRow[];
}

/** Brouillons en attente de validation, tous clients (audit de midi). */
export async function countDraftsByClient(): Promise<Map<string, number>> {
  const r = await db().from("finance_qonto_documents").select("client_id").in("status", ["draft", "failed"]).limit(2000);
  const out = new Map<string, number>();
  for (const row of (r.error ? [] : r.data ?? []) as { client_id: string }[]) out.set(row.client_id, (out.get(row.client_id) ?? 0) + 1);
  return out;
}

/** 1er du mois (et jours suivants, idempotent) : une facture brouillon par client à partir de ses contrats mensuels actifs. */
export async function prepareMonthlyInvoices(now = new Date(), env: Env = process.env): Promise<{ disabled: true } | { prepared: number; failed: number; skipped: number }> {
  const settings = await readBillingSettings();
  if (!settings?.writes_enabled || !settings.monthly_drafts || !qontoConfigured(env)) return { disabled: true };
  const day = parisDay(now);
  const period = billingPeriod(day);
  const [contracts, existing] = await Promise.all([
    db().from("finance_client_contracts").select("*").eq("status", "active").eq("billing_frequency", "mensuel").limit(2000),
    db().from("finance_qonto_documents").select("id,client_id,status,updated_at").eq("source", "monthly").eq("period", period).neq("status", "deleted"),
  ]);
  if (contracts.error || existing.error) throw new QontoBillingError("Lecture des contrats impossible.");
  const done = new Map(((existing.data ?? []) as { id: string; client_id: string; status: string; updated_at: string }[]).map((r) => [r.client_id, r]));
  const byClient = new Map<string, FinanceContractRow[]>();
  for (const c of (contracts.data ?? []) as FinanceContractRow[]) byClient.set(c.client_id, [...(byClient.get(c.client_id) ?? []), c]);
  let prepared = 0, failed = 0, skipped = 0;
  for (const [clientId, rows] of byClient) {
    const lines = linesFromContracts(rows, "mensuel", day);
    const previous = done.get(clientId);
    // Création interrompue depuis plus d'une heure : relancée avec la même clé d'idempotence.
    const stale = previous?.status === "pending" && Date.now() - Date.parse(previous.updated_at) > 3_600_000;
    if (!lines.length || (previous && !stale)) { skipped++; continue; }
    try {
      await createQontoDraft({ kind: "invoice", clientId, lines, title: periodLabel(period), actor: null, source: "monthly", period, now, env, existingId: stale ? previous.id : undefined });
      prepared++;
    } catch { failed++; }
  }
  return { prepared, failed, skipped };
}

/** Étape du planificateur : copie des factures (lecture) puis préparation des factures du mois si activée. */
export async function runQontoTick(now = new Date()): Promise<QontoSyncResult & { monthly?: unknown }> {
  const sync = await syncQontoInvoices(now);
  const monthly = await prepareMonthlyInvoices(now).catch(() => ({ failed: 1 }));
  return { ...sync, monthly };
}
