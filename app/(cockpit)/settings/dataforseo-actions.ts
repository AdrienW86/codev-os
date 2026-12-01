"use server";

import { adminMutation, type MutationState } from "@/lib/core/mutation";
import { saveDataForSeoCap } from "@/lib/dataforseo/ledger";

/** Plafond mensuel DataForSEO (Paramètres → Connexions). */
export async function saveDataForSeoCapAction(_: MutationState, form: FormData): Promise<MutationState> {
  return adminMutation("dataforseo-budget", (actor) => saveDataForSeoCap(actor.userId, form.get("monthly_cap_usd")), ["/settings"]);
}
