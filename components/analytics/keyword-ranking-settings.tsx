"use client";

import { useActionState } from "react";
import { actionClass } from "@/components/ui/button";
import { saveKeywordRankingAction, type KeywordRankingState } from "@/app/(cockpit)/analytics/keyword-ranking-actions";

/** Mots clés de la campagne Google Ads (10 au plus) et villes d'où les poser (5 au plus). */
export function KeywordRankingSettingsForm({ clientId, keywords, cities }: { clientId: string; keywords: string; cities: string }) {
  const [state, submit, pending] = useActionState<KeywordRankingState, FormData>(saveKeywordRankingAction, {});
  return (
    <form action={submit} className="space-y-4">
      <input type="hidden" name="client" value={clientId} />
      <div className="grid gap-4 md:grid-cols-2">
        <label className="block text-sm">
          <span className="font-medium">Mots clés de la campagne</span>
          <span className="block text-xs text-muted">Un par ligne, 10 au plus (ex. « couvreur lyon »).</span>
          <textarea name="ads_keywords" defaultValue={keywords} rows={8} maxLength={900} placeholder={"couvreur lyon\nréparation toiture"}
            className="mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm" />
        </label>
        <label className="block text-sm">
          <span className="font-medium">Villes d’où chercher</span>
          <span className="block text-xs text-muted">Une commune par ligne, 5 au plus : les annonces s’affichent selon le lieu de l’internaute.</span>
          <textarea name="ads_cities" defaultValue={cities} rows={5} maxLength={400} placeholder={"Lyon\nVienne"}
            className="mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm" />
        </label>
      </div>
      <p className="text-xs text-muted">Une recherche par mot clé et par ville, chaque jour : 8 mots clés × 4 villes = 32 recherches, environ 0,02 $ par jour (0,60 $ par mois) sur le crédit DataForSEO.</p>
      <button type="submit" disabled={pending} className={actionClass("secondary")}>{pending ? "Enregistrement…" : "Enregistrer"}</button>
      {state.message && <p role="status" className={`text-sm ${state.ok ? "text-success" : "text-warning"}`}>{state.message}</p>}
    </form>
  );
}
