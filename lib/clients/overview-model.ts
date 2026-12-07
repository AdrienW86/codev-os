// Vue d'ensemble d'une fiche client : règles PURES (aucun import) qui transforment les relevés déjà enregistrés
// (contrats, instantanés de mesures, publications, cartes Google Maps) en blocs lisibles. Aucune valeur inventée :
// une donnée absente reste `null` et s'affiche « — » ou comme source non connectée.

export type OverviewPoint = { key: string; label: string; value: number };

// ── Abonnement ─────────────────────────────────────────────────────────────────────────────────────────────────────
export type ContractInput = { name: string; billing_frequency: string; unit_price_cents: number; quantity: number | string; status: string };
export type ServiceFeeInput = { service_type: string; status: string; monthly_fee_eur: number | string | null };
export type SubscriptionLine = { name: string; cents: number; frequency: "mensuel" | "annuel" };
/** monthlyCents : équivalent mensuel (annuel / 12 inclus) ; source : où le tarif a été lu (null = aucun tarif). */
export type Subscription = { monthlyCents: number | null; lines: SubscriptionLine[]; oneOffCount: number; source: "contracts" | "services" | null };

const num = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/**
 * Tarif récurrent du client : les contrats actifs de Finance font foi (mensuel + annuel ramené au mois, prestations
 * ponctuelles comptées à part) ; à défaut, les montants mensuels saisis sur les services actifs du client.
 */
export function subscriptionOf(contracts: ContractInput[], services: ServiceFeeInput[]): Subscription {
  const active = contracts.filter((row) => row.status === "active");
  const lines: SubscriptionLine[] = [];
  let oneOffCount = 0;
  for (const row of active) {
    const price = num(row.unit_price_cents), qty = num(row.quantity);
    if (price === null || qty === null) continue;
    const cents = Math.round(price * qty);
    if (row.billing_frequency === "mensuel" || row.billing_frequency === "annuel") lines.push({ name: row.name, cents, frequency: row.billing_frequency });
    else oneOffCount += 1;
  }
  if (lines.length) {
    const monthlyCents = lines.reduce((sum, line) => sum + (line.frequency === "annuel" ? Math.round(line.cents / 12) : line.cents), 0);
    return { monthlyCents, lines, oneOffCount, source: "contracts" };
  }
  const fees = services.flatMap((row) => {
    const fee = num(row.monthly_fee_eur);
    return row.status === "Actif" && fee !== null && fee > 0 ? [{ name: row.service_type, cents: Math.round(fee * 100), frequency: "mensuel" as const }] : [];
  });
  if (fees.length) return { monthlyCents: fees.reduce((sum, line) => sum + line.cents, 0), lines: fees, oneOffCount, source: "services" };
  return { monthlyCents: null, lines: [], oneOffCount, source: null };
}

// ── Site web (Vercel Web Analytics) ────────────────────────────────────────────────────────────────────────────────
export type SiteSnapshotInput = { period_start: string; period_end: string; fetched_at: string; data: unknown };
export type SiteOverview = {
  periodStart: string; periodEnd: string; fetchedAt: string;
  visitors: number | null; pageviews: number | null; previousVisitors: number | null;
  points: OverviewPoint[];
};

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const DAY = 86_400_000;
const days = (start: string, end: string) => Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1;
const dayLabel = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(iso));

