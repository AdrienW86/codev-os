// Agent Messages et commentaires : repère les commentaires laissés sous les posts Facebook et Instagram du client auxquels
// la Page n'a pas répondu, et parmi eux les demandes commerciales (devis, prix, disponibilité, rappel). Règles PURES,
// sans import ni IA. Aucun texte ni nom d'internaute n'est conservé : seulement des compteurs et des liens.

export type RawComment = { id: string; fromId: string | null; createdAt: string | null; text: string; replyFromIds: string[] };
export type CommentSummary = { unanswered: number; requests: number; oldestUnansweredAt: string | null; links: string[] };

/** Délai laissé au client pour répondre lui-même avant de signaler un commentaire. */
export const GRACE_HOURS = 4;
export const WINDOW_DAYS = 30;
export const COMMENTS_INTERVAL_HOURS = 6;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const id = (v: unknown) => (typeof v === "string" && /^[0-9_]{1,80}$/.test(v) ? v : null);

/** Réponse Graph /{post}/comments (Facebook : created_time, message, comments ; Instagram : timestamp, text, replies). */
export function readComments(body: unknown): RawComment[] | null {
  const data = obj(body).data;
  if (!Array.isArray(data)) return null;
  return data.flatMap((item) => {
    const c = obj(item);
    const commentId = id(c.id);
    if (!commentId) return [];
    const replies = obj(c.comments ?? c.replies).data;
    return [{
      id: commentId, fromId: id(obj(c.from).id),
      createdAt: typeof c.created_time === "string" ? c.created_time : typeof c.timestamp === "string" ? c.timestamp : null,
      text: typeof c.message === "string" ? c.message : typeof c.text === "string" ? c.text : "",
      replyFromIds: Array.isArray(replies) ? replies.map((r) => id(obj(obj(r).from).id)).filter((v): v is string => Boolean(v)) : [],
    }];
  });
}

/** Demande commerciale probable : devis, prix, tarif, disponibilité, rappel, coordonnées. */
export function isRequest(text: string) {
  return /\b(devis|tarifs?|prix|combien|co[uû]te?|disponibl|dispo\b|rappel(er|ez)?|contact(er|ez)?|num[ée]ro|t[ée]l[ée]phone|interven|rdv|rendez-vous|mp\b|message priv)/i.test(text);
}

/** Commentaires d'autres personnes, sans réponse de la Page, publiés il y a plus de GRACE_HOURS et moins de WINDOW_DAYS. */
export function summarizeComments(comments: readonly RawComment[], ownerIds: readonly string[], now: Date, link: (commentId: string) => string): CommentSummary {
  const owners = new Set(ownerIds);
  const open = comments.filter((c) => {
    if (c.fromId && owners.has(c.fromId)) return false;
    if (c.replyFromIds.some((r) => owners.has(r))) return false;
    const at = c.createdAt ? Date.parse(c.createdAt) : NaN;
    if (!Number.isFinite(at)) return false;
    const age = now.getTime() - at;
    return age >= GRACE_HOURS * 3_600_000 && age <= WINDOW_DAYS * 86_400_000;
  });
  return {
    unanswered: open.length, requests: open.filter((c) => isRequest(c.text)).length,
    oldestUnansweredAt: open.map((c) => c.createdAt!).sort()[0] ?? null,
    links: open.slice(0, 10).map((c) => link(c.id)),
  };
}

export function mergeSummaries(list: readonly CommentSummary[]): CommentSummary {
  return {
    unanswered: list.reduce((s, x) => s + x.unanswered, 0), requests: list.reduce((s, x) => s + x.requests, 0),
    oldestUnansweredAt: list.map((x) => x.oldestUnansweredAt).filter((v): v is string => Boolean(v)).sort()[0] ?? null,
    links: list.flatMap((x) => x.links).slice(0, 10),
  };
}

export type CommentsFinding = { code: "requests_unanswered" | "comments_unanswered"; severity: "high" | "medium"; title: string; detail: string; fix: string };

export function evaluateComments(s: CommentSummary): CommentsFinding[] {
  if (s.requests > 0) return [{ code: "requests_unanswered", severity: "high", title: `${s.requests} demande${s.requests > 1 ? "s" : ""} de client sans réponse sous les posts`,
    detail: `${s.unanswered} commentaire(s) sans réponse de la Page, dont ${s.requests} qui ressemble(nt) à une demande de devis, de prix ou de rappel.`, fix: "Répondre depuis Facebook ou Instagram (liens dans le détail) et orienter vers le formulaire de devis." }];
  if (s.unanswered > 0) return [{ code: "comments_unanswered", severity: "medium", title: `${s.unanswered} commentaire${s.unanswered > 1 ? "s" : ""} sans réponse sous les posts`,
    detail: `${s.unanswered} commentaire(s) des 30 derniers jours sans réponse de la Page. Une réponse rapide montre aux autres visiteurs que l'entreprise est réactive.`, fix: "Répondre ou réagir à chaque commentaire depuis Facebook ou Instagram." }];
  return [];
}

export const COMMENT_CODES = ["requests_unanswered", "comments_unanswered"] as const;
export const commentsFingerprint = (clientId: string, code: CommentsFinding["code"]) => `social-comments:${clientId}:${code}`;

export function commentsDue(lastAt: string | null, now: Date) {
  const at = lastAt ? Date.parse(lastAt) : NaN;
  return !Number.isFinite(at) || now.getTime() - at >= COMMENTS_INTERVAL_HOURS * 3_600_000;
}
