// Alerte de diffusion devenue sans objet : la diffusion « incertaine » ou « en échec » a été republiée ou
// confirmée publiée depuis (réconciliation). Fonction pure, testable.
const deliveryKey = /^publication-delivery:([0-9a-f-]{36}):(failed|uncertain|blocked)$/i;

export function deliveryIdOf(eventKey: string | null | undefined) {
  const match = eventKey ? deliveryKey.exec(eventKey) : null;
  return match ? match[1].toLowerCase() : null;
}

/** Identifiants des notifications dont la diffusion est aujourd'hui publiée. */
export function resolvedDeliveryNotifications(events: readonly { id: string; event_key: string | null }[], deliveries: readonly { id: string; status: string }[]) {
  const published = new Set(deliveries.filter((row) => row.status === "published").map((row) => row.id.toLowerCase()));
  return new Set(events.filter((event) => { const id = deliveryIdOf(event.event_key); return id !== null && published.has(id); }).map((event) => event.id));
}

/** Diffusion « incertaine » : la réconciliation la confirme publiée en général dans le quart d'heure (61 fausses alertes
 * sur 85 en novembre 2026). Pendant ce délai, l'alerte n'est ni poussée ni affichée. */
export const UNCERTAIN_GRACE_MS = 2 * 3600000;
const uncertainKey = /^publication-delivery:[0-9a-f-]{36}:uncertain$/i;
export const isUncertainAlert = (eventKey: string | null | undefined) => Boolean(eventKey && uncertainKey.test(eventKey));
/** Alerte « incertaine » encore dans son délai de grâce (sa diffusion peut encore être confirmée publiée). */
export function withinUncertainGrace(event: { event_key?: string | null; created_at?: string | null }, now = Date.now()) {
  if (!isUncertainAlert(event.event_key)) return false;
  const created = Date.parse(event.created_at ?? "");
  return Number.isFinite(created) && now - created < UNCERTAIN_GRACE_MS;
}
