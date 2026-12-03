import "server-only";
// Notification de défaillance par service (règle de l'administrateur du 2026-12-03). Une ligne par événement, dédoublonnée
// par sa clé ; le push suit les préférences. Une notification qui échoue (migration 20261235000000 non appliquée, base
// indisponible) n'interrompt jamais l'agent qui l'émet : l'incident reste visible dans l'application.
import { getSupabaseServerClient } from "@/lib/supabase/server";

export type ServiceAlert = "ads_alert" | "site_performance" | "local_rank";
const tabOf: Record<ServiceAlert, string> = { ads_alert: "ads", site_performance: "health", local_rank: "overview" };

export const serviceAlertHref = (category: ServiceAlert, clientId: string) => `/clients/${clientId}?tab=${tabOf[category]}`;

export async function notifyServiceAlert(category: ServiceAlert, clientId: string, key: string): Promise<boolean> {
  try {
    const { error } = await getSupabaseServerClient().from("admin_notifications")
      .upsert({ event_key: `${category}:${key}`.slice(0, 200), category, href: serviceAlertHref(category, clientId) }, { onConflict: "event_key", ignoreDuplicates: true });
    return !error;
  } catch {
    return false;
  }
}
