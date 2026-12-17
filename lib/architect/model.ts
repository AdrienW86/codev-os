// Agent Architecte IA (méta-agent, équipe Pilotage) : règles pures. Une fois par semaine, pour chaque client dont l'IA
// est active, il lit ce que l'équipe a réellement fait (journal ai_usage, exécutions Publications, échecs journalisés,
// propositions en attente, état des agents) et en tire des constats chiffrés, chacun avec une modification proposée
// (consigne, réglage, planification, correctif de code ou nouvel agent). Il n'applique jamais rien : chaque proposition
// devient une recommandation à valider. Aucun chiffre n'est inventé : chaque mesure vient d'une ligne lue en base.
import type { HarnessAgentId } from "@/lib/harness/charter";
import type { BriefingSignals } from "@/lib/harness/briefing";
import { cleanAiText, ungroundedNumbers } from "@/lib/ai/grounded";

export const ARCHITECT_PROVIDER = "ai-architect";
export const ARCHITECT_METRIC = "weekly";
export const ARCHITECT_FAILURE_ACTION = "ai_architect.failed";
export const ARCHITECT_WINDOW_DAYS = 7;
/** Heure (Paris) à partir de laquelle le passage du lundi peut tourner. */
export const ARCHITECT_HOUR = 6;
const DAY = 86_400_000;
const MAX_FINDINGS = 8;

export type Severity = "high" | "medium" | "low";
export type ProposalKind = "prompt" | "setting" | "schedule" | "code" | "new-agent";
export const proposalKinds: readonly ProposalKind[] = ["prompt", "setting", "schedule", "code", "new-agent"];
export const proposalKindLabels: Record<ProposalKind, string> = {
  prompt: "consigne de l’agent", setting: "réglage", schedule: "cadence", code: "correctif de code", "new-agent": "nouvel agent",
};

export type UsageRow = { agent: string; input_tokens: number | string; output_tokens: number | string; estimated_cost_eur: number | string; model: string; created_at: string };
export type RunRow = { status: string; estimated_cost_eur: number | string | null; started_at: string };
export type FailureRow = { action: string; resource_id: string | null; metadata: unknown; created_at: string };
export type PendingRow = { title: string; created_at: string; payload: unknown };
export type AgentState = { agent: string; name: string; state: string; stale: boolean };

export type ArchitectInput = {
  clientId: string;
  now: Date;
  usage: readonly UsageRow[];
  runs: readonly RunRow[];
  failures: readonly FailureRow[];
  pending: readonly PendingRow[];
  /** Dépense IA du mois (toutes sources) et plafond du client ; null = budget non installé ou illisible. */
  budget: { spent: number; cap: number } | null;
  /** Point de situation des agents (null = illisible : aucun constat de santé). */
  agents: readonly AgentState[] | null;
  names: Readonly<Record<string, string>>;
};

export type AgentCost = { agent: string; name: string; calls: number; eur: number; inputTokens: number; outputTokens: number; models: string[] };
export type Finding = {
  /** Clé stable du constat (code + agent visé). */
  id: string;
  code: "budget-pace" | "cost-share" | "call-loop" | "truncated-output" | "repeated-failure" | "duplicate-proposals" | "ignored-proposals" | "idle-agent";
  agent: string | null;
  severity: Severity;
  title: string;
  detail: string;
  proposal: { kind: ProposalKind; change: string; effect: string; source: "rule" | "ai" };
};
export type ArchitectReport = {
  version: 1;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  totals: { eur: number; calls: number; agents: AgentCost[] };
  budget: { spent: number; cap: number; projected: number } | null;
  findings: Finding[];
  summary: string | null;
  summaryNote: string | null;
};

const num = (value: unknown) => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
/** Euros arrondis au centime, écrits à la française (« 1,25 »). */
export const eur = (value: number) => (Math.round(value * 100) / 100).toFixed(2).replace(".", ",");
const pct = (value: number) => `${Math.round(value * 100)} %`;
const valid = (at: string) => Number.isFinite(Date.parse(at));
const within = (at: string, now: Date, days: number) => valid(at) && now.getTime() - Date.parse(at) <= days * DAY && Date.parse(at) <= now.getTime() + DAY;

function parisParts(now: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", weekday: "short", hour: "2-digit", hourCycle: "h23", day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { weekday: get("weekday"), hour: Number(get("hour")), day: Number(get("day")), month: Number(get("month")), year: Number(get("year")) };
}

