// Clients dont le rapport Google Ads récurrent part seul après approbation (transport « approved_auto ») : pour eux,
// l'approbation du rapport vaut envoi au client, elle reste donc une décision de l'administrateur.
type Db = { from: (table: "client_ads_report_settings") => { select: (columns: string) => PromiseLike<{ data: unknown[] | null; error: unknown }> } };

export async function loadAdsAutoSendClients(db: unknown): Promise<Set<string>> {
  const { data, error } = await (db as Db).from("client_ads_report_settings").select("client_id,config");
  if (error || !data) throw new Error("ads report settings read");
  return adsAutoSendClients(data as { client_id: string; config: unknown }[]);
}

/** Pur : un client est en envoi automatique si son réglage le dit ; un réglage illisible compte comme envoi automatique. */
export function adsAutoSendClients(rows: readonly { client_id: string; config: unknown }[]): Set<string> {
  const out = new Set<string>();
  for (const row of rows) {
    const transport = row.config && typeof row.config === "object" ? (row.config as { transport?: unknown }).transport : undefined;
    if (transport !== "prepare_only") out.add(row.client_id);
  }
  return out;
}
