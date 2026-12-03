// Écran « Services du client » : ce que l'agence fait pour un client, service par service.
// Fonction pure à partir de faits lus en base : état, dernière analyse, prochaine analyse, raison d'un blocage.
// Jamais de date ou de valeur inventée : un fait absent s'affiche « jamais » ou « non planifiée ».
import type { ServiceId } from "@/lib/services/catalog";

export type LineId = "google-business" | "search-console" | "audience" | "positions" | "google-ads" | "local-services" | "social" | "site" | "prospection" | "reports";
export type LineState = "autonomous" | "watch" | "blocked" | "not_tracked";
export type ServiceLine = {
  id: LineId; parent: ServiceId | "always"; label: string; state: LineState; detail: string;
  lastAt: string | null; nextAt: string | null; blocker: string | null; href: string; launchTask: string | null;
};

export type ServiceLineFacts = {
  clientId: string;
  website: string | null;
  /** Services souscrits (actifs ou à configurer). */
  subscribed: ReadonlySet<ServiceId>;
  /** Connexions du client : fournisseur → statut. */
  connections: Readonly<Record<string, string>>;
  /** Dernier relevé archivé par fournisseur (metric_snapshots.fetched_at, le plus récent). */
  snapshots: Readonly<Record<string, string | null>>;
  /** Automatisations actives du client (ou globales) : prochaine et dernière exécution. */
  automations: readonly { run_type: string; client_id: string | null; next_run_at: string | null; last_run_at: string | null }[];
  lastPerformanceAudit: string | null;
  localSeoAt: string | null;
  reviews: { enabled: boolean; lastSyncAt: string | null; lastError: string | null } | null;
  adsAutopilotMode: string | null;
  /** Incidents ouverts par source (monitoring, seo, ads, publications…). */
  openIncidents: Readonly<Record<string, number>>;
  publication: { configured: boolean; scheduledNext7Days: number; failedDeliveries: number; lastPublishedAt: string | null } | null;
  prospection: { workspaces: number; lastMessageAt: string | null } | null;
};

/** Au-delà, un relevé est trop ancien pour qu'on dise que le service tourne seul. */
export const STALE_DAYS: Record<LineId, number> = {
  "google-business": 10, "search-console": 4, audience: 4, positions: 10, "google-ads": 3, "local-services": 0, social: 7, site: 10, prospection: 0, reports: 40,
};

const DAY = 86_400_000;
const connected = (status: string | undefined) => status === "active" || status === "connected" || status === "configured";
const latest = (...values: (string | null | undefined)[]) => values.filter((v): v is string => Boolean(v)).sort().at(-1) ?? null;
const earliest = (...values: (string | null | undefined)[]) => values.filter((v): v is string => Boolean(v)).sort()[0] ?? null;

