import Link from "next/link";
import { StatusBadge } from "@/components/ui/status-badge";
import { resultsSummary, type AgentResult, type ResultTone } from "@/lib/agents/results";

const badges: Record<ResultTone, { label: string; tone: "green" | "neutral" | "red" }> = {
  ok: { label: "Produit", tone: "green" }, idle: { label: "Rien produit", tone: "neutral" }, blocked: { label: "Bloqué", tone: "red" },
};

/** Ce que chaque agent a réellement fait sur 30 jours, ce que ça a rapporté et le seul blocage à lever. */
export function AgentResultsPanel({ results }: { results: AgentResult[] }) {
  const ordered = [...results].sort((a, b) => ["blocked", "idle", "ok"].indexOf(a.tone) - ["blocked", "idle", "ok"].indexOf(b.tone));
  return (
    <section aria-labelledby="results-title" className="mb-12" data-agent-results>
      <h2 id="results-title" className="text-lg font-semibold">Ce que les agents ont fait et rapporté (30 jours)</h2>
      <p className="mt-1 text-sm text-muted">{resultsSummary(results)} Chaque chiffre est compté dans la base, rien n’est estimé.</p>
      <ul className="mt-4 divide-y divide-border rounded-xl border border-border bg-surface">
        {ordered.map((result) => {
          const badge = badges[result.tone];
          return (
            <li key={result.id} className="grid gap-2 p-4 md:grid-cols-[12rem_minmax(0,1fr)] md:gap-4">
              <div className="flex items-start justify-between gap-2 md:block">
                <Link href={result.href} className="font-semibold text-accent hover:underline">{result.name}</Link>
                <div className="md:mt-2"><StatusBadge label={badge.label} tone={badge.tone} /></div>
              </div>
              <div className="space-y-1 text-sm">
                <p>{result.did}</p>
                {result.gain && <p className="text-success">Résultat : {result.gain}</p>}
                {result.blocker && <p className="text-danger">À lever : {result.blocker}</p>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
