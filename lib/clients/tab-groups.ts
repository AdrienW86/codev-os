// Fiche client en 6 onglets (Concurrence ajouté le 2026-12-16) (2026-12-10) : les 9 vues historiques sont regroupées sous 5 onglets principaux. Les
// identifiants d'URL (?tab=media, ?tab=health…) restent valables : liens des notifications, de l'audit et du
// directeur inchangés. Module pur.
export const clientTabIds = ["overview", "competition", "publications", "media", "ads", "health", "projects", "activity", "agents", "information"] as const;
export type ClientTabId = (typeof clientTabIds)[number];

export type ClientTabGroup = {
  id: "overview" | "competition" | "content" | "ads" | "google" | "settings";
  label: string;
  /** Vues internes du groupe, dans l'ordre ; la première visible est ouverte par l'onglet principal. */
  views: { id: ClientTabId; label: string }[];
  /** Pages globales du même domaine, ouvertes filtrées sur le client. */
  links?: { id: string; label: string; href: (clientId: string) => string }[];
};

export const clientTabGroups: readonly ClientTabGroup[] = [
  { id: "overview", label: "Vue d’ensemble", views: [{ id: "overview", label: "Vue d’ensemble" }] },
  // Concurrence (2026-12-16) : positions Google, Maps, annonces et Local Services face aux concurrents, appels de tous canaux.
  { id: "competition", label: "Concurrence", views: [{ id: "competition", label: "Face aux concurrents" }], links: [
    { id: "competitor-maps", label: "Cartes Google Maps", href: (clientId) => `/analytics?source=local&client=${clientId}#carte-concurrents` },
  ] },
  { id: "content", label: "Publications et photos", views: [{ id: "publications", label: "Publications" }, { id: "media", label: "Photothèque" }] },
  { id: "ads", label: "Publicité", views: [{ id: "ads", label: "Campagnes Google Ads" }], links: [
    { id: "advertising", label: "Espace publicitaire complet", href: (clientId) => `/advertising?client=${clientId}` },
  ] },
  { id: "google", label: "Google et site", views: [{ id: "health", label: "Site, fiche et positions" }], links: [
    { id: "reviews", label: "Avis Google", href: (clientId) => `/avis?client=${clientId}` },
    { id: "leads", label: "Demandes de devis", href: (clientId) => `/leads?client=${clientId}` },
    { id: "analytics", label: "Données détaillées", href: (clientId) => `/analytics?client=${clientId}` },
  ] },
  { id: "settings", label: "Réglages", views: [{ id: "agents", label: "Agents et connexions" }, { id: "information", label: "Informations" }, { id: "projects", label: "Projets et tâches" }, { id: "activity", label: "Historique" }], links: [
    { id: "finance", label: "Prestations et tarifs", href: (clientId) => `/finance?client=${clientId}` },
  ] },
];

export const isClientTabId = (value: unknown): value is ClientTabId => (clientTabIds as readonly unknown[]).includes(value);

/** Groupe qui contient la vue ouverte. */
export function groupOfTab(tab: ClientTabId): ClientTabGroup {
  return clientTabGroups.find((group) => group.views.some((view) => view.id === tab)) ?? clientTabGroups[0];
}

/** Onglets principaux visibles : un groupe s'affiche dès qu'une de ses vues est visible ; il ouvre la première. */
export function visibleTabGroups(visible: (id: ClientTabId) => boolean): { group: ClientTabGroup; views: ClientTabGroup["views"]; first: ClientTabId }[] {
  return clientTabGroups.flatMap((group) => {
    const views = group.views.filter((view) => visible(view.id));
    return views.length ? [{ group, views, first: views[0].id }] : [];
  });
}
