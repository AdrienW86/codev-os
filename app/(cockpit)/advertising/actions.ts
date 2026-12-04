"use server";
import { requireAdmin } from "@/lib/require-admin";
import { getGoogleAdsConnection } from "@/lib/integrations/google-ads/service";
import { saveCampaignTracking } from "@/lib/integrations/google-ads/tracking";
import { revalidatePath } from "next/cache";
import { saveAdsBusinessContext } from "@/lib/integrations/google-ads/context-service";
import { requireAdminWriter } from "@/lib/core/guards";

export async function saveTrackedCampaignsAction(clientId: unknown, ids: unknown, revision: unknown) {
  await requireAdmin();
  if (typeof clientId !== "string") return { ok: false, message: "Client invalide." };
  try {
    await requireAdminWriter();
    const connection = await getGoogleAdsConnection(clientId);
    if (!connection) return { ok: false, message: "Compte non associé." };
    const result = await saveCampaignTracking(connection, ids, revision);
    if (result.ok) { revalidatePath("/advertising"); revalidatePath(`/clients/${clientId}`); }
    return result;
  } catch { return { ok: false, message: "Sélection non enregistrée. Rechargez la page et vérifiez la connexion." }; }
}

export async function saveAdsContextAction(clientId: unknown, context: unknown, revision: unknown) {
  await requireAdmin();
  try {
    await requireAdminWriter();
    const result = await saveAdsBusinessContext(clientId, context, revision);
    if (result.ok) revalidatePath("/advertising");
    return result;
  } catch { return { ok: false, message: "Contexte non enregistré. Rechargez la page." }; }
}

/** Crée (ou retrouve) les actions de conversion « site » du compte Google Ads client et lit leurs étiquettes. */
export async function setupSiteConversionsAction(clientId: unknown) {
  await requireAdmin();
  if (typeof clientId !== "string") return { ok: false as const, message: "Client invalide." };
  try {
    const actor = await requireAdminWriter();
    const { setupSiteConversionActions } = await import("@/lib/ads/conversion-setup");
    const tags = await setupSiteConversionActions(actor, clientId);
    revalidatePath("/advertising");
    return { ok: true as const, tags };
  } catch (error) {
    const message = error instanceof Error && /^[A-ZÉ]/.test(error.message) && error.message.length < 200
      ? error.message : "Création impossible pour le moment. Aucune modification supposée : rechargez la page pour vérifier.";
    return { ok: false as const, message };
  }
}
