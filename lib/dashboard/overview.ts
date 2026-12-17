// Accueil simplifié (pur) : 3 blocs. 1) les décisions cruciales qui attendent l'administrateur ; 2) ce que l'agence a
// fait seule ces dernières 24 h ; 3) l'état des équipes d'agents. Jamais un chiffre inventé : une source illisible
// est dite illisible, un zéro n'est pas affiché.
import type { Inbox, InboxSection } from "@/lib/review/inbox";
import type { HealthState } from "@/lib/harness/health";

export type DecisionCard = Pick<InboxSection, "id" | "label" | "href" | "manual" | "items" | "crucial" | "status">;

/** Bloc 1 : seules les sections cruciales avec au moins une décision (ou illisibles), dans l'ordre de la boîte. */
export function decisionCards(inbox: Inbox | null): DecisionCard[] | null {
  if (!inbox) return null;
  return inbox.sections
    .filter((s) => s.crucial && (s.manual > 0 || s.status === "unavailable"))
    .map(({ id, label, href, manual, items, crucial, status }) => ({ id, label, href, manual, items: items.slice(0, 3), crucial, status }));
}

export type ActivityCounts = {
  published: number | null; reportsBuilt: number | null; reportsAutoApproved: number | null;
  runsSucceeded: number | null; runsFailed: number | null; imagesGenerated?: number | null; incidentsResolved: number | null;
};
export type ActivityLine = { key: string; text: string; href: string; tone: "neutral" | "red" };

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** Bloc 2 : lignes lisibles, sans les zéros ; une source illisible est signalée une fois. */
export function activityLines(counts: ActivityCounts): { lines: ActivityLine[]; unreadable: number } {
  const lines: ActivityLine[] = [];
  let unreadable = 0;
  const add = (key: string, value: number | null | undefined, text: (n: number) => string, href: string, tone: ActivityLine["tone"] = "neutral") => {
    if (value === undefined) return;
    if (value === null) { unreadable++; return; }
    if (value > 0) lines.push({ key, text: text(value), href, tone });
  };
  add("published", counts.published, (n) => `${plural(n, "publication diffusée", "publications diffusées")} sur les réseaux`, "/publications/published");
  add("reports", counts.reportsBuilt, (n) => plural(n, "rapport produit", "rapports produits"), "/reports");
  add("auto-approved", counts.reportsAutoApproved, (n) => `${plural(n, "rapport approuvé", "rapports approuvés")} automatiquement`, "/reports?status=approved");
  add("images", counts.imagesGenerated, (n) => plural(n, "image générée par l’Agent Photo", "images générées par l’Agent Photo"), "/publications/images");
  add("runs", counts.runsSucceeded, (n) => plural(n, "analyse d’agent terminée", "analyses d’agents terminées"), "/agents");
  add("failed", counts.runsFailed, (n) => `${plural(n, "analyse en échec", "analyses en échec")} (relancées au prochain passage ou à la main)`, "/agents", "red");
  add("incidents", counts.incidentsResolved, (n) => plural(n, "incident résolu", "incidents résolus"), "/work?kind=incident");
  return { lines, unreadable };
}

export type TeamInput = { id: string; name: string; members: { name: string; state: HealthState }[] };
export type TeamStatus = { id: string; name: string; state: HealthState; problems: string[] };

const rank: Record<HealthState, number> = { manual: 0, ok: 1, off: 2, attention: 3, failed: 4 };

/** Bloc 3 : état le plus grave de chaque équipe et agents à regarder (en échec ou à vérifier). */
export function teamStatuses(teams: readonly TeamInput[]): TeamStatus[] {
  return teams.filter((team) => team.members.length).map((team) => {
    const state = team.members.reduce<HealthState>((worst, m) => (rank[m.state] > rank[worst] ? m.state : worst), "manual");
    const problems = team.members.filter((m) => m.state === "failed" || m.state === "attention").map((m) => m.name);
    return { id: team.id, name: team.name, state, problems };
  });
}

// Page « À faire » (2026-12-10) : l'accueil regroupe tout ce qui attend l'administrateur (décisions cruciales, points de
// l'audit du jour, alertes non lues). Les points de l'audit déjà présents dans les décisions ne sont pas répétés.
export type TodoAuditProblem = { id: string; severity: "blocked" | "watch" };
export type TodoClientAudit<P extends TodoAuditProblem = TodoAuditProblem> = { clientId: string; name: string; problems: P[] };