/** Dernier relevé sur environ un mois (≥ 28 jours) de préférence, sinon le dernier relevé disponible. */
export function siteOverviewOf(rows: SiteSnapshotInput[]): SiteOverview | null {
  const sorted = [...rows].sort((a, b) => b.fetched_at.localeCompare(a.fetched_at));
  const row = sorted.find((item) => days(item.period_start, item.period_end) >= 28) ?? sorted[0];
  if (!row) return null;
  const data = record(row.data), previous = record(data.previous);
  const trend = Array.isArray(data.trend) ? data.trend : [];
  const points = trend.flatMap((item) => {
    const point = record(item), ts = typeof point.timestamp === "string" ? point.timestamp : null, value = num(point.visitors);
    return ts && value !== null && !Number.isNaN(Date.parse(ts)) ? [{ key: ts.slice(0, 10), label: dayLabel(ts), value }] : [];
  });
  return {
    periodStart: row.period_start, periodEnd: row.period_end, fetchedAt: row.fetched_at,
    visitors: num(data.visitors), pageviews: num(data.pageviews), previousVisitors: num(previous.visitors), points,
  };
}

/** Évolution en % entre deux valeurs ; null si l'une manque ou si la référence est nulle. */
export function changePercent(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

// ── Google Ads (résumés hebdomadaires) ────────────────────────────────────────────────────────────────────────────
export type AdsWeek = { start: string; end: string; label: string; cost: number | null; clicks: number | null; conversions: number | null; impressions: number | null; campaigns: number | null };
export type AdsOverview = { weeks: AdsWeek[]; latest: AdsWeek | null; previous: AdsWeek | null };

/** Une semaine par début de période (le relevé le plus récent l'emporte), dans l'ordre chronologique, 12 au plus. */
export function adsOverviewOf(rows: SiteSnapshotInput[], max = 12): AdsOverview {
  const byStart = new Map<string, SiteSnapshotInput>();
  for (const row of [...rows].sort((a, b) => b.fetched_at.localeCompare(a.fetched_at))) if (!byStart.has(row.period_start)) byStart.set(row.period_start, row);
  const weeks = [...byStart.values()].sort((a, b) => a.period_start.localeCompare(b.period_start)).slice(-max).map((row) => {
    const data = record(row.data);
    return { start: row.period_start, end: row.period_end, label: dayLabel(row.period_start), cost: num(data.cost), clicks: num(data.clicks), conversions: num(data.conversions), impressions: num(data.impressions), campaigns: num(data.campaigns) };
  });
  return { weeks, latest: weeks.at(-1) ?? null, previous: weeks.at(-2) ?? null };
}

// ── Recherche Google (Search Console) ─────────────────────────────────────────────────────────────────────────────
export type SearchOverview = { periodStart: string; periodEnd: string; clicks: number | null; previousClicks: number | null; impressions: number | null; position: number | null };
export function searchOverviewOf(row: SiteSnapshotInput | null): SearchOverview | null {
  if (!row) return null;
  const data = record(row.data);
  return { periodStart: row.period_start, periodEnd: row.period_end, clicks: num(data.clicks), previousClicks: num(data.previous_clicks), impressions: num(data.impressions), position: num(data.position) };
}

// ── Publications ──────────────────────────────────────────────────────────────────────────────────────────────────
export type DeliveryInput = { publication_id: string; platform: string; status: string; published_at: string | null; updated_at: string };
export type PublicationItem = { publicationId: string; subject: string | null; platforms: string[]; status: string; at: string };

/** Dernières publications envoyées (une ligne par publication, plateformes regroupées), plus récentes d'abord. */
export function recentPublicationsOf(deliveries: DeliveryInput[], subjects: Map<string, string | null>, max = 5): PublicationItem[] {
  const byPublication = new Map<string, PublicationItem>();
  for (const row of deliveries) {
    const at = row.published_at ?? row.updated_at;
    const current = byPublication.get(row.publication_id);
    if (!current) { byPublication.set(row.publication_id, { publicationId: row.publication_id, subject: subjects.get(row.publication_id) ?? null, platforms: [row.platform], status: row.status, at }); continue; }
    if (!current.platforms.includes(row.platform)) current.platforms.push(row.platform);
    if (at > current.at) current.at = at;
    // Un échec sur une plateforme reste visible même si une autre a réussi.
    if (row.status !== "published") current.status = row.status;
  }
  return [...byPublication.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, max);
}
