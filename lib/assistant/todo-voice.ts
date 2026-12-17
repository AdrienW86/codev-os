// « À faire » lu à voix haute (pur, testable) : la même liste que la page d'accueil, numérotée pour être
// pilotée à la voix (« ouvre le 2 », « relance le 3 », « marque les alertes comme lues »).
// Jamais un chiffre inventé : une source illisible est dite illisible.

export type TodoDecision = { label: string; href: string; manual: number; status?: string };
export type TodoProblem = { id: string; label: string; detail: string; fix: { kind: "launch"; task: string; label: string } | { kind: "link"; href: string; label: string } | null };
export type TodoUrgentClient = { name: string; problems: TodoProblem[] };
export type TodoAlert = { id: string; label: string; href: string };
export type TodoVoiceInput = {
  decisions: TodoDecision[] | null;
  urgent: TodoUrgentClient[] | null;
  alerts: TodoAlert[] | null;
  setupCount: number | null;
  upkeepCount: number | null;
};
export type TodoEntry = {
  number: number;
  kind: "decision" | "client" | "alert";
  title: string;
  href: string;
  /** Relance d'agent en un clic (même tâche que le bouton de la page « À faire »). */
  launch?: { task: string; label: string; client: string };
};

export const MAX_TODO_ENTRIES = 9;
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** Liste numérotée, dans l'ordre de la page : décisions, clients qui attendent, alertes non lues. */
export function todoEntries(input: TodoVoiceInput): TodoEntry[] {
  const entries: Omit<TodoEntry, "number">[] = [];
  for (const decision of input.decisions ?? []) {
    if (decision.manual > 0) entries.push({ kind: "decision", title: `${decision.label} : ${plural(decision.manual, "décision", "décisions")} à prendre`, href: decision.href });
  }
  for (const client of input.urgent ?? []) {
    for (const problem of client.problems) {
      const href = problem.fix?.kind === "link" ? problem.fix.href : "/dashboard";
      entries.push({
        kind: "client", title: `${client.name} : ${problem.detail || problem.label}`, href,
        ...(problem.fix?.kind === "launch" ? { launch: { task: problem.fix.task, label: problem.fix.label, client: client.name } } : {}),
      });
    }
  }
  for (const alert of input.alerts ?? []) entries.push({ kind: "alert", title: `Alerte : ${alert.label}`, href: alert.href });
  return entries.slice(0, MAX_TODO_ENTRIES).map((entry, index) => ({ ...entry, number: index + 1 }));
}

/** Texte parlé : court, numéroté, avec les commandes vocales utiles à la fin. */
export function todoSpeech(input: TodoVoiceInput, entries = todoEntries(input)): string {
  const unreadable = [input.decisions === null ? "les décisions" : null, input.urgent === null ? "l’audit du jour" : null, input.alerts === null ? "les alertes" : null].filter(Boolean);
  const total = (input.decisions ?? []).filter((d) => d.manual > 0).length + (input.urgent ?? []).reduce((n, c) => n + c.problems.length, 0) + (input.alerts?.length ?? 0);
  const parts: string[] = [];
  if (!entries.length) parts.push(unreadable.length ? "Je ne vois rien d’urgent dans ce que j’ai pu lire." : "Rien d’urgent : l’agence tourne seule.");
  else {
    parts.push(`${plural(total, "point urgent", "points urgents")}.`);
    parts.push(entries.map((entry) => `${entry.number}. ${entry.title}.`).join(" "));
    if (total > entries.length) parts.push(`Et ${total - entries.length} autre${total - entries.length > 1 ? "s" : ""} à l’écran.`);
  }
  const later = [input.setupCount ? plural(input.setupCount, "branchement à faire une fois", "branchements à faire une fois") : null, input.upkeepCount ? plural(input.upkeepCount, "relevé à relancer", "relevés à relancer") : null].filter(Boolean);
  if (later.length) parts.push(`Moins pressé : ${later.join(" et ")}.`);
  if (unreadable.length) parts.push(`Illisible pour le moment : ${unreadable.join(", ")}.`);
  const commands = [entries.length ? "« ouvre le 1 »" : null, entries.some((e) => e.launch) ? `« relance le ${entries.find((e) => e.launch)!.number} »` : null, entries.some((e) => e.kind === "alert") ? "« marque les alertes comme lues »" : null].filter(Boolean);
  if (commands.length) parts.push(`Vous pouvez dire ${commands.join(", ")}.`);
  return parts.join(" ");
}

/** Numéro dicté : « le 2 », « le deuxième », « numéro trois », « la première »… null si absent. */
export function spokenNumber(text: string): number | null {
  const value = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const digit = value.match(/\b([1-9])\b/);
  if (digit) return Number(digit[1]);
  const words: [RegExp, number][] = [[/\b(un|une|premier|premiere)\b/, 1], [/\b(deux|deuxieme|second|seconde)\b/, 2], [/\b(trois|troisieme)\b/, 3], [/\b(quatre|quatrieme)\b/, 4], [/\b(cinq|cinquieme)\b/, 5], [/\b(six|sixieme)\b/, 6], [/\b(sept|septieme)\b/, 7], [/\b(huit|huitieme)\b/, 8], [/\b(neuf|neuvieme)\b/, 9]];
  for (const [pattern, number] of words) if (pattern.test(value)) return number;
  return null;
}