/**
 * Cadence hebdomadaire : le lundi à partir de 6 h (Paris), si le dernier rapport a plus de 6 jours ; un rapport manqué
 * (plus de 8 jours) est rattrapé dès le passage suivant. Après un échec, nouvel essai 6 heures plus tard.
 */
export function architectDue(input: { lastAt: string | null; lastFailureAt: string | null }, now: Date): boolean {
  if (input.lastFailureAt && valid(input.lastFailureAt) && now.getTime() - Date.parse(input.lastFailureAt) < 6 * 3_600_000) return false;
  const { weekday, hour } = parisParts(now);
  if (hour < ARCHITECT_HOUR) return false;
  const age = input.lastAt && valid(input.lastAt) ? (now.getTime() - Date.parse(input.lastAt)) / DAY : Infinity;
  return weekday === "Mon" ? age > 6 : age > 8 && Number.isFinite(age);
}

/** Coût et volume de la semaine par agent (journal mesuré + exécutions Publications). */
export function agentCosts(input: Pick<ArchitectInput, "usage" | "runs" | "now" | "names">): AgentCost[] {
  const byAgent = new Map<string, AgentCost>();
  const add = (agent: string, eurValue: number, inTok: number, outTok: number, model: string | null) => {
    const row = byAgent.get(agent) ?? { agent, name: input.names[agent] ?? agent, calls: 0, eur: 0, inputTokens: 0, outputTokens: 0, models: [] };
    row.calls++; row.eur += eurValue; row.inputTokens += inTok; row.outputTokens += outTok;
    if (model && !row.models.includes(model)) row.models.push(model);
    byAgent.set(agent, row);
  };
  for (const u of input.usage) if (within(u.created_at, input.now, ARCHITECT_WINDOW_DAYS)) add(u.agent, num(u.estimated_cost_eur), num(u.input_tokens), num(u.output_tokens), u.model || null);
  for (const r of input.runs) if (within(r.started_at, input.now, ARCHITECT_WINDOW_DAYS)) add("publications", num(r.estimated_cost_eur), 0, 0, null);
  return [...byAgent.values()].map((row) => ({ ...row, eur: Math.round(row.eur * 10_000) / 10_000 })).sort((a, b) => b.eur - a.eur || b.calls - a.calls);
}

/** Agent responsable d'un échec journalisé (préfixe de l'action) ; null = système (planificateur, jobs). */
const failureAgents: Readonly<Record<string, string>> = {
  publication_image: "publication-photo", competitor_watch: "competitor-watch", competitor_ranks: "competitor-watch", ads: "google-ads",
  blog_agent: "blog", visual_agent: "visual", video_agent: "video", leads: "leads", google_reviews: "reviews", social_comments: "social-comments", acquisition: "prospection",
  editorial_review: "editorial-review", publication: "publications", ai_architect: "architect",
};
export function failureAgent(action: string): string | null {
  const prefix = action.split(".")[0];
  return failureAgents[prefix] ?? null;
}
const belongsTo = (row: FailureRow, clientId: string) => row.resource_id === clientId
  || (typeof row.metadata === "object" && row.metadata !== null && (row.metadata as { client_id?: unknown }).client_id === clientId);

