import Link from "next/link";
import { MutationForm } from "@/components/ui/mutation-form";
import { Panel } from "@/components/ui/primitives";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import type { ClientHealthOverview } from "@/lib/client-health/data";
import { isProviderConfigured } from "@/lib/system/providers";
import { runClientMonitoringNowAction, runClientSeoNowAction } from "@/app/(cockpit)/clients/[id]/health-actions";

const date = (value: string) => new Date(value).toLocaleString("fr-FR", { timeZone: "Europe/Paris" });
const pct = (value: number | undefined) => typeof value === "number" ? `${(value * 100).toFixed(1)} %` : "—";
const number = (value: number | null | undefined, digits = 0) => typeof value === "number" ? value.toLocaleString("fr-FR", { maximumFractionDigits: digits }) : "—";

function runTone(status: string): StatusTone {
  if (status === "completed" || status === "succeeded") return "green";
  if (status === "failed") return "red";
  if (status === "running") return "blue";
  return "amber";
}

const opportunityLabel = (kind: string) => kind === "page_drop" ? "Page en baisse" : kind === "emerging_query" ? "Requête à potentiel" : kind === "low_ctr" ? "CTR à améliorer" : "Progression";
const opportunityTone = (severity: string): StatusTone => severity === "high" ? "red" : severity === "medium" ? "amber" : "blue";
const providerLabel = (provider: string) => provider === "search-console" ? "Search Console" : provider === "vercel" ? "Vercel" : provider === "github" ? "GitHub" : provider;
const sourceTone = (status: string, error: string | null): StatusTone => error ? "red" : ["connected","configured"].includes(status) ? "green" : "amber";

// Colonnes de la bande des sources selon le nombre de cartes (classes statiques pour Tailwind).
const stripColumns: Record<number, string> = { 1: "sm:grid-cols-1", 2: "xl:grid-cols-2", 3: "xl:grid-cols-3", 4: "xl:grid-cols-4", 5: "xl:grid-cols-5" };