/** Points de l'audit couverts par le bloc « À décider » (propositions d'agents, images générées) : jamais en double. */
export const AUDIT_IDS_IN_DECISIONS = new Set(["decisions", "images"]);

/** Clients ayant au moins un point à régler, les blocages d'abord ; les points déjà dans les décisions sont retirés. */
export function todoAudits<P extends TodoAuditProblem, C extends TodoClientAudit<P>>(audits: readonly C[] | null): C[] | null {
  if (!audits) return null;
  const blocked = (a: C) => a.problems.some((p) => p.severity === "blocked");
  return audits
    .map((audit) => ({ ...audit, problems: audit.problems.filter((p) => !AUDIT_IDS_IN_DECISIONS.has(p.id)) }))
    .filter((audit) => audit.problems.length > 0)
    .sort((a, b) => Number(blocked(b)) - Number(blocked(a)) || a.name.localeCompare(b.name, "fr"));
}

/** Total affiché en tête : décisions + points à régler + alertes non lues ; null si une des trois sources est illisible. */
export function todoTotal(decisions: readonly { manual: number }[] | null, audits: readonly { problems: readonly unknown[] }[] | null, unreadAlerts: number | null): number | null {
  if (decisions === null || audits === null || unreadAlerts === null) return null;
  return decisions.reduce((n, d) => n + d.manual, 0) + audits.reduce((n, a) => n + a.problems.length, 0) + unreadAlerts;
}

// Page « À faire » en trois niveaux (2026-12-16) : ce qui coûte un client tout de suite (devis sans réponse, paiement
// en retard), les branchements à faire une seule fois (regroupés par type, tous clients confondus, au lieu d'être
// répétés carte par carte) et l'entretien courant (relevés à relancer), replié par défaut.
export const URGENT_AUDIT_IDS = new Set(["leads", "payment"]);

export type TodoFixProblem = TodoAuditProblem & { label: string; detail: string };
export type SetupGroup<P extends TodoFixProblem> = { id: string; label: string; clients: { clientId: string; name: string; problem: P }[] };
export type TodoSplit<P extends TodoFixProblem> = {
  urgent: { clientId: string; name: string; problems: P[] }[];
  setup: SetupGroup<P>[];
  upkeep: { clientId: string; name: string; problems: P[] }[];
  counts: { urgent: number; setup: number; upkeep: number };
};

/** Répartit les points de l'audit (déjà filtrés par todoAudits) entre urgent, à brancher et entretien. */
export function splitTodo<P extends TodoFixProblem>(audits: readonly TodoClientAudit<P>[]): TodoSplit<P> {
  const urgent: TodoSplit<P>["urgent"] = [];
  const upkeep: TodoSplit<P>["upkeep"] = [];
  const setup = new Map<string, SetupGroup<P>>();
  for (const audit of audits) {
    const now = audit.problems.filter((p) => URGENT_AUDIT_IDS.has(p.id));
    const later = audit.problems.filter((p) => !URGENT_AUDIT_IDS.has(p.id) && p.severity === "watch");
    if (now.length) urgent.push({ clientId: audit.clientId, name: audit.name, problems: now });
    if (later.length) upkeep.push({ clientId: audit.clientId, name: audit.name, problems: later });
    for (const problem of audit.problems.filter((p) => !URGENT_AUDIT_IDS.has(p.id) && p.severity === "blocked")) {
      const group = setup.get(problem.id) ?? { id: problem.id, label: problem.label, clients: [] };
      group.clients.push({ clientId: audit.clientId, name: audit.name, problem });
      setup.set(problem.id, group);
    }
  }
  const groups = [...setup.values()].sort((a, b) => b.clients.length - a.clients.length || a.label.localeCompare(b.label, "fr"));
  const sum = (list: { problems: unknown[] }[]) => list.reduce((n, c) => n + c.problems.length, 0);
  return { urgent, setup: groups, upkeep, counts: { urgent: sum(urgent), setup: groups.reduce((n, g) => n + g.clients.length, 0), upkeep: sum(upkeep) } };
}
