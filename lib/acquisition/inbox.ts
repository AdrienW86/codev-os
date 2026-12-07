// Boîte d'envoi de prospection (façon messagerie) : dossiers et statuts lisibles (fonctions pures).
import type { AcquisitionMessage } from "./model";
import { silentApprovalBlock } from "./monthly-plan";

export type InboxFolder = "review" | "fix" | "scheduled" | "sent" | "replies" | "discarded";
export const INBOX_FOLDERS: readonly { id: InboxFolder; label: string; hint: string }[] = [
  { id: "review", label: "En attente", hint: "Prévus dans le plan : cochez pour valider tout de suite, ou ne faites rien (validation automatique à l'échéance)." },
  { id: "fix", label: "À corriger", hint: "Ne partiront pas seuls : texte générique, contrôle qualité en défaut ou rédaction en cours." },
  { id: "scheduled", label: "Planifiés", hint: "Validés : partent le jour prévu, dans les créneaux de bureau et sous le plafond du jour." },
  { id: "sent", label: "Envoyés", hint: "Partis, sans réponse pour l'instant." },
  { id: "replies", label: "Réponses", hint: "Réponses et demandes de désinscription reçues." },
  { id: "discarded", label: "Écartés", hint: "Exclus, annulés, adresses refusées ou échecs." },
];

export type InboxStatus = { label: string; tone: "muted" | "accent" | "success" | "warning" | "danger" };

/** Dossier d'un message. */
export function folderOf(m: AcquisitionMessage, company?: string | null): InboxFolder {
  if (m.replied_at) return "replies";
  switch (m.state) {
    case "draft": return silentApprovalBlock(m, company) ? "fix" : "review";
    case "approved": case "queued": case "sending": return "scheduled";
    case "sent": return "sent";
    default: return "discarded";
  }
}

const FIX_LABELS = { writing: "Rédaction en cours", generic: "Texte générique à corriger", quality: "Contrôle qualité à revoir" } as const;
const DISCARD_LABELS: Record<string, string> = {
  admin: "Annulé", excluded: "Exclu par vous", suppressed: "Adresse exclue", undeliverable: "Adresse non distribuable", prospect_stage: "Entreprise déjà en réponse",
  invalid_address: "Adresse invalide", replied: "Réponse reçue", stop: "Désinscription", parent_failed: "Premier message en échec",
};

/** Statut court affiché sur la ligne (envoyé, en attente, planifié…). */
export function statusOf(m: AcquisitionMessage, company?: string | null): InboxStatus {
  if (m.replied_at) return m.reply_kind === "stop" ? { label: "Désinscription", tone: "warning" } : { label: "Réponse reçue", tone: "success" };
  switch (m.state) {
    case "draft": {
      const block = silentApprovalBlock(m, company);
      return block ? { label: FIX_LABELS[block], tone: "warning" } : { label: "En attente", tone: "accent" };
    }
    case "approved": case "queued": return { label: m.step === 2 ? "Relance planifiée" : "Planifié", tone: "accent" };
    case "sending": return { label: "Envoi en cours", tone: "accent" };
    case "sent": return { label: m.step === 2 ? "Relance envoyée" : "Envoyé", tone: "success" };
    case "failed": return { label: "Échec", tone: "danger" };
    case "suppressed": return { label: "Adresse exclue", tone: "muted" };
    default: return { label: DISCARD_LABELS[m.cancelled_reason ?? ""] ?? "Annulé", tone: "muted" };
  }
}

/** Date affichée sur la ligne : envoi effectif, réponse, ou jour prévu. */
export function rowDate(m: AcquisitionMessage): string | null {
  return m.replied_at ?? m.sent_at ?? m.scheduled_for ?? m.created_at ?? null;
}
