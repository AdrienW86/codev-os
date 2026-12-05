import "server-only";
import { googleAccessToken, providerJson } from "@/lib/providers/api";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";

/**
 * Création, en un clic de l'administrateur, des deux actions de conversion « site » d'un
 * compte Google Ads client (demande envoyée par formulaire, clic sur le téléphone), puis
 * lecture de leurs étiquettes (AW-…/libellé) à poser dans la balise du site.
 *
 * Modèles figés : aucune donnée venant d'une IA ou du navigateur n'entre dans l'opération.
 * Idempotent : une action portant déjà le même nom est réutilisée, jamais dupliquée.
 */
export const SITE_CONVERSION_TEMPLATES = [
  { key: "lead", name: "Site - Demande envoyée (CODE-V OS)", category: "SUBMIT_LEAD_FORM" },
  { key: "phone", name: "Site - Clic téléphone (CODE-V OS)", category: "PHONE_CALL_LEAD" },
] as const;

export type SiteConversionTags = {
  conversionId: string;
  lead: { actionId: string; sendTo: string };
  phone: { actionId: string; sendTo: string };
  createdActionIds: string[];
  at: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CUSTOMER = /^\d{10}$/;
const SEND_TO = /AW-\d{6,15}\/[A-Za-z0-9_-]{6,40}/;

export function conversionActionCreate(template: (typeof SITE_CONVERSION_TEMPLATES)[number]) {
  return {
    name: template.name,
    type: "WEBPAGE",
    category: template.category,
    status: "ENABLED",
    countingType: "ONE_PER_CLICK",
    primaryForGoal: true,
    clickThroughLookbackWindowDays: 30,
    valueSettings: { defaultValue: 1, alwaysUseDefaultValue: true },
  };
}

/** Extrait « AW-…/libellé » de l'extrait d'événement renvoyé par Google, ou null. */
export function sendToFromSnippets(snippets: unknown): string | null {
  if (!Array.isArray(snippets)) return null;
  for (const snippet of snippets) {
    const text = snippet && typeof snippet === "object" ? (snippet as { eventSnippet?: unknown }).eventSnippet : null;
    const match = typeof text === "string" ? text.match(SEND_TO) : null;
    if (match) return match[0];
  }
  return null;
}

/** Le compte suit ses conversions via le compte administrateur : rien n'est créé. */
export class CrossAccountTrackingError extends Error {
  constructor(readonly tagId: string) {
    super(`Ce compte utilise le suivi des conversions du compte administrateur (${tagId}). Aucune action créée : elles se gèrent dans le compte administrateur.`);
  }
}

type Row = { conversionAction?: { id?: string | number; name?: string; status?: string; tagSnippets?: unknown } };

export async function setupSiteConversionActions(
  actor: Actor & { kind: "admin" },
  clientId: string,
  env: Record<string, string | undefined> = process.env,
): Promise<SiteConversionTags> {
  if (!UUID.test(clientId)) throw new Error("Client invalide.");
  if (env.CODEV_GOOGLE_ADS_WRITES_ENABLED !== "true") throw new Error("Écriture Google Ads non activée.");
  const db = getSupabaseServerClient();
  const { data: connection, error } = await db.from("client_connections")
    .select("id,external_account_id,status,metadata").eq("client_id", clientId)
    .eq("provider", "google_ads").maybeSingle();
  if (error || !connection || connection.status !== "connected") throw new Error("Compte Google Ads client non connecté.");
  const account = String(connection.external_account_id ?? "").replace(/-/g, "");
  if (!CUSTOMER.test(account)) throw new Error("Compte Google Ads invalide.");
  const metadata = (connection.metadata ?? {}) as Record<string, unknown>;
  const manager = typeof metadata.manager_customer_id === "string" ? metadata.manager_customer_id.replace(/-/g, "") : null;
  if (manager && !CUSTOMER.test(manager)) throw new Error("Compte administrateur invalide.");

  const token = await googleAccessToken("google-ads", {
    clientId: env.GOOGLE_ADS_CLIENT_ID, clientSecret: env.GOOGLE_ADS_CLIENT_SECRET, refreshToken: env.GOOGLE_ADS_REFRESH_TOKEN,
  });
  const headers = {
    Authorization: `Bearer ${token}`, ...(env.GOOGLE_ADS_DEVELOPER_TOKEN ? { "developer-token": env.GOOGLE_ADS_DEVELOPER_TOKEN } : {}),
    "Content-Type": "application/json", ...(manager ? { "login-customer-id": manager } : {}),
  };
  const base = `https://googleads.googleapis.com/v25/customers/${account}`;
  const search = async (query: string) => (await providerJson<{ results?: Row[] }>("google-ads", `${base}/googleAds:search`,
    { method: "POST", headers, body: JSON.stringify({ query }) })).results ?? [];

  // Suivi des conversions du compte administrateur (multicompte) : les actions du client sont alors
  // ignorées par Google. Ne rien créer, l'étiquette à poser est celle du compte administrateur.
  const setting = (await providerJson<{ results?: { customer?: { conversionTrackingSetting?: { conversionTrackingId?: string | number; crossAccountConversionTrackingId?: string | number } } }[] }>(
    "google-ads", `${base}/googleAds:search`, { method: "POST", headers, body: JSON.stringify({
      query: "SELECT customer.conversion_tracking_setting.conversion_tracking_id, customer.conversion_tracking_setting.cross_account_conversion_tracking_id FROM customer LIMIT 1",
    }) })).results?.[0]?.customer?.conversionTrackingSetting;
  const crossAccount = setting?.crossAccountConversionTrackingId ? String(setting.crossAccountConversionTrackingId) : null;
  if (crossAccount && /^\d+$/.test(crossAccount)) {
    await writeAudit(actor, { action: "ads.conversion_actions.cross_account", resource_type: "client", resource_id: clientId,
      metadata: { account, crossAccount } });
    throw new CrossAccountTrackingError(`AW-${crossAccount}`);
  }

  const names = SITE_CONVERSION_TEMPLATES.map((t) => `'${t.name}'`).join(", ");
  const existing = await search(`SELECT conversion_action.id, conversion_action.name, conversion_action.status FROM conversion_action WHERE conversion_action.name IN (${names}) AND conversion_action.status != 'REMOVED'`);
  const ids = new Map<string, string>();
  for (const row of existing) {
    const action = row.conversionAction;
    if (action?.name && /^\d+$/.test(String(action.id))) ids.set(action.name, String(action.id));
  }
  const missing = SITE_CONVERSION_TEMPLATES.filter((t) => !ids.has(t.name));
  const createdActionIds: string[] = [];
  if (missing.length) {
    await writeAudit(actor, { action: "ads.conversion_actions.create_requested", resource_type: "client", resource_id: clientId,
      metadata: { account, names: missing.map((t) => t.name) } });
    const result = await providerJson<{ results?: { resourceName?: string }[] }>("google-ads", `${base}/conversionActions:mutate`, {
      method: "POST", headers,
      body: JSON.stringify({ operations: missing.map((t) => ({ create: conversionActionCreate(t) })), partialFailure: false, validateOnly: false }),
    });
    for (const [index, item] of (result.results ?? []).entries()) {
      const id = item.resourceName?.match(new RegExp(`^customers/${account}/conversionActions/(\\d+)$`))?.[1];
      if (!id) throw new Error("Réponse Google Ads inattendue.");
      ids.set(missing[index].name, id);
      createdActionIds.push(id);
    }
  }

  const lead = ids.get(SITE_CONVERSION_TEMPLATES[0].name), phone = ids.get(SITE_CONVERSION_TEMPLATES[1].name);
  if (!lead || !phone) throw new Error("Actions de conversion introuvables après création.");
  const snippets = await search(`SELECT conversion_action.id, conversion_action.tag_snippets FROM conversion_action WHERE conversion_action.id IN (${lead}, ${phone})`);
  const sendTo = new Map(snippets.map((row) => [String(row.conversionAction?.id), sendToFromSnippets(row.conversionAction?.tagSnippets)]));
  const leadSendTo = sendTo.get(lead), phoneSendTo = sendTo.get(phone);
  if (!leadSendTo || !phoneSendTo) throw new Error("Étiquettes de conversion non renvoyées par Google Ads.");
  const conversionId = leadSendTo.split("/")[0];
  if (phoneSendTo.split("/")[0] !== conversionId) throw new Error("Identifiants de balise incohérents.");

  const tags: SiteConversionTags = {
    conversionId, lead: { actionId: lead, sendTo: leadSendTo }, phone: { actionId: phone, sendTo: phoneSendTo },
    createdActionIds, at: new Date().toISOString(),
  };
  const { error: saveError } = await db.from("client_connections")
    .update({ metadata: { ...metadata, site_conversion_tags: tags } }).eq("id", connection.id);
  if (saveError) throw new Error("Étiquettes lues mais non enregistrées.");
  await writeAudit(actor, { action: "ads.conversion_actions.ready", resource_type: "client", resource_id: clientId,
    metadata: { account, ...tags } });
  return tags;
}
