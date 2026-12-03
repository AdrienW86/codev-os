// Demandes d'image à ChatGPT (demande de l'administrateur, 2026-12-03). Quand l'Agent Photo (Claude) ne trouve aucune
// photo utilisable dans le Drive du client, il rédige le brief de l'image et le dépose dans une file
// (publication_image_requests). Le passage horaire de ChatGPT (abonnement de l'administrateur, sans clé API) génère
// l'image, la range dans le sous-dossier « Images IA » du dossier Drive du client et marque la demande livrée.
// CODE-V OS importe ensuite l'image comme proposition EN ATTENTE : rien n'est attaché sans la validation de l'administrateur.
// Module pur : aucune lecture réseau ni base.

export const IMAGE_REQUEST_STATUSES = ["pending", "generating", "delivered", "failed", "imported", "cancelled"] as const;
export type ImageRequestStatus = typeof IMAGE_REQUEST_STATUSES[number];
export type ImageRequestPriority = "normal" | "urgent";
/** Sous-dossier du dossier Drive du client où ChatGPT dépose les images (jamais lu comme une vraie photo du client). */
export const IMAGE_REQUEST_SUBFOLDER = "Images IA CODE-V";
/** Format demandé : portrait, comme les images générées jusqu'ici (Instagram, Facebook, TikTok). */
export const IMAGE_REQUEST_FORMAT = "Portrait 2:3 (1024 x 1536 px), PNG ou JPEG, 8 Mo au plus";
/** Une demande « en cours » depuis plus longtemps (passage ChatGPT interrompu) redevient « à faire ». */
export const STALE_CLAIM_MS = 3 * 3600_000;
/** Créneau à moins de N jours : demande urgente (traitée en premier par ChatGPT). */
export const URGENT_WITHIN_DAYS = 3;
/** Au plus N images livrées importées par passage du planificateur (téléchargement + contrôle visuel). */
export const MAX_IMPORTS_PER_TICK = 3;
export const MAX_DRIVE_IMAGE_BYTES = 8 * 1024 * 1024;
export const DRIVE_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;
export const CHATGPT_IMAGE_MODEL = "chatgpt-images";

export const isDriveId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{10,200}$/.test(value);

/** Nom de fichier attendu dans le Drive : permet à ChatGPT et à l'administrateur de relier l'image à sa demande. */
export const requestFileName = (id: string) => `codev-image-${id.slice(0, 8)}`;

/** Urgente si l'une des publications part dans moins de URGENT_WITHIN_DAYS jours (dates au format AAAA-MM-JJ). */
export function requestPriority(targetDates: readonly (string | null)[], today: string): ImageRequestPriority {
  const limit = new Date(`${today}T12:00:00Z`);
  limit.setUTCDate(limit.getUTCDate() + URGENT_WITHIN_DAYS);
  const bound = limit.toISOString().slice(0, 10);
  return targetDates.some((date) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= bound) ? "urgent" : "normal";
}

/** Contraintes jointes au brief : celles de l'Agent Photo, identiques à celles du générateur d'avant. */
export const IMAGE_REQUEST_CONSTRAINTS = [
  "Photographie réaliste en lumière naturelle, comme une bonne photo prise par l'artisan lui-même (pas une image de banque d'images).",
  "Aucun texte, lettre, chiffre, logo, marque, enseigne, plaque d'immatriculation ni filigrane.",
  "Aucun visage reconnaissable ni personne identifiable ; une personne éventuelle est de dos ou hors champ, avec les équipements de sécurité du métier.",
  "Pas d'adresse, de monument ni de façade reconnaissable : l'image illustre le sujet, jamais un vrai chantier du client.",
].join("\n");

/**
 * Les demandes comptent comme des propositions de l'Agent Photo : une demande ouverte bloque une nouvelle demande pour la
 * même préparation, une demande échouée compte comme un refus (3 propositions au plus). Une demande importée a déjà sa
 * ligne d'image : elle n'est pas comptée deux fois.
 */
export function requestsAsProposals(rows: readonly { run_id: string | null; status: string }[]) {
  return rows.flatMap((row) => {
    if (!row.run_id) return [];
    if (row.status === "pending" || row.status === "generating" || row.status === "delivered") return [{ run_id: row.run_id, status: "pending_review" }];
    if (row.status === "failed") return [{ run_id: row.run_id, status: "rejected" }];
    return [];
  });
}

export const isStaleClaim = (claimedAt: string | null, now: Date) => !claimedAt || !Number.isFinite(Date.parse(claimedAt)) || now.getTime() - Date.parse(claimedAt) > STALE_CLAIM_MS;

export type DriveFileMeta = { mimeType?: string; size?: string | number; trashed?: boolean; parents?: string[] };
/**
 * Le fichier livré doit être une image (PNG, JPEG, WebP, 8 Mo au plus), hors corbeille, rangée dans le dossier Drive du
 * client ou dans un de ses sous-dossiers directs (parentParents : parents de chaque dossier parent).
 */
export function deliveredFileProblem(meta: DriveFileMeta | null, folderId: string, parentParents: ReadonlyMap<string, readonly string[]>): string | null {
  if (!meta) return "Fichier introuvable dans le Drive.";
  if (meta.trashed) return "Fichier mis à la corbeille.";
  if (!(DRIVE_IMAGE_MIMES as readonly string[]).includes(meta.mimeType ?? "")) return "Le fichier livré n'est pas une image PNG, JPEG ou WebP.";
  const size = Number(meta.size);
  if (!Number.isFinite(size) || size <= 0 || size > MAX_DRIVE_IMAGE_BYTES) return "Image vide ou de plus de 8 Mo.";
  const parents = Array.isArray(meta.parents) ? meta.parents : [];
  if (parents.includes(folderId)) return null;
  if (parents.some((parent) => (parentParents.get(parent) ?? []).includes(folderId))) return null;
  return "Le fichier n'est pas rangé dans le dossier Drive du client.";
}

/** Texte de la demande lu par ChatGPT : brief de Claude + style du client, borné. */
export function requestBrief(prompt: string, styleSuffix: string) {
  return `${prompt}${styleSuffix}`.replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 3800);
}
