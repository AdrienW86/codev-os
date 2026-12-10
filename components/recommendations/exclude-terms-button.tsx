"use client";

import { useActionState } from "react";
import { excludeRecommendationTermsAction } from "@/app/(cockpit)/recommendations/[id]/actions";
import { actionClass } from "@/components/ui/button";
import type { RecommendationActionState } from "@/lib/recommendations/types";

/** Exclusion en un clic des recherches citées par l'Agent Google Ads (mots-clés négatifs exacts, annulables). */
export function ExcludeTermsButton({ recommendationId, terms }: { recommendationId: string; terms: string[] }) {
  const [state, action, pending] = useActionState<RecommendationActionState, FormData>(excludeRecommendationTermsAction, {});
  return (
    <form action={action} className="mt-5 border-t border-border pt-5" data-exclude-terms>
      <input type="hidden" name="id" value={recommendationId} />
      <h2 className="text-sm font-semibold">Appliquer en un clic</h2>
      <p className="mt-1 text-sm text-muted">Exclut {terms.length > 1 ? `ces ${terms.length} recherches` : "cette recherche"} en expression exacte sur la campagne : {terms.map((term) => `« ${term} »`).join(", ")}. Annulable à tout moment.</p>
      <button type="submit" disabled={pending} className={`mt-3 ${actionClass("primary")}`}>{pending ? "Exclusion…" : "Exclure ces recherches"}</button>
      {state.message && <p role="status" className="mt-2 text-sm text-muted">{state.message}</p>}
    </form>
  );
}