export function buildServiceLines(facts: ServiceLineFacts, now = new Date()): ServiceLine[] {
  const base = `/clients/${facts.clientId}`;
  const auto = (runType: string) => facts.automations.filter((a) => a.run_type === runType && (a.client_id === null || a.client_id === facts.clientId));
  const next = (runType: string) => earliest(...auto(runType).map((a) => a.next_run_at));
  const ran = (runType: string) => latest(...auto(runType).map((a) => a.last_run_at));
  const fresh = (id: LineId, at: string | null) => Boolean(at) && now.getTime() - Date.parse(at!) <= STALE_DAYS[id] * DAY;
  const incidents = (source: string) => facts.openIncidents[source] ?? 0;
  const has = (service: ServiceId) => facts.subscribed.has(service);
  const lines: ServiceLine[] = [];
  const line = (id: LineId, parent: ServiceLine["parent"], label: string, input: { lastAt: string | null; nextAt: string | null; blocker: string | null; watch: string | null; ok: string; href: string; launchTask: string | null }) => {
    const state: LineState = input.blocker ? "blocked" : input.watch || !fresh(id, input.lastAt) ? "watch" : "autonomous";
    const detail = input.blocker ?? input.watch ?? (fresh(id, input.lastAt) ? input.ok : input.lastAt ? "Dernier relevé trop ancien : vérifier la planification." : "Aucun relevé pour l'instant.");
    lines.push({ id, parent, label, state, detail, lastAt: input.lastAt, nextAt: input.nextAt, blocker: input.blocker, href: input.href, launchTask: input.launchTask });
  };

  if (has("seo")) {
    const gbp = connected(facts.connections.google_business_profile);
    const reviewsError = facts.reviews?.lastError ? "Avis Google non relevés : activer les API Google Business Profile dans Google Cloud." : null;
    line("google-business", "seo", "Fiche Google", {
      lastAt: latest(facts.localSeoAt, facts.reviews?.lastSyncAt), nextAt: null,
      blocker: !gbp ? "Fiche Google non connectée pour ce client." : reviewsError,
      watch: null, ok: "Statistiques, avis et publications de la fiche suivis.", href: `/avis?client=${facts.clientId}`, launchTask: "local-seo",
    });
    const sc = connected(facts.connections["search-console"]);
    line("search-console", "seo", "Search Console", {
      lastAt: facts.snapshots["search-console"] ?? null, nextAt: next("seo.analyze"),
      blocker: sc ? null : "Propriété Search Console non renseignée.",
      watch: incidents("seo") ? `${incidents("seo")} alerte(s) SEO ouverte(s).` : null,
      ok: "Requêtes, pages et opportunités analysées.", href: `${base}?tab=health`, launchTask: "search-console",
    });
    const ga4 = connected(facts.connections["google-analytics"]), vercel = connected(facts.connections.vercel);
    line("audience", "seo", "Audience (GA4 et Vercel Analytics)", {
      lastAt: latest(facts.snapshots["google-analytics"], facts.snapshots.vercel), nextAt: next("seo.analyze"),
      blocker: !ga4 && !vercel ? "Ni propriété GA4 ni projet Vercel renseignés." : null,
      watch: !ga4 ? "Propriété GA4 à choisir : les demandes ne sont pas reliées aux visites." : !vercel ? "Projet Vercel non renseigné." : null,
      ok: "Visites, sources et conversions suivies.", href: `${base}?tab=agents`, launchTask: "google-analytics",
    });
    line("positions", "seo", "Positions et concurrents", {
      lastAt: latest(facts.snapshots["local-competition"], facts.snapshots["local-geogrid"], facts.snapshots["competitor-ranks"], facts.snapshots["competitor-watch"]), nextAt: null,
      blocker: null, watch: null, ok: "Classement local et concurrents relevés chaque semaine.", href: `/analytics?source=local&client=${facts.clientId}`, launchTask: "local-competition",
    });
  }

  if (has("google-ads")) {
    const ads = connected(facts.connections.google_ads);
    const mode = facts.adsAutopilotMode && facts.adsAutopilotMode !== "off" ? `pilote automatique « ${facts.adsAutopilotMode} »` : "pilote automatique arrêté";
    line("google-ads", "google-ads", "Google Ads", {
      lastAt: latest(facts.snapshots["google-ads"], ran("ads.monitor")), nextAt: next("ads.monitor"),
      blocker: ads ? (auto("ads.monitor").length ? null : "Aucune analyse Google Ads planifiée.") : "Compte Google Ads non connecté.",
      watch: incidents("ads") ? `${incidents("ads")} alerte(s) de campagne ouverte(s).` : null,
      ok: `Campagnes analysées chaque jour, ${mode}.`, href: `${base}?tab=ads`, launchTask: "ads-monitor",
    });
    lines.push({ id: "local-services", parent: "google-ads", label: "Local Services Ads", state: "not_tracked", detail: "Inscription et validation Google à faire par l'administrateur ; suivi des demandes ensuite.", lastAt: null, nextAt: null, blocker: null, href: `${base}?tab=ads`, launchTask: null });
  }

  if (has("social")) {
    const pub = facts.publication;
    line("social", "social", "Réseaux sociaux", {
      lastAt: pub?.lastPublishedAt ?? null, nextAt: null,
      blocker: pub?.configured ? null : "Publications non configurées pour ce client.",
      watch: pub?.failedDeliveries ? `${pub.failedDeliveries} diffusion(s) en échec ou bloquée(s).` : null,
      ok: `${pub?.scheduledNext7Days ?? 0} publication(s) programmée(s) sur 7 jours.`, href: `${base}?tab=publications`, launchTask: "publication-preparation",
    });
  }

  if (has("website") || has("maintenance")) {
    line("site", has("maintenance") ? "maintenance" : "website", "Site et performance", {
      lastAt: latest(facts.lastPerformanceAudit, ran("monitoring.check_sites")), nextAt: next("monitoring.check_sites"),
      blocker: facts.website ? null : "Adresse du site absente de la fiche client.",
      watch: incidents("monitoring") ? `${incidents("monitoring")} alerte(s) technique(s) ouverte(s).` : null,
      ok: "Disponibilité contrôlée chaque jour, Lighthouse chaque semaine.", href: `${base}?tab=health`, launchTask: "lighthouse",
    });
  }

  // Prospection et e-mailing : disponible pour tout client, à la demande.
  const prospect = facts.prospection;
  lines.push({ id: "prospection", parent: "always", label: "Prospection e-mailing", state: prospect?.workspaces ? "autonomous" : "not_tracked",
    detail: prospect?.workspaces ? "Listes de prescripteurs et e-mails préparés à la demande." : "Aucune campagne de prospection pour ce client.",
    lastAt: prospect?.lastMessageAt ?? null, nextAt: null, blocker: null, href: `/acquisition?client=${facts.clientId}`, launchTask: "prospection" });

  line("reports", "reporting", "Rapports", {
    lastAt: ran("report.generate"), nextAt: next("report.generate"),
    blocker: auto("report.generate").length ? null : "Aucun rapport planifié.", watch: null,
    ok: "Rapport hebdomadaire et bilan mensuel préparés.", href: `/reports?client=${facts.clientId}`, launchTask: "report-generate",
  });
  return lines;
}

export const launchHref = (clientId: string, task: string) => `/lancer?client=${clientId}#task-${task}`;

export const lineStateLabels: Record<LineState, { label: string; tone: "green" | "amber" | "red" | "neutral" }> = {
  autonomous: { label: "Autonome", tone: "green" },
  watch: { label: "À surveiller", tone: "amber" },
  blocked: { label: "Bloqué", tone: "red" },
  not_tracked: { label: "Non suivi", tone: "neutral" },
};
