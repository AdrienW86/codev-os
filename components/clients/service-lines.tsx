import Link from "next/link";
import { formatDateTime } from "@/lib/format-date";
import { launchHref, lineStateLabels, type ServiceLine } from "@/lib/agency/service-lines";

const tones = { green: "bg-success/10 text-success", amber: "bg-warning/10 text-warning", red: "bg-danger/10 text-danger", neutral: "bg-surface-raised text-muted" };

/** Ce que l'agence fait pour un service du client : état, dernière et prochaine analyse, blocage, accès direct. */
export function ServiceLines({ clientId, lines }: { clientId: string; lines: ServiceLine[] }) {
  if (!lines.length) return null;
  return (
    <ul className="mt-4 space-y-2" data-service-lines>
      {lines.map((line) => {
        const state = lineStateLabels[line.state];
        return (
          <li key={line.id} className="rounded-lg bg-surface-raised/60 px-3 py-2.5" data-service-line={line.id} data-state={line.state}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Link href={line.href} className="min-w-0 text-sm font-medium hover:text-accent">{line.label}</Link>
              <span className={`inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-xs font-medium ${tones[state.tone]}`}>{state.label}</span>
            </div>
            <p className={`mt-1 text-xs ${line.state === "blocked" ? "text-danger" : "text-muted"}`}>{line.detail}</p>
            {line.state !== "not_tracked" && (
              <p className="mt-1 text-xs text-muted">Dernière analyse : {line.lastAt ? formatDateTime(line.lastAt) : "jamais"}{line.nextAt ? ` · Prochaine : ${formatDateTime(line.nextAt)}` : ""}</p>
            )}
            {line.launchTask && <Link href={launchHref(clientId, line.launchTask)} className="mt-1 inline-block text-xs text-accent hover:underline">Lancer maintenant<span className="sr-only"> : {line.label}</span></Link>}
          </li>
        );
      })}
    </ul>
  );
}
