import Link from "next/link";
import { MutationForm } from "@/components/ui/mutation-form";
import { notificationLabels, safeNotificationHref } from "@/lib/notifications/schema";
import { readNotificationAction } from "@/app/(cockpit)/notifications/actions";

export type HomeAlert = { id: string; category: string; href: string; created_at: string };
const block = "rounded-2xl border border-border bg-surface p-5 shadow-card";
const when = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });

/** Alertes non lues (échecs de publication, campagne en difficulté, avis négatif…) : lues ici, sans changer de page. */
export function AlertsBlock({ alerts }: { alerts: HomeAlert[] | null }) {
  const shown = alerts?.slice(0, 5) ?? [];
  return (
    <section id="alertes" aria-labelledby="home-alerts" className="scroll-mt-24" data-home-block="alerts">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <h2 id="home-alerts" className="text-lg font-semibold">Alertes</h2>
        <Link href="/notifications" className="text-xs text-accent hover:underline">Historique et réglages</Link>
      </div>
      {alerts === null ? <p className={`${block} text-sm text-warning`}>Alertes illisibles pour le moment : rien n’est affirmé.</p>
        : alerts.length === 0 ? <p className={`${block} text-sm text-muted`}>Aucune alerte non lue.</p>
        : (
          <ul className={`${block} divide-y divide-border`}>
            {shown.map((alert) => (
              <li key={alert.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0" data-home-alert={alert.category}>
                <span className="min-w-0 flex-1">
                  <Link href={safeNotificationHref(alert.href)} className="text-sm font-medium hover:underline">{notificationLabels[alert.category as keyof typeof notificationLabels] ?? "Alerte"}</Link>
                  <time dateTime={alert.created_at} className="block text-xs text-muted">{when.format(new Date(alert.created_at))}</time>
                </span>
                <MutationForm action={readNotificationAction} fields={{ id: alert.id }} label="Lu" disableOnSuccess />
              </li>
            ))}
            {alerts.length > shown.length && <li className="pt-3 text-xs"><Link href="/notifications" className="text-accent hover:underline">Voir les {alerts.length} alertes non lues</Link></li>}
          </ul>
        )}
    </section>
  );
}
