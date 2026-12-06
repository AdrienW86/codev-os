import "server-only";
// Synchro Qonto → CODE-V OS (Finance étape 2). LECTURE SEULE : uniquement des GET sur /v2/client_invoices.
// Identifiants : QONTO_API_LOGIN + QONTO_API_SECRET_KEY (clé API de l'organisation, réglée dans Vercel). Jamais journalisés.
import { getSupabaseServerClient } from "@/lib/supabase/server";
import type { FinanceQontoInvoiceRow, FinanceQontoLinkRow, FinanceQontoSyncRow } from "@/lib/supabase/finance.types";
import {
  QONTO_API_BASE, QONTO_MAX_PAGES, QONTO_PER_PAGE, QONTO_SYNC_INTERVAL_MS, autoMatchClient, nextPage, parisDay, parseQontoInvoice, qontoConfigured,
  summarizePayments, type ClientPaymentSummary, type MatchableClient, type ParsedQontoInvoice,
} from "./qonto-payments";

const db = () => getSupabaseServerClient();

export class QontoReadError extends Error {
  constructor(public code: string) { super(code); this.name = "QontoReadError"; }
}
const errorLabels: Record<string, string> = {
  unauthorized: "Identifiants Qonto refusés (QONTO_API_LOGIN / QONTO_API_SECRET_KEY).",
  forbidden: "Accès refusé par Qonto aux factures clients.",
  rate_limited: "Qonto limite les appels, nouvel essai au prochain passage.",
  unavailable: "Qonto ne répond pas, nouvel essai au prochain passage.",
  invalid_response: "Réponse Qonto illisible.",
  too_many_pages: "Trop de factures pour une synchro (plus de 5 000).",
  storage: "Écriture locale impossible (migration finance_qonto_payments appliquée ?).",
};
export const qontoErrorLabel = (code: string | null) => code ? errorLabels[code] ?? "Synchro Qonto impossible." : null;

