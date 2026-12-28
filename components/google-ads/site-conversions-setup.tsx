"use client";

import { useState, useTransition } from "react";
import type { SiteConversionTags } from "@/lib/ads/conversion-setup";

type Result = { ok: true; tags: SiteConversionTags } | { ok: false; message: string };

/** Bouton unique : crée les deux actions « site » dans le compte Google Ads du client, puis affiche les étiquettes. */
export function SiteConversionsSetup({ clientId, initial, setup }: {
  clientId: string;
  initial: SiteConversionTags | null;
  setup: (clientId: string) => Promise<Result>;
}) {
  const [tags, setTags] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return <div className="rounded-lg border border-border p-3">
    <p className="font-medium">Actions de conversion du site</p>
    {tags ? <p className="mt-1 text-xs text-muted">Balise {tags.conversionId} · Demande envoyée : {tags.lead.sendTo} · Clic téléphone : {tags.phone.sendTo}</p>
      : <p className="mt-1 text-xs text-muted">Crée dans ce compte Google Ads deux actions « Site - Demande envoyée » et « Site - Clic téléphone » (principales, une par clic), puis lit leurs étiquettes pour la balise du site. Une action déjà présente sous ce nom est réutilisée.</p>}
    {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
    {!tags && <button type="button" disabled={pending} className="mt-2 min-h-10 rounded-lg bg-accent-strong px-3 py-1.5 text-sm font-semibold text-accent-foreground hover:bg-accent disabled:opacity-60"
      onClick={() => start(async () => {
        setError(null);
        const result = await setup(clientId);
        if (result.ok) setTags(result.tags); else setError(result.message);
      })}>{pending ? "Création…" : "Créer les actions de conversion"}</button>}
  </div>;
}
