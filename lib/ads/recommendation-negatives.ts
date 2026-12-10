// Recommandation Google Ads → exclusion en un clic (pur, testé). Les constats « termes coûteux sans conversion » et
// « recherches que le client exclut » de l'Agent Google Ads citent les termes lus dans Google Ads, entre guillemets
// français, avec leur coût et leurs clics. L'administrateur qui clique « Exclure ces recherches » décide : chaque terme
// devient un mot-clé négatif en correspondance EXACTE (le plus étroit) sur la campagne du constat, inscrit au journal
// du pilote automatique, donc visible et annulable comme les exclusions automatiques.
export const NEGATIVE_KINDS = ["wasted_terms", "excluded_terms"] as const;
export type RecommendationNegatives = { campaignId: string; kind: (typeof NEGATIVE_KINDS)[number]; terms: { keyword: string; cost: number | null; clicks: number | null }[] };

const QUOTED = /^«\s*(.+?)\s*»\s*(?:\((.*)\))?\s*$/;
const money = (text: string) => { const m = /([\d\s ]+(?:,\d+)?)\s*€/.exec(text); return m ? Number(m[1].replace(/[\s ]/g, "").replace(",", ".")) : null; };
const clicks = (text: string) => { const m = /(\d+)\s*clics?/.exec(text); return m ? Number(m[1]) : null; };
const norm = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Termes excluables d'une recommandation, ou null si elle ne porte pas sur des termes d'une campagne Search. */
export function negativesFromRecommendation(payload: unknown, excludedAlready: readonly string[] = []): RecommendationNegatives | null {
  const data = (payload ?? {}) as Record<string, unknown>;
  const kind = NEGATIVE_KINDS.find((item) => item === data.kind);
  const campaignId = typeof data.campaign_id === "string" && /^\d{1,20}$/.test(data.campaign_id) ? data.campaign_id : null;
  if (!kind || !campaignId || !Array.isArray(data.items)) return null;
  const known = new Set(excludedAlready.map(norm));
  const terms: RecommendationNegatives["terms"] = [];
  for (const item of data.items) {
    if (typeof item !== "string") continue;
    const match = QUOTED.exec(item.trim());
    if (!match) continue;
    const keyword = match[1].replace(/\s+/g, " ").trim();
    // Mêmes limites que le pilote automatique (et que la contrainte de la table du journal).
    if (!keyword || keyword.length > 80 || /[\r\n"[\]]/.test(keyword) || keyword.split(" ").length > 10 || known.has(norm(keyword))) continue;
    known.add(norm(keyword));
    const detail = match[2] ?? "";
    terms.push({ keyword, cost: money(detail), clicks: clicks(detail) });
  }
  return terms.length ? { campaignId, kind, terms: terms.slice(0, 25) } : null;
}
