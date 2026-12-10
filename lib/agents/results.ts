// « Ce que les agents ont fait et rapporté » (pur, testé). Une ligne par agent qui agit pour les clients, sur 30 jours :
// ce qu'il a réellement fait (lignes en base), le résultat mesuré quand il existe, et le seul blocage à lever.
// Règle : chaque nombre vient d'un compteur lu ; un compteur illisible (null) n'est jamais affiché comme « 0 ».
// Un agent qui mesure sans rien produire est signalé « à l'arrêt » : mesurer sans agir n'a aucun sens.
export const RESULTS_WINDOW_DAYS = 30;

export type ResultsCounts = {
  publicationsPublished: number | null; publicationsFailed: number | null;
  blogPublished: number | null; blogTargeted: number | null;
  reviewsNew: number | null; reviewRepliesPublished: number | null; reviewRequestsSent: number | null; reviewSyncErrors: { client: string; error: string }[] | null;
  leadsReceived: number | null; leadsReplied: number | null; leadsWaiting: { count: number; oldestHours: number } | null; leadsWonEur: number | null; leadsAlertMissing: string[] | null;
  adsChangesApplied: number | null; adsWastedCostCut: number | null; adsAutopilotClients: number | null; adsPendingRecommendations: number | null;
  prospectionSent: number | null; prospectionReplied: number | null;
  monitoringResolved: number | null; monitoringOpen: number | null;
  recommendationsDecided: number | null; recommendationsPending: number | null; recommendationsOldestDays: number | null;
};

export type ResultTone = "ok" | "idle" | "blocked";
export type AgentResult = { id: string; name: string; href: string; did: string; gain: string | null; blocker: string | null; tone: ResultTone };

const fr = (n: number) => n.toLocaleString("fr-FR");
const eur = (n: number) => `${n.toLocaleString("fr-FR", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} €`;
const plural = (n: number, one: string, many: string) => `${fr(n)} ${n > 1 ? many : one}`;
const unread = "Données illisibles : rien n’est affirmé.";
const age = (hours: number) => hours >= 48 ? `${Math.floor(hours / 24)} jours` : `${Math.max(1, Math.round(hours))} h`;
const tone = (did: number | null, blocker: string | null): ResultTone => blocker ? "blocked" : did ? "ok" : "idle";

