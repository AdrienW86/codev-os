import "server-only";
// Outils « À faire » de l'assistant : relit les mêmes sources que la page d'accueil (jamais de cache côté
// navigateur), puis lit, ouvre ou relance l'élément demandé. Les décisions cruciales restent à prendre à l'écran.
import { loadInbox } from "@/lib/review/inbox-service";
import { loadDailyAudit } from "@/lib/agency/daily-audit-service";
import { listNotifications, markNotificationRead } from "@/lib/notifications/service";
import { notificationLabels, safeNotificationHref } from "@/lib/notifications/schema";
import { decisionCards, splitTodo, todoAudits } from "@/lib/dashboard/overview";
import { todoEntries, todoSpeech, type TodoEntry, type TodoVoiceInput } from "@/lib/assistant/todo-voice";
import { isSafeHref, type AssistantContext } from "@/lib/assistant/views";
import type { PrepareResult, ToolOutcome } from "@/lib/assistant/orchestrator";

type UnreadAlert = { id: string; category: string; href: string };

async function loadTodo(): Promise<{ input: TodoVoiceInput; entries: TodoEntry[]; unread: UnreadAlert[] | null }> {
  const [inbox, audits, notifications] = await Promise.all([loadInbox().catch(() => null), loadDailyAudit().catch(() => null), listNotifications().catch(() => null)]);
  const decisions = decisionCards(inbox);
  const toFix = todoAudits(audits);
  const split = toFix ? splitTodo(toFix) : null;
  const unread = notifications ? notifications.filter((n) => !n.read && n.category !== "daily_audit") : null;
  const input: TodoVoiceInput = {
    decisions: decisions && decisions.map((d) => ({ label: d.label, href: d.href, manual: d.manual, status: d.status })),
    urgent: split && split.urgent.map((c) => ({ name: c.name, problems: c.problems })),
    alerts: unread && unread.map((n) => ({ id: n.id, label: notificationLabels[n.category as keyof typeof notificationLabels] ?? "Alerte", href: safeNotificationHref(n.href ?? "") })),
    setupCount: split ? split.counts.setup : null,
    upkeepCount: split ? split.counts.upkeep : null,
  };
  return { input, entries: todoEntries(input), unread };
}

export async function todoOverviewTool(context: AssistantContext): Promise<ToolOutcome> {
  const { input, entries } = await loadTodo();
  return {
    ok: true, text: todoSpeech(input, entries),
    links: entries.slice(0, 4).map((entry) => ({ label: `${entry.number}. ${entry.title}`.slice(0, 120), href: entry.href })),
    navigation: { destination: "todo", href: "/dashboard" }, context: { ...context, view: "todo" },
  };
}

export async function todoOpenTool(number: number): Promise<ToolOutcome> {
  const { entries } = await loadTodo();
  const entry = entries.find((item) => item.number === number);
  if (!entry) return { ok: false, text: entries.length ? `La liste « À faire » compte ${entries.length} élément${entries.length > 1 ? "s" : ""}. Lequel ouvrir ?` : "Rien à ouvrir : la liste « À faire » est vide." };
  const href = isSafeHref(entry.href) && entry.href.startsWith("/") ? entry.href : "/dashboard";
  return { ok: true, text: `J’ouvre : ${entry.title}.${entry.kind === "decision" ? " Ces décisions sont cruciales : elles se valident à l’écran." : ""}`, links: [{ label: entry.title.slice(0, 120), href }], navigation: { destination: "todo_item", href } };
}

export async function prepareTodoWrite(name: "todo_fix" | "alerts_mark_read", input: Record<string, unknown>): Promise<PrepareResult> {
  const { entries, unread } = await loadTodo();
  if (name === "alerts_mark_read") {
    if (unread === null) return { ok: false, question: "Les alertes sont illisibles pour le moment. Réessayez dans un instant." };
    if (!unread.length) return { ok: false, question: "Aucune alerte non lue : rien à marquer." };
    return { ok: true, input: { count: unread.length } };
  }
  const entry = entries.find((item) => item.number === input.number);
  if (!entry) return { ok: false, question: "Je ne trouve pas cet élément dans la liste « À faire ». Dites « qu’est-ce que j’ai à faire » pour la relire." };
  if (!entry.launch) return { ok: false, question: `L’élément ${entry.number} ne se relance pas automatiquement. Dites « ouvre le ${entry.number} » pour l’afficher.` };
  return { ok: true, input: { number: entry.number, task: entry.launch.task, task_label: entry.launch.label, client: entry.launch.client } };
}

/** Exécution confirmée : la liste est relue et doit toujours désigner la même relance (sinon rien n'est lancé). */
export async function runTodoFix(input: Record<string, unknown>): Promise<{ task: string; client: string } | { error: string }> {
  const { entries } = await loadTodo();
  const entry = entries.find((item) => item.number === input.number);
  if (!entry?.launch || entry.launch.task !== input.task || entry.launch.client !== input.client) return { error: "La liste « À faire » a changé depuis la proposition : rien n’a été lancé. Relisez-la avant de relancer." };
  return { task: entry.launch.task, client: entry.launch.client };
}

export async function markAlertsRead(): Promise<ToolOutcome> {
  const { unread } = await loadTodo();
  if (unread === null) return { ok: false, text: "Alertes illisibles : rien n’a été marqué." };
  let marked = 0;
  for (const alert of unread) { try { await markNotificationRead(alert.id); marked++; } catch { /* compté comme non marqué */ } }
  const missed = unread.length - marked;
  return { ok: missed === 0, text: `${marked} alerte${marked > 1 ? "s" : ""} marquée${marked > 1 ? "s" : ""} comme lue${marked > 1 ? "s" : ""}.${missed ? ` ${missed} n’a pas pu l’être.` : ""}`, links: [{ label: "Notifications", href: "/notifications" }] };
}
