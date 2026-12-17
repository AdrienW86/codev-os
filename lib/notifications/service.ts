import "server-only";
import { requireAdmin } from "@/lib/require-admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { alertCategories, isAlertCategory, isNotifiable, isStaleAlert, preferencesSchema, subscriptionSchema } from "./schema";
import { deliveryIdOf, resolvedDeliveryNotifications, withinUncertainGrace } from "./resolution";
const db = () => getSupabaseServerClient();
const defaults = { categories: [...alertCategories], push_enabled: false, push_categories: [...alertCategories] };
export async function notificationPreferences() {
  const { userId } = await requireAdmin();
  const { data, error } = await db().from("admin_notification_preferences").select("categories,push_enabled,push_categories").eq("user_id", userId).maybeSingle();
  if (error) throw new Error("Préférences indisponibles : vérifiez la migration notifications.");
  // Préférences enregistrées avant le passage aux seuls échecs + avis mensuel : les autres catégories sont ignorées.
  return data ? preferencesSchema.parse({ push_enabled: data.push_enabled, categories: data.categories.filter(isAlertCategory), push_categories: data.push_categories.filter(isAlertCategory) }) : defaults;
}
export async function listNotifications() {
  const { userId } = await requireAdmin(); const prefs = await notificationPreferences(); const now = Date.now();
  // Les notifications retirées (lues puis supprimées de la liste) sont exclues ; 100 visibles au plus.
  const events = await db().from("admin_notifications").select("id,category,href,created_at,event_key").in("category", prefs.categories).order("created_at", { ascending: false }).limit(300);
  const reads = await db().from("admin_notification_reads").select("notification_id,dismissed_at").eq("user_id", userId).in("notification_id", (events.data ?? []).map((row) => row.id));
  if (events.error || reads.error) throw new Error("Notifications indisponibles.");
  const seen = new Set(reads.data?.map((row) => row.notification_id));
  const dismissed = new Set(reads.data?.filter((row) => row.dismissed_at).map((row) => row.notification_id));
  const resolved = await resolvedDeliveryAlerts(events.data ?? [], seen);
  return (events.data ?? []).filter(isNotifiable).filter((row) => !dismissed.has(row.id)).filter((row) => !resolved.has(row.id)).filter((row) => !withinUncertainGrace(row)).slice(0, 100)
    .map(({ event_key: _key, ...row }) => { void _key; return { ...row, read: seen.has(row.id) || isStaleAlert(row.created_at, now) }; });
}
/**
 * Une alerte « diffusion incertaine / en échec » dont la diffusion est depuis confirmée publiée n'a plus d'objet :
 * elle est marquée lue (le compteur baisse) et retirée de la liste. En cas de lecture impossible, rien n'est masqué.
 */
async function resolvedDeliveryAlerts(events: { id: string; event_key: string | null }[], seen: Set<string>) {
  const ids = [...new Set(events.map((event) => deliveryIdOf(event.event_key)).filter((id): id is string => Boolean(id)))];
  if (!ids.length) return new Set<string>();
  const { userId } = await requireAdmin();
  const deliveries = await db().from("publication_deliveries").select("id,status").in("id", ids);
  if (deliveries.error) return new Set<string>();
  const resolved = resolvedDeliveryNotifications(events, deliveries.data ?? []);
  const unread = [...resolved].filter((id) => !seen.has(id));
  if (unread.length) {
    const marked = await db().from("admin_notification_reads").upsert(unread.map((id) => ({ notification_id: id, user_id: userId })), { onConflict: "notification_id,user_id", ignoreDuplicates: true });
    if (marked.error) return new Set<string>();
  }
  return resolved;
}
/** Pastille de la cloche : notifications non lues de la liste (mêmes règles : échecs et avis mensuel seulement). */
export async function unreadNotificationCount() {
  return (await listNotifications()).filter((row) => !row.read).length;
}
export async function markNotificationRead(id: unknown) {
  const { userId } = await requireAdmin();
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new Error("Notification invalide.");
  const { error } = await db().from("admin_notification_reads").upsert({ notification_id: id, user_id: userId }, { onConflict: "notification_id,user_id", ignoreDuplicates: true });
  if (error) throw new Error("Lecture non enregistrée.");
}
/** Retire de la liste une notification déjà lue (jamais une non lue). */
export async function dismissNotification(id: unknown) {
  const { userId } = await requireAdmin();
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new Error("Notification invalide.");
  const { data, error } = await db().from("admin_notification_reads").update({ dismissed_at: new Date().toISOString() }).eq("user_id", userId).eq("notification_id", id).is("dismissed_at", null).select("notification_id");
  if (error || !data?.length) throw new Error("Suppression non enregistrée.");
}
/** Retire de la liste toutes les notifications lues ; renvoie leur nombre. */
export async function dismissReadNotifications() {
  const { userId } = await requireAdmin();
  const { data, error } = await db().from("admin_notification_reads").update({ dismissed_at: new Date().toISOString() }).eq("user_id", userId).is("dismissed_at", null).select("notification_id");
  if (error) throw new Error("Suppression non enregistrée.");
  return data?.length ?? 0;
}
export async function saveNotificationPreferences(input: unknown) {
  const { userId } = await requireAdmin(); const value = preferencesSchema.parse(input);
  const { error } = await db().from("admin_notification_preferences").upsert({ user_id: userId, ...value });
  if (error) throw new Error("Préférences non enregistrées.");
}
export async function subscribeDevice(input: unknown) {
  const { userId } = await requireAdmin(); const value = subscriptionSchema.parse(input);
  const { error } = await db().rpc("codev_subscribe_push", { p_user_id: userId, p_device_id: value.deviceId, p_endpoint: value.endpoint, p_keys: value.keys });
  if (error) throw new Error("Abonnement non enregistré (dix appareils maximum).");
}
export async function revokeDevice(deviceId: unknown) {
  const { userId } = await requireAdmin();
  if (typeof deviceId !== "string" || !/^[0-9a-f-]{36}$/.test(deviceId)) throw new Error("Appareil invalide.");
  const { error } = await db().from("admin_push_subscriptions").delete().eq("user_id", userId).eq("device_id", deviceId);
  if (error) throw new Error("Révocation non enregistrée.");
}
export async function listPushDevices() {
  const { userId } = await requireAdmin();
  const { data, error } = await db().from("admin_push_subscriptions").select("device_id,created_at").eq("user_id", userId).order("created_at", { ascending: false });
  if (error) throw new Error("Appareils indisponibles."); return data ?? [];
}