/** Titre normalisé pour repérer deux propositions qui disent la même chose (chiffres et ponctuation retirés). */
export const normalizeTitle = (title: string) => title.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[0-9]+([.,][0-9]+)?/g, "#").replace(/[^a-z#]+/g, " ").trim();

const severityRank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** Constats chiffrés de la semaine, chacun avec une modification proposée par défaut (règle). */
export function evaluateArchitect(input: ArchitectInput): { costs: AgentCost[]; budget: ArchitectReport["budget"]; findings: Finding[] } {
  const costs = agentCosts(input);
  const total = costs.reduce((sum, row) => sum + row.eur, 0);
  const findings: Finding[] = [];
  const name = (agent: string) => input.names[agent] ?? agent;
  const push = (f: Omit<Finding, "id" | "proposal"> & { proposal: Omit<Finding["proposal"], "source"> }) =>
    findings.push({ ...f, id: `${f.code}:${f.agent ?? "system"}`, proposal: { ...f.proposal, source: "rule" } });

  // 1. Rythme de dépense du mois au regard du plafond du client.
  let budget: ArchitectReport["budget"] = null;
  if (input.budget && input.budget.cap > 0) {
    const { day, month, year } = parisParts(input.now);
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const projected = Math.round((input.budget.spent / Math.max(1, day)) * days * 100) / 100;
    budget = { spent: input.budget.spent, cap: input.budget.cap, projected };
    if (projected > input.budget.cap && input.budget.spent > 0) {
      const top = costs[0];
      push({ code: "budget-pace", agent: top?.agent ?? null, severity: input.budget.spent >= input.budget.cap * 0.8 ? "high" : "medium",
        title: "Plafond IA du mois dépassé au rythme actuel",
        detail: `Dépense IA du mois : ${eur(input.budget.spent)} € au ${day} ; au même rythme, ${eur(projected)} € en fin de mois pour un plafond de ${eur(input.budget.cap)} €.`,
        proposal: { kind: "schedule", change: top ? `Espacer les passages de ${name(top.agent)} (premier poste de la semaine : ${eur(top.eur)} €) ou baisser son niveau de réflexion ; sinon relever le plafond du client.` : "Espacer les passages des agents IA du client ou relever son plafond.", effect: `Dépense du mois ramenée sous ${eur(input.budget.cap)} €.` } });
    }
  }

  for (const row of costs) {
    // 2. Un agent concentre la dépense.
    if (total >= 1 && row.eur >= 0.5 && row.eur / total >= 0.4) {
      const perCall = row.calls ? row.eur / row.calls : 0;
      push({ code: "cost-share", agent: row.agent, severity: "medium", title: `${row.name} : ${pct(row.eur / total)} de la dépense IA de la semaine`,
        detail: `${row.name} : ${eur(row.eur)} € sur ${eur(total)} € en 7 jours, ${row.calls} appels (${eur(perCall)} € par appel)${row.models.length ? `, modèle ${row.models.join(", ")}` : ""}.`,
        proposal: { kind: "setting", change: `Passer ${row.name} en réflexion « medium » (exception par agent) ou sur un modèle moins cher de sa famille, puis comparer la qualité sur une semaine.`, effect: `Coût par appel inférieur à ${eur(perCall)} € à qualité égale.` } });
    }
  }

  // 3. Boucle probable : beaucoup d'appels d'un même agent dans la même heure, plusieurs heures de suite.
  const perHour = new Map<string, Map<string, number>>();
  for (const u of input.usage) {
    if (!within(u.created_at, input.now, ARCHITECT_WINDOW_DAYS)) continue;
    const hours = perHour.get(u.agent) ?? new Map<string, number>();
    const hour = new Date(Date.parse(u.created_at)).toISOString().slice(0, 13);
    hours.set(hour, (hours.get(hour) ?? 0) + 1);
    perHour.set(u.agent, hours);
  }
  for (const [agent, hours] of perHour) {
    const busy = [...hours.values()].filter((n) => n >= 4).length;
    const calls = [...hours.values()].reduce((a, b) => a + b, 0);
    if (busy >= 3 || calls >= 24 * ARCHITECT_WINDOW_DAYS) {
      push({ code: "call-loop", agent, severity: "high", title: `${name(agent)} : appels IA répétés en boucle probable`,
        detail: `${name(agent)} : ${calls} appels IA en 7 jours, dont ${busy} heures à 4 appels ou plus.`,
        proposal: { kind: "code", change: `Journaliser l’échec de ${name(agent)} et espacer ses reprises (pause après échec, comme pour l’Agent Photo), pour qu’un même travail ne soit pas relancé à chaque passage.`, effect: "Un seul essai par travail et par période, au lieu d’un appel à chaque passage." } });
    }
  }

  // 4. Réponses tronquées probables : plusieurs réponses du même agent arrêtées au même nombre de jetons.
  const outputs = new Map<string, Map<number, number>>();
  for (const u of input.usage) {
    const out = num(u.output_tokens);
    if (out < 1000 || !within(u.created_at, input.now, ARCHITECT_WINDOW_DAYS)) continue;
    const counts = outputs.get(u.agent) ?? new Map<number, number>();
    counts.set(out, (counts.get(out) ?? 0) + 1);
    outputs.set(u.agent, counts);
  }
  for (const [agent, counts] of outputs) {
    const [tokens, times] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (times >= 3) {
      push({ code: "truncated-output", agent, severity: "medium", title: `${name(agent)} : réponses probablement tronquées`,
        detail: `${name(agent)} : ${times} réponses arrêtées à exactement ${tokens} jetons en 7 jours, signe probable d’un plafond de sortie atteint (réponse coupée puis refaite).`,
        proposal: { kind: "setting", change: `Baisser la réflexion de ${name(agent)} ou relever son plafond de sortie au-dessus de ${tokens} jetons.`, effect: "Moins de réponses coupées, donc moins d’appels refaits." } });
    }
  }

  // 5. Échecs répétés (journal d'audit) et exécutions Publications en échec.
  const failures = new Map<string, number>();
  for (const row of input.failures) if (within(row.created_at, input.now, ARCHITECT_WINDOW_DAYS) && belongsTo(row, input.clientId)) failures.set(row.action, (failures.get(row.action) ?? 0) + 1);
  const failedRuns = input.runs.filter((r) => r.status === "failed" && within(r.started_at, input.now, ARCHITECT_WINDOW_DAYS)).length;
  if (failedRuns >= 2) failures.set("publication.run_failed", failedRuns);
  for (const [action, count] of [...failures.entries()].sort((a, b) => b[1] - a[1])) {
    if (count < 3 && action !== "publication.run_failed") continue;
    const agent = failureAgent(action);
    push({ code: "repeated-failure", agent, severity: count >= 10 ? "high" : "medium", title: `${agent ? name(agent) : "Système"} : ${count} échecs « ${action} » en 7 jours`,
      detail: `Action journalisée « ${action} » en échec ${count} fois en 7 jours pour ce client.`,
      proposal: { kind: "code", change: `Examiner la cause des échecs « ${action} » et préparer un correctif ; d’ici là, espacer les reprises.`, effect: "Travail de l’agent rétabli sans appels perdus." } });
  }

  // 6. Tâches en double : propositions en attente qui disent la même chose.
  const groups = new Map<string, PendingRow[]>();
  for (const row of input.pending) {
    const key = normalizeTitle(row.title.replace(/^[^:]{1,40}:\s*/, ""));
    if (key) groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const duplicates = [...groups.values()].filter((rows) => rows.length >= 2).sort((a, b) => b.length - a.length);
  if (duplicates.length) {
    const [rows] = duplicates;
    const agents = [...new Set(rows.map((r) => pendingAgent(r)).filter((a): a is string => Boolean(a)))];
    push({ code: "duplicate-proposals", agent: agents[0] ?? null, severity: "low", title: "Propositions en double en attente",
      detail: `${duplicates.length} groupe${duplicates.length > 1 ? "s" : ""} de propositions en attente qui disent la même chose ; le plus grand compte ${rows.length} propositions (« ${rows[0].title.slice(0, 90)} »)${agents.length > 1 ? `, venues de ${agents.map(name).join(" et ")}` : ""}.`,
      proposal: { kind: agents.length > 1 ? "prompt" : "code", change: agents.length > 1 ? `Donner ce sujet à un seul agent (${agents.map(name).join(" ou ")}) et retirer l’autre de sa consigne.` : "Ne créer qu’une proposition par sujet tant que la précédente attend (rapprochement sur le titre normalisé).", effect: "Une seule proposition par sujet dans « À valider »." } });
  }

  // 7. Propositions jamais traitées : l'agent produit peut-être des propositions inutiles.
  const old = input.pending.filter((row) => valid(row.created_at) && input.now.getTime() - Date.parse(row.created_at) > 30 * DAY);
  if (old.length >= 5) {
    const counts = new Map<string, number>();
    for (const row of old) { const agent = pendingAgent(row) ?? "?"; counts.set(agent, (counts.get(agent) ?? 0) + 1); }
    const [agent, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    push({ code: "ignored-proposals", agent: agent === "?" ? null : agent, severity: "low", title: `${old.length} propositions en attente depuis plus de 30 jours`,
      detail: `${old.length} propositions attendent depuis plus de 30 jours${agent !== "?" ? `, dont ${count} de ${name(agent)}` : ""}.`,
      proposal: { kind: "prompt", change: `Resserrer la consigne de ${agent !== "?" ? name(agent) : "l’agent concerné"} : ne proposer que des actions chiffrées et applicables ; archiver les anciennes propositions.`, effect: "Moins de propositions, mieux suivies." } });
  }

  // 8. Agents planifiés sans activité ou en échec (point de situation).
  for (const a of input.agents ?? []) {
    if (a.agent === "architect" || a.state === "off" || a.state === "manual") continue;
    if (a.state === "failed" || a.stale) {
      push({ code: "idle-agent", agent: a.agent, severity: a.state === "failed" ? "medium" : "low", title: `${a.name} : ${a.state === "failed" ? "dernier passage en échec" : "aucune activité depuis plus de 14 jours"}`,
        detail: `${a.name} est planifié mais ${a.state === "failed" ? "son dernier passage a échoué" : "n’a produit aucun constat depuis plus de 14 jours"}.`,
        proposal: { kind: a.state === "failed" ? "code" : "schedule", change: a.state === "failed" ? `Lire l’erreur du dernier passage de ${a.name} et préparer un correctif.` : `Vérifier les réglages de ${a.name} pour ce client (connexion, service, planification) ou le mettre en pause s’il n’a rien à faire.`, effect: "Chaque agent actif produit un résultat ou est mis en pause." } });
    }
  }

  const unique = [...new Map(findings.map((f) => [f.id, f])).values()];
  return { costs, budget, findings: unique.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]).slice(0, MAX_FINDINGS) };
}

function pendingAgent(row: PendingRow): string | null {
  const agent = (row.payload as { agent?: unknown } | null)?.agent;
  return typeof agent === "string" && /^[a-z][a-z-]{1,30}$/.test(agent) ? agent : null;
}

export function buildArchitectReport(input: ArchitectInput): ArchitectReport {
  const { costs, budget, findings } = evaluateArchitect(input);
  const end = input.now.toISOString().slice(0, 10);
  const start = new Date(input.now.getTime() - ARCHITECT_WINDOW_DAYS * DAY).toISOString().slice(0, 10);
  return {
    version: 1, periodStart: start, periodEnd: end, generatedAt: input.now.toISOString(),
    totals: { eur: Math.round(costs.reduce((s, r) => s + r.eur, 0) * 10_000) / 10_000, calls: costs.reduce((s, r) => s + r.calls, 0), agents: costs.slice(0, 12) },
    budget, findings, summary: null, summaryNote: null,
  };
}

// ── Rédaction des propositions par l'IA (un seul appel par semaine et par client, réflexion basse) ──

export const ARCHITECT_INSTRUCTIONS = [
  "Tu reçois les constats chiffrés de la semaine sur l’équipe d’agents IA d’un client, et la charte des agents concernés.",
  "Pour chaque constat utile, propose UNE modification concrète et applicable : consigne de l’agent (prompt), réglage (modèle, niveau de réflexion, plafond de sortie), cadence, correctif de code, ou nouvel agent spécialisé si aucun agent ne couvre le besoin.",
  "Vise d’abord la baisse du coût et des échecs sans perte de qualité. Une proposition de consigne donne le texte exact à ajouter ou remplacer.",
  "Seule une nouvelle valeur de réglage (délai, plafond de jetons, cadence) peut être un chiffre nouveau. Tout montant, pourcentage, effet attendu et résumé reprend tel quel les chiffres des données. N’invente aucune mesure, aucun gain chiffré, aucun agent hors données.",
  "Ne propose rien qui sorte des constats fournis. Rien n’est appliqué : l’administrateur valide.",
  "summary : 2 phrases au plus sur l’état de l’équipe cette semaine.",
].join("\n");

export const architectSchema = {
  type: "object", additionalProperties: false, required: ["summary", "proposals"],
  properties: {
    summary: { type: "string" },
    proposals: {
      type: "array", maxItems: MAX_FINDINGS,
      items: {
        type: "object", additionalProperties: false, required: ["finding_id", "kind", "change", "effect"],
        properties: { finding_id: { type: "string" }, kind: { type: "string", enum: [...proposalKinds] }, change: { type: "string" }, effect: { type: "string" } },
      },
    },
  },
} as const;

type CharterLite = { id: HarnessAgentId | string; name: string; mission: string; never: readonly string[] };
export function architectPayload(report: ArchitectReport, charters: readonly CharterLite[]) {
  const involved = new Set(report.findings.map((f) => f.agent).filter(Boolean));
  return {
    window_days: ARCHITECT_WINDOW_DAYS,
    totals: { eur: eur(report.totals.eur), calls: report.totals.calls },
    budget: report.budget ? { spent_eur: eur(report.budget.spent), projected_eur: eur(report.budget.projected), cap_eur: eur(report.budget.cap) } : null,
    agents: report.totals.agents.map((a) => ({ agent: a.agent, name: a.name, calls: a.calls, eur: eur(a.eur), input_tokens: a.inputTokens, output_tokens: a.outputTokens, models: a.models })),
    findings: report.findings.map((f) => ({ finding_id: f.id, agent: f.agent, title: f.title, detail: f.detail, default_proposal: f.proposal.change })),
    charters: charters.filter((c) => involved.has(c.id)).map((c) => ({ agent: c.id, name: c.name, mission: c.mission, never: c.never })),
  };
}

/** Propositions de l'IA retenues : constat connu, type permis, texte propre, montants et effet repris des données. */
export function applyArchitectProposals(report: ArchitectReport, value: unknown, source: string): { report: ArchitectReport; accepted: number; rejected: number } {
  const out = value as { summary?: unknown; proposals?: unknown } | null;
  const byId = new Map(report.findings.map((f) => [f.id, f]));
  let accepted = 0, rejected = 0;
  const findings = report.findings.map((f) => ({ ...f, proposal: { ...f.proposal } }));
  const index = new Map(findings.map((f) => [f.id, f]));
  for (const raw of Array.isArray(out?.proposals) ? out.proposals : []) {
    const p = raw as { finding_id?: unknown; kind?: unknown; change?: unknown; effect?: unknown };
    const target = typeof p.finding_id === "string" && byId.has(p.finding_id) ? index.get(p.finding_id)! : null;
    const kind = proposalKinds.includes(p.kind as ProposalKind) ? (p.kind as ProposalKind) : null;
    const change = cleanAiText(p.change, 700), effect = cleanAiText(p.effect, 300);
    // Une proposition peut fixer une nouvelle valeur (délai, plafond de jetons) ; un montant, un pourcentage et l'effet
    // attendu doivent en revanche être repris des mesures (aucun gain inventé).
    const amounts = (change ?? "").match(/\d+(?:[.,]\d+)?\s*(?:%|€|\$)/g)?.join(" ") ?? "";
    if (!target || !kind || !change || !effect || target.proposal.source === "ai" || ungroundedNumbers(`${amounts} ${effect}`, source).length) { rejected++; continue; }
    target.proposal = { kind, change, effect, source: "ai" };
    accepted++;
  }
  const summary = cleanAiText(out?.summary, 600);
  return { report: { ...report, findings, summary: summary && !ungroundedNumbers(summary, source).length ? summary : null }, accepted, rejected };
}

/** Texte de la recommandation à valider pour un constat. */
export function recommendationOf(f: Finding, periodEnd: string) {
  return {
    title: `Architecte IA : ${f.title}`.slice(0, 200),
    severity: f.severity,
    reason: `${f.detail} Proposition (${proposalKindLabels[f.proposal.kind]}) : ${f.proposal.change} Effet attendu : ${f.proposal.effect} Rien n’est appliqué sans votre validation.`,
    payload: { agent: "architect", code: f.code, target_agent: f.agent, kind: f.proposal.kind, source: f.proposal.source, period_end: periodEnd },
  };
}

export function readArchitectReport(value: unknown): ArchitectReport | null {
  const r = value as ArchitectReport | null;
  return r && r.version === 1 && Array.isArray(r.findings) && typeof r.periodEnd === "string" && r.totals && typeof r.totals.eur === "number" ? r : null;
}

/** Point de situation de l'Architecte pour le Directeur (rapports des 30 derniers jours). */
export function architectSignals(rows: readonly { fetched_at: string; data: unknown }[]): BriefingSignals {
  const facts: BriefingSignals["facts"] = [];
  for (const row of rows.slice(0, 2)) {
    const report = readArchitectReport(row.data);
    if (!report) continue;
    facts.push({ statement: `Revue de la semaine close le ${report.periodEnd} : ${eur(report.totals.eur)} € d’IA, ${report.totals.calls} appels, ${report.findings.length} proposition${report.findings.length > 1 ? "s" : ""}.`, at: row.fetched_at, href: "/validation" });
  }
  return { facts, gaps: facts.length ? [] : ["Aucune revue hebdomadaire enregistrée."] };
}
