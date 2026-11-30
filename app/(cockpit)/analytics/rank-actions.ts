"use server";

import { adminMutation, type MutationState } from "@/lib/core/mutation";
import { saveRankTracking } from "@/lib/organic-rank/service";
import { parseKeywordLines } from "@/lib/organic-rank/model";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Positions Google : activer ou couper le suivi d'un client, et choisir ses recherches (vide = automatiques). */
export async function saveRankTrackingAction(_: MutationState, form: FormData): Promise<MutationState> {
  const clientId = String(form.get("client_id") ?? "");
  if (!UUID.test(clientId)) return { ok: false, message: "Client invalide." };
  const enabled = form.get("enabled") === "on";
  const raw = form.get("keywords");
  const parsed = raw === null ? null : parseKeywordLines(raw);
  if (parsed && !parsed.ok) return { ok: false, message: parsed.message };
  return adminMutation("rank-tracking", (actor) => saveRankTracking(actor.userId, clientId, { enabled, keywords: parsed ? parsed.keywords : null }), ["/analytics"]);
}