export function ClientHealthPanel({ clientId, website, overview, unavailable }: {
  clientId: string;
  website: string | null;
  overview: ClientHealthOverview;
  unavailable: boolean;
}) {
  const speedReady = isProviderConfigured("pagespeed");
  const site = overview.siteCheck;
  const search = overview.searchConsole?.data;
  const speed = overview.pageSpeed?.data;
  const analytics = overview.vercelAnalytics?.data;
  const sourceMap = new Map(overview.sources.map((item) => [item.provider, item]));

  if (unavailable) return <Panel className="p-6"><p className="text-sm text-warning">Le centre de données est temporairement indisponible.</p></Panel>;

  const sourceCards = ["search-console","vercel","github"].map((provider) => {
    const source = sourceMap.get(provider);
    return {
      provider,
      label: providerLabel(provider),
      source,
      ready: source ? ["connected","configured"].includes(source.status) && !source.lastError : false,
    };
  });

  // Sources non branchées : dites une seule fois, dans un bloc « À brancher », au lieu d'une carte vide par source.
  const missing = [
    ...sourceCards.filter((card) => !card.ready && !card.source?.lastError).map((card) => card.label),
    ...(website ? [] : ["Adresse du site"]),
  ];
  const connected = sourceCards.filter((card) => card.ready || card.source?.lastError);
  const opportunities = overview.opportunities?.findings.filter((item) => item.kind !== "page_growth") ?? [];
  const events = analytics?.events ?? [];
  const tiles = [
    analytics && { key: "audience", label: "Audience", value: number(analytics.visitors), detail: `${number(analytics.pageviews)} pages vues sur le dernier instantané` },
    search && { key: "organic", label: "Visibilité organique", value: number(search.clicks), detail: `${number(search.impressions)} impressions · CTR ${pct(search.ctr)}` },
    events.length > 0 && { key: "conversions", label: "Conversions suivies", value: number(events.reduce((sum, item) => sum + (item.count ?? 0), 0)), detail: `${events.length} type(s) d’événement` },
    (overview.incidents.length > 0 || opportunities.length > 0) && { key: "signals", label: "Signaux à traiter", value: number(overview.incidents.length + opportunities.length), detail: `${overview.incidents.length} incident(s) · ${opportunities.length} opportunité(s)` },
  ].filter((tile): tile is { key: string; label: string; value: string; detail: string } => Boolean(tile));

  return (
    <div className="space-y-8">
      <Panel className="overflow-hidden">
        <div className="border-b border-border bg-surface-raised/50 p-6">
          <div className="flex flex-wrap items-start justify-between gap-5">
            <div className="max-w-2xl">
              <h2 className="text-xl font-semibold tracking-tight">Le site du client</h2>
              <p className="mt-1 text-sm text-muted">Audience, SEO, performance et disponibilité, chaque chiffre avec sa source.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <MutationForm action={runClientMonitoringNowAction} fields={{ client_id: clientId }} label="Actualiser les données" pendingLabel="Collecte en cours…" disabled={!website} />
              <MutationForm action={runClientSeoNowAction} fields={{ client_id: clientId }} label="Analyser le SEO" pendingLabel="Analyse en cours…" />
            </div>
          </div>
        </div>

        {missing.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-warning/5 px-6 py-4" data-health-missing>
            <p className="min-w-0 text-sm"><span className="font-medium">À brancher :</span> <span className="text-muted">{missing.join(", ")}. Les blocs correspondants apparaîtront ici une fois branchés.</span></p>
            <Link href={website ? `/clients/${clientId}?tab=agents` : `/clients/${clientId}/edit`} className="inline-flex min-h-10 items-center rounded-lg border border-border-strong px-4 text-sm font-medium hover:border-accent/50">Brancher</Link>
          </div>
        )}
        <div className={`grid gap-px bg-border sm:grid-cols-2 ${stripColumns[Math.min(connected.length + 1 + (website ? 1 : 0), 5)]}`}>
          {connected.map(({ provider, label, source, ready }) => (
            <div key={provider} className="min-w-0 bg-surface p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium">{label}</p>
                <StatusBadge label={ready ? "Opérationnel" : "Erreur"} tone={sourceTone(source?.status ?? "", source?.lastError ?? null)} />
              </div>
              <p className="mt-2 truncate text-xs text-muted" title={source?.identifier ?? undefined}>{source?.identifier ?? "Aucun identifiant client"}</p>
              <p className="mt-2 text-[11px] text-muted">{source?.lastSyncAt ? `Synchronisé ${date(source.lastSyncAt)}` : source?.lastError ? source.lastError : "Pas encore synchronisé"}</p>
            </div>
          ))}
          <div className="min-w-0 bg-surface p-4">
            <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">PageSpeed</p><StatusBadge label={speed ? "Mesuré" : speedReady ? "Prêt" : "Quota public"} tone={speed ? "green" : "amber"} /></div>
            <p className="mt-2 text-2xl font-semibold">{speed?.performance ?? "—"}{typeof speed?.performance === "number" ? "/100" : ""}</p>
            <p className="mt-2 text-[11px] text-muted">{overview.pageSpeed ? `Mesuré ${date(overview.pageSpeed.fetchedAt)}` : "Aucun audit enregistré"}</p>
          </div>
          {website && <div className="min-w-0 bg-surface p-4">
            <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">Site HTTP</p><StatusBadge label={site ? site.ok ? "En ligne" : "Incident" : "Pas encore contrôlé"} tone={site ? site.ok ? "green" : "red" : "amber"} /></div>
            <p className="mt-2 text-2xl font-semibold">{site?.responseMs !== null && site?.responseMs !== undefined ? `${site.responseMs} ms` : "—"}</p>
            <p className="mt-2 truncate text-[11px] text-muted" title={site?.url}>{site?.url ?? website}</p>
          </div>}
        </div>
      </Panel>

      {tiles.length > 0 && <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {tiles.map((tile) => (
          <Panel key={tile.key} className="p-5">
            <p className="text-xs uppercase tracking-wide text-muted">{tile.label}</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{tile.value}</p>
            <p className="mt-1 text-sm text-muted">{tile.detail}</p>
          </Panel>
        ))}
      </section>}

      {overview.vercelAnalytics && analytics && <Panel className="flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="min-w-0">
          <h2 className="font-semibold">Audience, acquisition & conversions</h2>
          <p className="mt-1 text-sm text-muted">{`Dernier instantané Vercel : ${number(analytics.visitors)} visiteurs, ${number(analytics.pageviews)} pages vues (${overview.vercelAnalytics.periodStart} → ${overview.vercelAnalytics.periodEnd}).`}</p>
        </div>
        <Link href={`/analytics?client=${clientId}`} className="inline-flex min-h-10 items-center rounded-lg bg-accent-strong px-4 text-sm font-medium text-accent-foreground hover:opacity-90">Voir les performances →</Link>
      </Panel>}

      {(search || speed || opportunities.length > 0) && <section className={`grid gap-4 ${(search || speed) && opportunities.length ? "xl:grid-cols-[0.8fr_1.2fr]" : ""}`}>
        {(search || speed) && <Panel className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="font-semibold">SEO & visibilité</h2><p className="mt-1 text-sm text-muted">Search Console et PageSpeed, sans mélange avec les métriques d’audience.</p></div>
          </div>
          {overview.searchConsole && search ? <div className="mt-5 grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted">Clics</p><p className="mt-1 text-xl font-semibold">{number(search.clicks)}</p></div>
            <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted">Impressions</p><p className="mt-1 text-xl font-semibold">{number(search.impressions)}</p></div>
            <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted">CTR</p><p className="mt-1 text-xl font-semibold">{pct(search.ctr)}</p></div>
            <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted">Position moy.</p><p className="mt-1 text-xl font-semibold">{number(search.position, 1)}</p></div>
          </div> : <p className="mt-4 text-sm text-muted">Aucun instantané Search Console enregistré.</p>}
          {overview.pageSpeed && speed && <div className="mt-5 border-t border-border pt-4 text-sm">
            <div className="flex flex-wrap gap-x-5 gap-y-2"><span>Performance mobile <strong>{number(speed.performance)}/100</strong></span><span>LCP <strong>{typeof speed.lcpMs === "number" ? `${(speed.lcpMs / 1000).toFixed(1)} s` : "—"}</strong></span><span>CLS <strong>{number(speed.cls, 3)}</strong></span></div>
          </div>}
        </Panel>}

        {opportunities.length > 0 && <Panel className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="font-semibold">Opportunités détectées</h2><p className="mt-1 text-sm text-muted">Signaux factuels à examiner avant toute modification du site.</p></div>
            {overview.opportunities && <p className="text-xs text-muted">{overview.opportunities.periodStart} → {overview.opportunities.periodEnd}</p>}
          </div>
          {(
            <ul className="mt-4 grid gap-3 lg:grid-cols-2">
              {opportunities.slice(0, 8).map((item) => (
                <li key={`${item.kind}:${item.key}`} className="rounded-lg border border-border bg-background/40 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <StatusBadge label={opportunityLabel(item.kind)} tone={opportunityTone(item.severity)} />
                    {item.recommendationId && <Link href={`/recommendations/${item.recommendationId}`} className="text-xs text-accent hover:underline">Ouvrir</Link>}
                  </div>
                  <p className="mt-3 break-words text-sm font-medium">{item.key}</p>
                  <p className="mt-2 text-xs leading-5 text-muted">{item.detail}</p>
                  {item.suggestedAction && <p className="mt-3 border-t border-border pt-3 text-xs leading-5"><span className="font-medium">Piste :</span> <span className="text-muted">{item.suggestedAction}</span></p>}
                </li>
              ))}
            </ul>
          )}
        </Panel>}
      </section>}

      {(site || overview.incidents.length > 0 || Boolean(overview.github?.commits.length)) && <section className={`grid gap-4 ${(site || overview.incidents.length > 0) && overview.github?.commits.length ? "lg:grid-cols-2" : ""}`}>
        {(site || overview.incidents.length > 0) && <Panel className="p-5">
          <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold">Technique & disponibilité</h2><p className="mt-1 text-sm text-muted">État du site et incidents à traiter.</p></div><Link href="/work" className="text-sm text-accent">Ouvrir Travail</Link></div>
          {site ? <div className="mt-4 rounded-lg border border-border p-4"><div className="flex flex-wrap items-center justify-between gap-2"><StatusBadge label={site.ok ? "Site en ligne" : "Incident"} tone={site.ok ? "green" : "red"} /><span className="text-sm tabular-nums">{site.statusCode ?? "—"} · {site.responseMs !== null ? `${site.responseMs} ms` : "—"}</span></div><p className="mt-2 truncate text-xs text-muted">{site.url}</p></div> : <p className="mt-4 text-sm text-muted">Aucun contrôle technique enregistré.</p>}
          {overview.incidents.length ? <ul className="mt-4 divide-y divide-border">{overview.incidents.map((item) => <li key={item.id} className="py-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm">{item.title}</span><StatusBadge label={item.severity} tone={item.severity === "critical" || item.severity === "high" ? "red" : "amber"} /></div><p className="mt-1 text-xs text-muted">{item.source} · {date(item.detectedAt)}</p></li>)}</ul> : <p className="mt-4 text-sm text-muted">Aucun incident ouvert.</p>}
        </Panel>}

        {Boolean(overview.github?.commits.length) && <Panel className="p-5">
          <div><h2 className="font-semibold">Code & déploiement</h2><p className="mt-1 text-sm text-muted">Activité récente du dépôt GitHub connecté.</p></div>
          {overview.github?.commits.length ? <ul className="mt-4 divide-y divide-border">{overview.github.commits.slice(0, 6).map((commit) => <li key={commit.sha} className="py-3"><p className="text-sm font-medium">{commit.message ?? "Commit"}</p><p className="mt-1 text-xs text-muted">{commit.sha?.slice(0, 7)}{commit.author ? ` · ${commit.author}` : ""}{commit.date ? ` · ${date(commit.date)}` : ""}</p></li>)}</ul> : <p className="mt-4 text-sm text-muted">Aucune activité GitHub synchronisée.</p>}
          {overview.github && <p className="mt-3 text-xs text-muted">Dernière lecture du dépôt : {date(overview.github.fetchedAt)}</p>}
        </Panel>}
      </section>}

      {overview.runs.length > 0 && <Panel className="p-5">
        <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold">Historique des collectes</h2><p className="mt-1 text-sm text-muted">Dernières exécutions des agents SEO et Monitoring.</p></div></div>
        {overview.runs.length ? <ul className="mt-3 divide-y divide-border">{overview.runs.map((run) => <li key={run.id} className="py-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm">{run.runType === "seo.analyze" ? "Analyse SEO" : "Collecte & monitoring"}</span><StatusBadge label={run.status} tone={runTone(run.status)} /></div>{run.summary && <p className="mt-1 text-sm text-muted">{run.summary}</p>}<p className="mt-1 text-xs text-muted">{date(run.startedAt)}</p></li>)}</ul> : null}
      </Panel>}
    </div>
  );
}
