"use server";

import { adminMutation, type MutationState } from "@/lib/core/mutation";
import { saveAiModeTracking } from "@/lib/ai-mode/service";
import { parseKeywordLines } from "@/lib/ai-mode/model";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Visibilité IA : activer ou couper le suivi AI Mode d'un client, et choisir ses recherches (vide = automatiques). */
export async function saveAiModeTrackingAction(_: MutationState, form: FormData): Promise<MutationState> {
  const clientId = String(form.get("client_id") ?? "");
  if (!UUID.test(clientId)) return { ok: false, message: "Client invalide." };
  const enabled = form.get("enabled") === "on";
  const raw = form.get("keywords");
  const parsed = raw === null ? null : parseKeywordLines(raw);
  if (parsed && !parsed.ok) return { ok: false, message: parsed.message };
  return adminMutation("ai-mode-tracking", (actor) => saveAiModeTracking(actor.userId, clientId, { enabled, keywords: parsed ? parsed.keywords : null }), ["/analytics"]);
}