/** Toutes les factures clients, page par page. Méthode GET imposée : aucune écriture possible sur le compte Qonto. */
export async function fetchQontoClientInvoices(env: Record<string, string | undefined>, fetcher: typeof fetch = fetch): Promise<unknown[]> {
  const authorization = `${env.QONTO_API_LOGIN?.trim()}:${env.QONTO_API_SECRET_KEY?.trim()}`;
  const all: unknown[] = [];
  let page: number | null = 1;
  for (let i = 0; page !== null; i++) {
    if (i >= QONTO_MAX_PAGES) throw new QontoReadError("too_many_pages");
    const url = new URL("/v2/client_invoices", QONTO_API_BASE);
    url.searchParams.set("page", String(page));
    url.searchParams.set("per_page", String(QONTO_PER_PAGE));
    let response: Response;
    try {
      response = await fetcher(url, { method: "GET", headers: { Authorization: authorization, Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
    } catch { throw new QontoReadError("unavailable"); }
    if (response.status === 401) throw new QontoReadError("unauthorized");
    if (response.status === 403) throw new QontoReadError("forbidden");
    if (response.status === 429) throw new QontoReadError("rate_limited");
    if (!response.ok) throw new QontoReadError("unavailable");
    const body = await response.json().catch(() => null) as { client_invoices?: unknown } | null;
    if (!body || !Array.isArray(body.client_invoices)) throw new QontoReadError("invalid_response");
    all.push(...body.client_invoices);
    page = nextPage(body);
  }
  return all;
}

export type QontoSyncResult = { disabled: true } | { skipped: "recent" } | { invoices: number; linked: number; error?: string };

/** Synchro complète : copie locale des factures + rapprochement automatique des clients (les choix manuels priment). */
export async function syncQontoInvoices(now = new Date(), options: { force?: boolean; env?: Record<string, string | undefined>; fetcher?: typeof fetch } = {}): Promise<QontoSyncResult> {
  const env = options.env ?? process.env;
  if (!qontoConfigured(env)) return { disabled: true };
  const state = await db().from("finance_qonto_sync_state").select("*").eq("id", 1).maybeSingle();
  if (state.error) throw new QontoReadError("storage");
  const last = (state.data as FinanceQontoSyncRow | null)?.last_attempt_at;
  if (!options.force && last && now.getTime() - Date.parse(last) < QONTO_SYNC_INTERVAL_MS) return { skipped: "recent" };
  const stamp = now.toISOString();
  await db().from("finance_qonto_sync_state").upsert({ id: 1, last_attempt_at: stamp });
  try {
    const raw = await fetchQontoClientInvoices(env, options.fetcher);
    const parsed = raw.map((item) => parseQontoInvoice(item, stamp)).filter((row): row is ParsedQontoInvoice => row !== null);
    const linked = await refreshLinks(parsed);
    const rows: FinanceQontoInvoiceRow[] = parsed.map((invoice) => {
      // L'e-mail du client Qonto sert seulement au rapprochement : il n'est pas conservé.
      const row: Partial<ParsedQontoInvoice> = { ...invoice };
      delete row.qonto_client_email;
      return row as FinanceQontoInvoiceRow;
    });
    for (let i = 0; i < rows.length; i += 500) {
      const r = await db().from("finance_qonto_invoices").upsert(rows.slice(i, i + 500), { onConflict: "qonto_id" });
      if (r.error) throw new QontoReadError("storage");
    }
    // Copie conforme : une facture supprimée dans Qonto (brouillon effacé) disparaît aussi ici, après une lecture complète.
    const stale = await db().from("finance_qonto_invoices").delete().lt("synced_at", stamp);
    if (stale.error) throw new QontoReadError("storage");
    await db().from("finance_qonto_sync_state").upsert({ id: 1, last_success_at: stamp, last_error: null, invoices_count: rows.length });
    return { invoices: rows.length, linked };
  } catch (error) {
    const code = error instanceof QontoReadError ? error.code : "unavailable";
    console.error(`[finance] Synchro Qonto en échec : ${code}`);
    await db().from("finance_qonto_sync_state").upsert({ id: 1, last_error: code });
    return { invoices: 0, linked: 0, error: code };
  }
}

/** Rapprochement : nouveaux clients Qonto liés automatiquement s'il n'y a qu'un candidat ; lien manuel jamais modifié. */
async function refreshLinks(invoices: readonly ParsedQontoInvoice[]): Promise<number> {
  const qontoClients = new Map<string, { name: string | null; email: string | null }>();
  for (const invoice of invoices) if (invoice.qonto_client_id && !qontoClients.has(invoice.qonto_client_id))
    qontoClients.set(invoice.qonto_client_id, { name: invoice.qonto_client_name, email: invoice.qonto_client_email });
  if (!qontoClients.size) return 0;
  const [links, clients] = await Promise.all([
    db().from("finance_qonto_client_links").select("*"),
    db().from("clients").select("id,name,company_name,email"),
  ]);
  if (links.error || clients.error) throw new QontoReadError("storage");
  const manual = new Set(((links.data ?? []) as FinanceQontoLinkRow[]).filter((l) => l.source === "manual").map((l) => l.qonto_client_id));
  const upserts = [...qontoClients].filter(([id]) => !manual.has(id)).map(([id, q]) => ({
    qonto_client_id: id, qonto_client_name: q.name, client_id: autoMatchClient(q, (clients.data ?? []) as MatchableClient[]), source: "auto" as const,
  }));
  if (upserts.length) {
    const r = await db().from("finance_qonto_client_links").upsert(upserts, { onConflict: "qonto_client_id" });
    if (r.error) throw new QontoReadError("storage");
  }
  return upserts.filter((u) => u.client_id).length;
}

export type PaymentsOverview = {
  configured: boolean;
  available: boolean;
  sync: FinanceQontoSyncRow | null;
  byClient: Map<string, ClientPaymentSummary>;
  invoicesByClient: Map<string, FinanceQontoInvoiceRow[]>;
  links: FinanceQontoLinkRow[];
};

/** Lecture locale (aucun appel Qonto) : état de paiement par client CODE-V OS. */
export async function loadPaymentsOverview(now = new Date()): Promise<PaymentsOverview> {
  const configured = qontoConfigured(process.env);
  const [invoices, links, sync] = await Promise.all([
    db().from("finance_qonto_invoices").select("*").order("due_date", { ascending: true }).limit(10_000),
    db().from("finance_qonto_client_links").select("*").order("qonto_client_name"),
    db().from("finance_qonto_sync_state").select("*").eq("id", 1).maybeSingle(),
  ]);
  if (invoices.error || links.error || sync.error) return { configured, available: false, sync: null, byClient: new Map(), invoicesByClient: new Map(), links: [] };
  const clientOf = new Map(((links.data ?? []) as FinanceQontoLinkRow[]).filter((l) => l.client_id).map((l) => [l.qonto_client_id, l.client_id as string]));
  const invoicesByClient = new Map<string, FinanceQontoInvoiceRow[]>();
  for (const invoice of (invoices.data ?? []) as FinanceQontoInvoiceRow[]) {
    const clientId = invoice.qonto_client_id ? clientOf.get(invoice.qonto_client_id) : undefined;
    if (clientId) invoicesByClient.set(clientId, [...(invoicesByClient.get(clientId) ?? []), invoice]);
  }
  const today = parisDay(now);
  const byClient = new Map([...invoicesByClient].map(([id, rows]) => [id, summarizePayments(rows, today)]));
  return { configured, available: true, sync: (sync.data as FinanceQontoSyncRow | null) ?? null, byClient, invoicesByClient, links: (links.data ?? []) as FinanceQontoLinkRow[] };
}
