import Link from "next/link";
import { Panel } from "@/components/ui/primitives";
import { EmptyState, InlineNotice } from "@/components/ui/states";
import { MutationForm } from "@/components/ui/mutation-form";
import { saveAiModeTrackingAction } from "@/app/(cockpit)/analytics/ai-mode-actions";
import type { AiModeDashboard } from "@/lib/ai-mode/dashboard";
import { ASSISTANTS, ASSISTANT_LABELS, type AssistantRead } from "@/lib/ai-mode/model";

const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(new Date(iso));

const assistantStatus = (read: AssistantRead | null | undefined) =>
  read === undefined ? null : !read ? <span className="text-muted">non relevé</span>
    : read.mentioned && read.cited ? <span className="text-success">recommandé, site cité</span>
    : read.mentioned ? <span className="text-success">nommé dans la réponse</span>
    : read.cited ? <span className="text-success">site cité en source</span>
    : <span className="text-warning">absent de la réponse</span>;

/**
 * Onglet « Visibilité IA » : site cité ou non dans AI Overview (relevé hebdomadaire), dans Google AI Mode et dans les
 * réponses de ChatGPT, Gemini et Claude (mensuel).
 */
export function AiModeView({ state, clients, current }: { state: AiModeDashboard; clients: { id: string; name: string; href: string }[]; current: string }) {
  const latest = state.history[0] ?? null;
  // Évolution de la citation AI Mode sur les 3 derniers relevés, par recherche (du plus ancien au plus récent).
  const series = (keyword: string) => [...state.history].reverse().map((snap) => snap.rows.find((row) => row.keyword === keyword)?.cited).map((cited) => (cited === true ? "cité" : cited === false ? "non cité" : "·"));
  return (
    <div className="space-y-6">
      <nav aria-label="Client" className="flex flex-wrap gap-2">
        {clients.map((client) => <Link key={client.id} href={client.href} aria-current={client.id === current ? "page" : undefined}
          className={`rounded-full border px-3 py-1 text-sm ${client.id === current ? "border-accent bg-accent/10 text-accent" : "border-border text-muted hover:text-foreground"}`}>{client.name}</Link>)}
      </nav>

      {!state.dataforseo && <InlineNotice tone="amber">Variables DATAFORSEO_LOGIN et DATAFORSEO_PASSWORD absentes (Vercel → Settings → Environment Variables) : aucun relevé possible.</InlineNotice>}

      <section id="ai-overview" className="scroll-mt-24">
        <h2 className="mb-3 text-lg font-semibold">AI Overview (Google)</h2>
        {state.overview ? (
          <Panel className="overflow-x-auto p-5">
            <p className="mb-3 text-xs text-muted">Lu dans le relevé des positions Google du {day(state.overview.checkedAt)} (Veille concurrence, chaque semaine). Les positions elles-mêmes sont dans l’onglet Concurrence.</p>
            <table className="w-full min-w-[28rem] text-left text-sm">
              <thead className="text-xs text-muted"><tr><th className="py-2 pr-3 font-medium">Recherche</th><th className="py-2 font-medium">AI Overview</th></tr></thead>
              <tbody>
                {state.overview.rows.map((row) => (
                  <tr key={row.keyword} className="border-t border-border">
                    <td className="py-2 pr-3">{row.keyword}</td>
                    <td className="py-2">{!row.present ? <span className="text-muted">bloc non affiché</span> : row.cited ? <span className="text-success">site cité</span> : <span className="text-warning">site non cité</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        ) : (
          <EmptyState icon="analytics" compact title="Pas encore de lecture AI Overview" description="AI Overview est lu dans le relevé hebdomadaire des positions Google de la Veille concurrence : il apparaît ici après le prochain relevé de ce client." />
        )}
      </section>

      <section id="ai-mode" className="scroll-mt-24">
        <h2 className="mb-3 text-lg font-semibold">Google AI Mode, ChatGPT, Gemini et Claude</h2>
        <p className="mb-3 text-xs text-muted">Chaque mois, chaque recherche est posée à Google AI Mode et, sous forme de question (« Quelles entreprises me recommandes-tu ? »), à ChatGPT, Gemini et Claude avec recherche web.</p>
        {latest ? (
          <div className="grid gap-4 md:grid-cols-3">
            {latest.rows.map((row) => (
              <Panel key={row.keyword} className="p-5">
                <h3 className="text-sm font-semibold">« {row.keyword} »</h3>
                <p className="mt-2 text-sm">{row.cited === null ? <span className="text-muted">Non relevé</span> : row.cited ? <span className="text-success">Site cité dans la réponse</span> : <span className="text-warning">Site non cité</span>}</p>
                {row.sources.length > 0 && <p className="mt-2 text-xs text-muted">Autres sources citées : {row.sources.join(", ")}</p>}
                {state.history.length > 1 && <p className="mt-2 font-mono text-xs text-muted">{series(row.keyword).join(" → ")}</p>}
                {row.assistants && (
                  <ul className="mt-4 space-y-2 border-t border-border pt-3 text-sm">
                    {ASSISTANTS.filter((a) => a in row.assistants!).map((a) => {
                      const read = row.assistants![a];
                      return (
                        <li key={a}>
                          <span className="font-medium">{ASSISTANT_LABELS[a]}</span> : {assistantStatus(read)}
                          {read && read.excerpt && (
                            <details className="mt-1 text-xs text-muted">
                              <summary className="cursor-pointer">Voir qui est recommandé</summary>
                              <p className="mt-1 whitespace-pre-line">{read.excerpt}{read.excerpt.length >= 700 ? "…" : ""}</p>
                              {read.sources.length > 0 && <p className="mt-1">Sources : {read.sources.join(", ")}</p>}
                            </details>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Panel>
            ))}
          </div>
        ) : (
          <EmptyState icon="analytics" compact title="Pas encore de relevé AI Mode" description={state.settings.enabled ? "Le premier relevé arrive au prochain passage de l’Agent SEO (un client par passage)." : "Activez le suivi ci-dessous pour poser les recherches de ce client à Google AI Mode, ChatGPT, Gemini et Claude une fois par mois."} />
        )}
        {latest && <p className="mt-3 text-xs text-muted">Relevé du {day(latest.checkedAt)}.</p>}
      </section>

      <Panel className="p-5">
        <h2 className="text-base font-semibold">Suivi de la visibilité IA de ce client</h2>
        {!state.installed ? (
          <p className="mt-2 text-sm text-warning">Module non installé : appliquez la migration 20261231100000_ai_mode.</p>
        ) : (
          <MutationForm action={saveAiModeTrackingAction} fields={{ client_id: current }} label="Enregistrer" className="mt-3 space-y-3">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={state.settings.enabled} /> Poser les recherches de ce client à Google AI Mode, ChatGPT, Gemini et Claude une fois par mois</label>
            <label className="block text-sm">Recherches, une par ligne (3 au plus). Laissez vide pour reprendre les premières recherches du relevé de positions.
              <textarea name="keywords" rows={3} defaultValue={state.settings.keywords.join("\n")} className="mt-1 block w-full rounded-md border border-border bg-background px-2 py-1" />
            </label>
            <p className="text-xs text-muted">Coût indicatif : 0,50 $ environ par client et par mois (12 questions). Tout reste dans le plafond DataForSEO (Paramètres → Connexions).</p>
          </MutationForm>
        )}
      </Panel>
    </div>
  );
}