export function buildAgentResults(c: ResultsCounts): AgentResult[] {
  const out: AgentResult[] = [];

  // Publications : ce qui part réellement sur les réseaux.
  {
    const blocker = c.publicationsFailed ? `${plural(c.publicationsFailed, "diffusion en échec", "diffusions en échec")} à reprendre.` : null;
    out.push({ id: "publications", name: "Publications réseaux", href: "/publications", tone: c.publicationsPublished === null ? "idle" : tone(c.publicationsPublished, blocker), blocker,
      did: c.publicationsPublished === null ? unread : `${plural(c.publicationsPublished, "publication diffusée", "publications diffusées")} (Facebook, Instagram, Google, TikTok, Snapchat).`, gain: null });
  }

  // Blog : articles publiés, dont ceux qui visent une recherche réelle (Search Console).
  {
    const did = c.blogPublished === null ? unread : `${plural(c.blogPublished, "article publié", "articles publiés")}${c.blogTargeted ? `, dont ${fr(c.blogTargeted)} sur une recherche Google réelle du client` : ""}.`;
    out.push({ id: "blog", name: "Agent Blog", href: "/blog", did, gain: null, blocker: null, tone: c.blogPublished ? "ok" : "idle" });
  }

  // Avis Google : nouveaux avis, réponses publiées, demandes envoyées.
  {
    const errors = c.reviewSyncErrors ?? [];
    const blocker = errors.length ? `Relevé des avis en échec pour ${plural(errors.length, "client", "clients")} (${[...new Set(errors.map((e) => e.error))].slice(0, 2).join(", ")}) : aucun avis lu, aucune réponse possible.` : null;
    const did = c.reviewRepliesPublished === null || c.reviewsNew === null ? unread
      : `${plural(c.reviewsNew, "nouvel avis lu", "nouveaux avis lus")}, ${plural(c.reviewRepliesPublished, "réponse publiée", "réponses publiées")}${c.reviewRequestsSent ? `, ${plural(c.reviewRequestsSent, "demande d’avis envoyée", "demandes d’avis envoyées")}` : ""}.`;
    out.push({ id: "reviews", name: "Agent Avis Google", href: "/avis", did, gain: null, blocker, tone: tone((c.reviewRepliesPublished ?? 0) + (c.reviewRequestsSent ?? 0), blocker) });
  }

  // Leads : chaque demande de devis doit recevoir une réponse.
  {
    const parts: string[] = [];
    if (c.leadsWaiting?.count) parts.push(`${plural(c.leadsWaiting.count, "demande de devis attend", "demandes de devis attendent")} une réponse depuis ${age(c.leadsWaiting.oldestHours)} (réponse prête, à valider ou à envoyer automatiquement).`);
    if (c.leadsAlertMissing?.length) parts.push(`Aucune adresse d’alerte pour ${c.leadsAlertMissing.slice(0, 3).join(", ")} : l’artisan n’est pas prévenu.`);
    const blocker = parts.length ? parts.join(" ") : null;
    const did = c.leadsReceived === null ? unread : `${plural(c.leadsReceived, "demande de devis reçue", "demandes de devis reçues")}, ${plural(c.leadsReplied ?? 0, "a reçu une réponse", "ont reçu une réponse")}.`;
    out.push({ id: "leads", name: "Agent Leads", href: "/leads", did, gain: c.leadsWonEur ? `${eur(c.leadsWonEur)} de devis signés.` : null, blocker, tone: tone(c.leadsReplied, blocker) });
  }

  // Google Ads : modifications réellement appliquées et dépense sans conversion coupée.
  {
    const applied = c.adsChangesApplied ?? 0;
    const parts: string[] = [];
    if (c.adsAutopilotClients && !applied) parts.push("Pilote automatique actif mais aucune modification en 30 jours : sans conversion mesurée dans Google Ads, il ne coupe que l’évidence.");
    if (c.adsPendingRecommendations) parts.push(`${plural(c.adsPendingRecommendations, "proposition attend", "propositions attendent")} ta décision (exclusions applicables en un clic).`);
    const blocker = parts.length ? parts.join(" ") : null;
    out.push({ id: "google-ads", name: "Agent Google Ads", href: "/advertising", blocker, tone: tone(applied, blocker),
      did: c.adsChangesApplied === null ? unread : `${plural(applied, "modification appliquée", "modifications appliquées")} dans Google Ads (exclusions, pauses).`,
      gain: c.adsWastedCostCut ? `${eur(c.adsWastedCostCut)} dépensés sans conversion sur les recherches coupées, sur les 30 jours avant leur exclusion : dépense évitée à l’avenir.` : null });
  }

  // Prospection : e-mails envoyés et réponses obtenues.
  {
    const did = c.prospectionSent === null ? unread : `${plural(c.prospectionSent, "e-mail de prospection envoyé", "e-mails de prospection envoyés")}.`;
    out.push({ id: "prospection", name: "Prospection", href: "/acquisition", did, gain: c.prospectionReplied ? `${plural(c.prospectionReplied, "réponse obtenue", "réponses obtenues")}.` : null, blocker: null, tone: c.prospectionSent ? "ok" : "idle" });
  }

  // Monitoring : problèmes de site détectés puis disparus.
  {
    const did = c.monitoringResolved === null ? unread : `${plural(c.monitoringResolved, "problème de site résolu", "problèmes de site résolus")}${c.monitoringOpen ? `, ${fr(c.monitoringOpen)} encore ouverts` : ""}.`;
    out.push({ id: "monitoring", name: "Agent Monitoring", href: "/performance", did, gain: null, blocker: null, tone: c.monitoringResolved ? "ok" : "idle" });
  }

  // Décisions : les propositions de tous les agents doivent aboutir.
  {
    const old = c.recommendationsOldestDays ?? 0;
    const blocker = c.recommendationsPending && old >= 7 ? `${plural(c.recommendationsPending, "proposition attend", "propositions attendent")} une décision, la plus ancienne depuis ${fr(old)} jours (closes seules après 30 jours).` : null;
    const did = c.recommendationsDecided === null ? unread : `${plural(c.recommendationsDecided, "proposition décidée ou close", "propositions décidées ou closes")}.`;
    out.push({ id: "decisions", name: "Propositions des agents", href: "/validation", did, gain: null, blocker, tone: tone(c.recommendationsDecided, blocker) });
  }
  return out;
}

/** Résumé d'une phrase : combien d'agents produisent, combien sont bloqués. */
export function resultsSummary(results: readonly AgentResult[]) {
  const blocked = results.filter((r) => r.tone === "blocked").length, ok = results.filter((r) => r.tone === "ok").length;
  return `${plural(ok, "agent a produit", "agents ont produit")} un résultat sur 30 jours${blocked ? `, ${plural(blocked, "est bloqué", "sont bloqués")} : le blocage à lever est écrit sur sa ligne` : ""}.`;
}
