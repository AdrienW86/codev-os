"use server";

import { revalidatePath } from "next/cache";
import { requireAdminWriter, SimulationWriteBlocked } from "@/lib/core/guards";
import { writeAudit } from "@/lib/core/audit";
import { safeGet } from "@/lib/providers/safe-http";
import { normalizeName } from "@/lib/local-competition/model";
import { parseLines, readCityGeocode, type RankingCity } from "@/lib/keyword-ranking/model";
import { getCompetitorWatchDashboard, saveKeywordRankingSettings } from "@/lib/competitor-watch/dashboard";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type KeywordRankingState = { ok?: boolean; message?: string };

/** Commune française → coordonnées (Géoplateforme IGN, service public gratuit). */
async function geocodeCity(name: string): Promise<RankingCity | null> {
  const response = await safeGet(`https://data.geopf.fr/geocodage/search?${new URLSearchParams({ q: name, limit: "1", index: "address", type: "municipality" })}`, { provider: "geopf", timeoutMs: 10_000, maxBytes: 200_000, accept: "application/json" });
  if (response.status !== 200) return null;
  try { return readCityGeocode(name, JSON.parse(response.body)); } catch { return null; }
}

/** Classement quotidien par mot clé : mots clés de la campagne Google Ads et villes d'où les poser. */
export async function saveKeywordRankingAction(_: KeywordRankingState, form: FormData): Promise<KeywordRankingState> {
  let actor;
  try { actor = await requireAdminWriter(); } catch (error) {
    if (error instanceof SimulationWriteBlocked) return { ok: false, message: error.message };
    throw error;
  }
  const clientId = String(form.get("client") ?? "");
  if (!uuid.test(clientId)) return { ok: false, message: "Client invalide." };
  const keywords = parseLines(form.get("ads_keywords"), "keywords");
  if (!keywords.ok) return { ok: false, message: keywords.message };
  const names = parseLines(form.get("ads_cities"), "cities");
  if (!names.ok) return { ok: false, message: names.message };
  const known = (await getCompetitorWatchDashboard(clientId).catch(() => null))?.ranking.cities ?? [];
  const cities: RankingCity[] = [];
  for (const name of names.lines) {
    const same = known.find((city) => normalizeName(city.name) === normalizeName(name));
    const city = same ?? await geocodeCity(name).catch(() => null);
    if (!city) return { ok: false, message: `Ville introuvable : « ${name} ». Écrivez le nom de la commune (ex. « Bourgoin-Jallieu »).` };
    cities.push(city);
  }
  const result = await saveKeywordRankingSettings(actor.userId, clientId, { keywords: keywords.lines, cities });
  if (result.ok) {
    await writeAudit(actor, { action: "keyword_ranking.settings_saved", resource_type: "client", resource_id: clientId, metadata: { keywords: keywords.lines, cities: cities.map((c) => c.name) } }).catch(() => undefined);
    revalidatePath("/analytics");
  }
  return result;
}
