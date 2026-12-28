import Link from "next/link";
import type { ReactNode } from "react";
import { Panel } from "@/components/ui/primitives";
import { actionClass } from "@/components/ui/button";
import { LaunchButton } from "@/components/launch/launch-button";
import { formatDate } from "@/lib/format-date";
import type { ClientCompetition } from "@/lib/clients/competition";
import type { OrganicEntry } from "@/lib/clients/competition-model";
import { suggestedPath, type LocalPageRow } from "@/lib/site-seo/model";

// Onglet « Concurrence » : le client face à ses concurrents sur chaque vitrine Google, ses contacts reçus et quoi faire.
// Chaque bloc dit d'où vient le chiffre et de quand il date ; une source non relevée est dite comme telle.

const nf = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const count = (value: number | null) => (value === null ? "—" : nf.format(value));
const euro = (value: number | null) => (value === null ? "—" : value.toLocaleString("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }));
const place = (rank: number | null, depth = 20) => (rank === null ? `au-delà de la ${depth}e` : `${rank}${rank === 1 ? "re" : "e"}`);
const day = (iso: string | null) => formatDate(iso ? iso.slice(0, 10) : null);

function Section({ id, title, subtitle, action, children }: { id: string; title: string; subtitle?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-3" data-competition-section={id}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h2 id={id} className="text-lg font-semibold">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Kpi({ label, value, detail, href }: { label: string; value: string; detail?: ReactNode; href: string }) {
  return (
    <a href={href} className="block min-w-0 rounded-2xl border border-border bg-surface p-4 shadow-card hover:border-accent/40" data-competition-kpi={label}>
      <span className="block text-xs text-muted">{label}</span>
      <span className="mt-1 block truncate text-2xl font-semibold tabular-nums">{value}</span>
      <span className="mt-1 block min-h-4 text-xs text-muted">{detail}</span>
    </a>
  );
}

function Missing({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted">{children}</p>;
}

function RankPill({ rank, depth = 20 }: { rank: number | null; depth?: number }) {
  const tone = rank === null ? "bg-danger/10 text-danger" : rank <= 3 ? "bg-success/10 text-success" : rank <= 10 ? "bg-warning/10 text-warning" : "bg-danger/10 text-danger";
  return <span className={`inline-flex shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${tone}`}>{place(rank, depth)}</span>;
}

/** Ligne d'un classement : la ligne du client est mise en avant. */
function Row({ client, children }: { client: boolean; children: ReactNode }) {
  return <li className={`flex items-center gap-3 px-3 py-2 text-sm ${client ? "rounded-lg bg-accent/12 font-semibold" : ""}`} data-client-row={client ? "true" : undefined}>{children}</li>;
}
function Num({ n }: { n: number | null }) {
  return <span className="w-6 shrink-0 text-right text-xs text-muted tabular-nums">{n ?? "—"}</span>;
}
/** Nom de l'entreprise, avec sa note et ses avis en dessous (lisible aussi sur téléphone). */
function Business({ name, rating, reviews }: { name: string; rating: number | null; reviews: number | null }) {
  return <span className="min-w-0 flex-1"><span className="block truncate" title={name}>{name}</span><Stars rating={rating} reviews={reviews} /></span>;
}
function Stars({ rating, reviews }: { rating: number | null; reviews: number | null }) {
  if (rating === null && reviews === null) return null;
  return <span className="block text-[11px] font-normal text-muted tabular-nums">{rating !== null ? `${nf.format(rating)} ★` : ""}{reviews !== null ? ` · ${nf.format(reviews)} avis` : ""}</span>;
}

export function ClientCompetitionView({ clientId, clientName, data }: { clientId: string; clientName: string; data: ClientCompetition }) {
  const { contacts, organic, maps, ads, lsa, actions, localPages } = data;
  const mainMap = maps.keywords[0] ?? null;
  return (
    <div className="space-y-10" data-client-competition="true">
      {/* L'essentiel */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Contacts sur 30 jours" value={count(contacts.total)} href="#contacts"
          detail={contacts.total === null ? "Aucune source mesurée" : `${contacts.calls === null ? "appels non mesurés" : `dont ${count(contacts.calls)} appel(s)`} · ${contacts.missing.length ? `${contacts.missing.length} source(s) non mesurée(s)` : "toutes sources mesurées"}`} />
        <Kpi label="Google (naturel)" value={organic && organic.measured ? `${organic.inTop10}/${organic.measured}` : "—"} href="#google"
          detail={organic && organic.measured ? "recherches où le site est dans le top 10" : "Positions pas encore relevées"} />
        <Kpi label="Google Maps" value={mainMap ? (mainMap.clientPlace ? `${mainMap.clientPlace}e` : "Hors top 10") : "—"} href="#maps"
          detail={mainMap ? `${mainMap.clientPlace ? "sur la zone · " : ""}« ${mainMap.keyword} » · top 3 sur ${mainMap.client.top3}/${mainMap.measured} points` : "Carte pas encore relevée"} />
        <Kpi label="Annonces Google Ads" value={ads.map ? `${ads.map.clientPoints}/${ads.map.measured}` : ads.own ? euro(ads.own.cost) : "—"} href="#ads"
          detail={ads.map ? `points où l’annonce de ${clientName} s’affiche` : ads.own ? `dépensés en ${ads.own.weeks} semaine(s)` : "Pas de relevé des annonces"} />
      </div>

      {/* Quoi faire */}
      <Section id="actions" title="Ce qu’il faut faire pour passer devant" subtitle="Déduit des relevés ci-dessous, par ordre d’importance. Les changements de budget et de textes publics restent à valider.">
        {actions.length ? (
          <Panel className="divide-y divide-border">
            {actions.map((action, i) => (
              <div key={i} className="p-4" data-competition-action={action.area}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${action.priority === "haute" ? "bg-danger/10 text-danger" : "bg-warning/10 text-warning"}`}>{action.area}</span>
                    <p className="mt-1.5 text-sm font-semibold">{action.title}</p>
                    <p className="mt-0.5 text-xs text-muted">{action.gain}</p>
                  </div>
                  {action.cta?.kind === "launch" && <LaunchButton task={action.cta.task} clientId={clientId} label={action.cta.label} confirm={action.cta.confirm} compact />}
                  {action.cta?.kind === "link" && <Link href={action.cta.href} className={actionClass("secondary")}>{action.cta.label}</Link>}
                  {!action.cta && <span className="text-xs text-muted">Étape hors de l’application</span>}
                </div>
                <details className="group mt-2">
                  <summary className="cursor-pointer list-none text-xs text-accent hover:underline"><span className="group-open:hidden">Détail</span><span className="hidden group-open:inline">Masquer le détail</span></summary>
                  <p className="mt-2 whitespace-pre-line text-sm leading-6 text-muted">{action.text}</p>
                </details>
              </div>
            ))}
          </Panel>
        ) : <Missing>Aucune action ressortie des relevés actuels (ou pas encore assez de relevés).</Missing>}
      </Section>

      {/* Appels et demandes */}
      <Section id="contacts" title="Appels et demandes reçus" subtitle="30 derniers jours, tous canaux. Une source non mesurée est indiquée, jamais comptée à zéro.">
        <Panel>
          <ul className="divide-y divide-border">
            {contacts.sources.map((source) => (
              <li key={source.key} className="flex items-start justify-between gap-4 p-4" data-contact-source={source.key}>
                <div className="min-w-0">
                  <p className="text-sm font-medium">{source.label}</p>
                  <p className="mt-0.5 text-xs text-muted">{source.detail}</p>
                </div>
                <span className={`shrink-0 text-xl font-semibold tabular-nums ${source.value === null ? "text-muted" : ""}`}>{source.value === null ? "non mesuré" : count(source.value)}</span>
              </li>
            ))}
            <li className="flex items-center justify-between gap-4 bg-surface-raised/60 p-4">
              <p className="text-sm font-semibold">Total mesuré{contacts.calls !== null ? ` (dont ${count(contacts.calls)} appel${contacts.calls > 1 ? "s" : ""})` : ""}</p>
              <span className="text-2xl font-semibold tabular-nums">{count(contacts.total)}</span>
            </li>
          </ul>
        </Panel>
        {contacts.missing.length > 0 && <p className="text-xs text-muted">Non compté dans le total : {contacts.missing.join(" · ")}.</p>}
      </Section>

      {/* Google naturel */}
      <Section id="google" title="Référencement naturel (Google)" subtitle={organic ? `Relevé du ${day(organic.checkedAt)}${organic.localized === false ? ", depuis la France entière" : organic.localized ? ", depuis la zone du client" : ""} · 20 premiers résultats lus par recherche.` : undefined}
        action={<Link href={`/analytics?source=seo&client=${clientId}`} className="text-sm text-accent hover:underline">Données Search Console →</Link>}>
        {!organic ? <Missing>Aucun relevé des positions Google pour ce client. Le relevé est hebdomadaire (Agent Veille concurrence) ; il peut être lancé depuis « Lancer une action ».</Missing> : (
          <div className="grid gap-4 lg:grid-cols-2">
            {organic.rows.map((row) => (
              <Panel key={row.keyword} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <h3 className="min-w-0 font-medium">« {row.keyword} »</h3>
                  {row.measured ? <RankPill rank={row.clientRank} /> : <span className="text-xs text-muted">non relevée</span>}
                </div>
                {row.measured && (
                  <>
                    <p className="mt-1 text-xs text-muted">
                      {row.clientRank === null ? `${clientName} n’apparaît pas dans les 20 premiers résultats.` : row.ahead.length ? `${row.ahead.length} site${row.ahead.length > 1 ? "s" : ""} devant ${clientName}.` : `${clientName} est en tête.`}
                      {row.before !== null && row.clientRank !== row.before && ` Semaine précédente : ${place(row.before)}.`}
                      {row.aiOverview?.present && (row.aiOverview.cited ? " Site cité dans la réponse IA de Google." : " Réponse IA de Google affichée, site non cité.")}
                    </p>
                    <OrganicList entries={row.top10} clientRank={row.clientRank} clientName={clientName} />
                    {!row.complete && <p className="mt-2 text-[11px] text-muted">Relevé fait avant l’ajout du top 10 : seuls le top 3 et les sites suivis sont connus. Le top 10 complet arrive au prochain relevé.</p>}
                  </>
                )}
              </Panel>
            ))}
          </div>
        )}
      </Section>

      {/* Google Maps */}
      <Section id="maps" title="Google Maps (fiche Google)" subtitle="Classement des fiches qui apparaissent le plus souvent dans le top 3 de Google Maps, sur 49 points autour de la fiche. C’est le top 3 qui reçoit l’essentiel des appels."
        action={<Link href={`/analytics?source=local&client=${clientId}#carte-concurrents`} className="text-sm text-accent hover:underline">Voir les cartes →</Link>}>
        {!maps.keywords.length && !maps.search ? <Missing>Pas encore de carte Google Maps pour ce client (relevé hebdomadaire, fiche Google requise).</Missing> : (
          <div className="grid gap-4 lg:grid-cols-2">
            {maps.keywords.map((k) => (
              <Panel key={k.keyword} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <h3 className="min-w-0 font-medium">« {k.keyword} »</h3>
                  <span className="shrink-0 text-xs text-muted">{day(k.checkedAt)}</span>
                </div>
                <p className="mt-1 text-xs text-muted">{k.clientPlace ? `${clientName} est ${place(k.clientPlace)} de la zone` : `${clientName} n’est pas dans les 10 fiches les plus visibles`} : top 3 sur {k.client.top3} des {k.measured} points, 1er sur {k.client.first}.</p>
                {k.complete ? (
                  <ol className="mt-3 space-y-0.5">
                    {k.ranking.map((entry, i) => (
                      <Row key={`${entry.name}-${i}`} client={entry.client}>
                        <Num n={i + 1} />
                        <Business name={entry.name} rating={entry.rating} reviews={entry.reviews} />
                        <span className="w-20 shrink-0 text-right text-xs tabular-nums">{entry.share !== null ? `${entry.share} %` : "—"}<span className="block text-[10px] font-normal text-muted">{entry.top3} pts top 3</span></span>
                      </Row>
                    ))}
                    {!k.ranking.some((e) => e.client) && <Row client><Num n={null} /><span className="flex-1">{clientName}</span><span className="text-xs">jamais dans le top 3</span></Row>}
                  </ol>
                ) : <p className="mt-3 text-xs text-muted">Relevé fait avant l’ajout des concurrents par point ; le classement arrive au prochain relevé.</p>}
              </Panel>
            ))}
            {maps.search && (
              <Panel className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <h3 className="min-w-0 font-medium">Recherche depuis la fiche : « {maps.search.keyword} »</h3>
                  <RankPill rank={maps.search.rank} depth={maps.search.depth} />
                </div>
                <p className="mt-1 text-xs text-muted">Ce qu’un prospect voit en cherchant à l’adresse de la fiche, le {day(maps.search.checkedAt)}.</p>
                <ol className="mt-3 space-y-0.5">
                  {maps.search.leaders.map((entry) => (
                    <Row key={`${entry.rank}-${entry.name}`} client={entry.client}>
                      <Num n={entry.rank} />
                      <Business name={entry.name} rating={entry.rating} reviews={entry.reviews} />
                    </Row>
                  ))}
                </ol>
                {!maps.search.complete && <p className="mt-2 text-[11px] text-muted">Relevé fait avant l’ajout du top 10 : 5 concurrents connus. Les 10 premières fiches arrivent au prochain relevé.</p>}
              </Panel>
            )}
          </div>
        )}
      </Section>

      {/* Google Ads */}
      <Section id="ads" title="Annonces Google Ads" subtitle="Qui fait de la publicité sur les recherches du client, et où son annonce apparaît."
        action={data.hasAds ? <Link href={`/clients/${clientId}?tab=ads`} className="text-sm text-accent hover:underline">Campagnes →</Link> : undefined}>
        {ads.own && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[["Dépense", euro(ads.own.cost)], ["Clics", count(ads.own.clicks)], ["Conversions", count(ads.own.conversions)], ["Impressions", count(ads.own.impressions)]].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-border bg-surface p-3"><span className="block text-xs text-muted">{label}</span><span className="text-lg font-semibold tabular-nums">{value}</span></div>
            ))}
            <p className="col-span-full text-xs text-muted">Campagnes de {clientName}, du {day(ads.own.from)} au {day(ads.own.to)} ({ads.own.weeks} semaine{ads.own.weeks > 1 ? "s" : ""}).</p>
          </div>
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel className="p-4">
            <h3 className="font-medium">Annonceurs les plus présents sur la zone</h3>
            {ads.map ? (
              <>
                <p className="mt-1 text-xs text-muted">Relevé du {day(ads.map.collectedAt)} sur {ads.map.measured} points × recherches ({ads.map.keywords.join(", ")}). Seuls des concurrents s’affichent sur {ads.map.competitorsOnly} points.</p>
                <ol className="mt-3 space-y-0.5">
                  {ads.map.ranking.map((entry, i) => (
                    <Row key={entry.domain} client={entry.client}>
                      <Num n={i + 1} />
                      <span className="min-w-0 flex-1 truncate">{entry.client ? clientName : entry.domain}</span>
                      <span className="w-20 shrink-0 text-right text-xs tabular-nums">{entry.share !== null ? `${entry.share} %` : "—"}<span className="block text-[10px] font-normal text-muted">{entry.points} pts</span></span>
                    </Row>
                  ))}
                </ol>
              </>
            ) : <p className="mt-2 text-sm text-muted">Carte des annonces pas encore relevée (mensuelle, clients Google Ads).</p>}
          </Panel>
          <Panel className="p-4">
            <h3 className="font-medium">Annonces sur chaque recherche suivie</h3>
            {ads.searches && ads.searches.rows.length ? (
              <>
                <p className="mt-1 text-xs text-muted">Relevé du {day(ads.searches.checkedAt)}{ads.searches.localized === false ? ", depuis la France entière (annonces locales invisibles)" : ", une seule lecture depuis la fiche, sur ordinateur"}. Les annonces tournent selon l’heure et le budget restant : « absent » ici ne veut pas dire jamais affiché.</p>
                <ul className="mt-3 space-y-3">
                  {ads.searches.rows.map((row) => (
                    <li key={row.keyword} className="text-sm">
                      <div className="flex items-center justify-between gap-2"><span className="font-medium">« {row.keyword} »</span>
                        <span className={`shrink-0 text-xs font-semibold ${row.clientShown ? "text-success" : "text-danger"}`}>{row.clientShown ? `${clientName} : annonce n°${row.clientPosition}` : `${clientName} absent`}</span></div>
                      <p className="mt-0.5 text-xs text-muted">{row.advertisers.length ? row.advertisers.map((a, i) => `${i + 1}. ${a.client ? clientName : a.domain}`).join(" · ") : "Aucune annonce affichée à ce moment-là."}</p>
                    </li>
                  ))}
                </ul>
              </>
            ) : <p className="mt-2 text-sm text-muted">Pas de relevé des annonces par recherche.</p>}
            {ads.auction && ads.auction.status === "ok" && ads.auction.rows.length > 0 && (
              <div className="mt-4 border-t border-border pt-3">
                <p className="text-xs font-medium">Auction Insights (Google Ads, {day(ads.auction.periodStart)} → {day(ads.auction.periodEnd)})</p>
                <ul className="mt-1 space-y-0.5 text-xs">{ads.auction.rows.slice(0, 6).map((row) => <li key={row.domain} className="flex justify-between gap-2"><span>{row.domain === "vous" ? clientName : row.domain}</span><span className="tabular-nums text-muted">part d’impressions {row.impressionShare === null ? "—" : `${Math.round(row.impressionShare * 100)} %`}</span></li>)}</ul>
              </div>
            )}
            {ads.auction && ads.auction.status === "denied" && <p className="mt-3 text-[11px] text-muted">Auction Insights (parts d’impressions des concurrents) : Google refuse l’accès pour ce compte.</p>}
          </Panel>
        </div>
      </Section>

      {/* Local Services */}
      <Section id="lsa" title="Annonces Local Services (« Vérifié par Google »)" subtitle="Le bloc tout en haut de Google avec badge, photo et bouton d’appel, facturé au contact.">
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel className="p-4">
            <h3 className="font-medium">{clientName}</h3>
            {(() => {
              const own = contacts.sources.find((s) => s.key === "lsa");
              return <p className="mt-1 text-sm">{data.hasLsaCampaign ? <>Campagne Local Services active · <span className="font-semibold">{own?.value === null ? "contacts non mesurés" : `${count(own?.value ?? null)} contact(s) sur 30 jours`}</span><span className="block text-xs text-muted">{own?.detail}</span></> : own?.detail}</p>;
            })()}
          </Panel>
          <Panel className="p-4">
            <h3 className="font-medium">Concurrents dans le bloc Local Services</h3>
            {!lsa.read ? <p className="mt-2 text-sm text-muted">Lecture du bloc Local Services ajoutée aux relevés hebdomadaires des positions : premiers résultats au prochain relevé.</p>
              : lsa.ranking.length ? (
                <>
                  <p className="mt-1 text-xs text-muted">Relevé du {day(lsa.checkedAt)} · présence sur {lsa.rows.length} recherche(s).</p>
                  <ol className="mt-3 space-y-0.5">{lsa.ranking.map((entry, i) => (
                    <Row key={`${entry.name}-${i}`} client={entry.client}><Num n={i + 1} /><Business name={entry.name} rating={entry.rating} reviews={entry.reviews} /><span className="shrink-0 text-xs text-muted">{entry.searches} rech.</span></Row>
                  ))}</ol>
                </>
              ) : <p className="mt-2 text-sm text-muted">Aucun bloc Local Services affiché par Google sur les recherches suivies (relevé du {day(lsa.checkedAt)}).</p>}
          </Panel>
        </div>
      </Section>

      {/* Pages locales du site */}
      <Section id="pages-locales" title="Pages du site par commune" subtitle={localPages ? `Communes des cartes Google Maps (plan du ${day(localPages.planAt)}) comparées aux pages du sitemap (lu le ${day(localPages.sitemapAt)}).` : undefined}>
        {localPages && localPages.rows.length ? <LocalPagesList rows={localPages.rows} /> : <Missing>Pas encore de comparaison : il faut une carte Google Maps relevée et un sitemap lu par le contrôle technique de la semaine.</Missing>}
      </Section>
    </div>
  );
}

const statusText: Record<LocalPageRow["status"], string> = { lost: "à conquérir", reachable: "à portée", won: "gagnée" };
function LocalPagesList({ rows }: { rows: LocalPageRow[] }) {
  const missing = rows.filter((row) => !row.page && row.status !== "won").length;
  return (
    <Panel className="divide-y divide-border" data-local-pages={missing}>
      {rows.map((row) => (
        <div key={row.commune} className="flex flex-col gap-1 p-4 text-sm sm:flex-row sm:items-center sm:justify-between" data-local-page={row.page ? "existe" : "manque"}>
          <div className="min-w-0">
            <p className="font-medium">{row.commune} <span className="ml-1 text-xs text-muted">{statusText[row.status]} · « {row.keyword} » · {row.bestRank ? `au mieux ${row.bestRank}e` : "absent des 20 premiers"}</span></p>
            {row.leader && row.status !== "won" && <p className="text-xs text-muted">1er sur la commune : {row.leader}</p>}
          </div>
          {row.page
            ? <a href={row.page} target="_blank" rel="noreferrer" className="shrink-0 text-xs text-accent hover:underline">Page existante</a>
            : <span className={`shrink-0 text-xs ${row.status === "won" ? "text-muted" : "font-semibold text-warning"}`}>{row.status === "won" ? "Pas de page (déjà dans le top 3)" : `À créer : ${suggestedPath(rows, row.commune, row.keyword)}`}</span>}
        </div>
      ))}
    </Panel>
  );
}

function OrganicList({ entries, clientRank, clientName }: { entries: OrganicEntry[]; clientRank: number | null; clientName: string }) {
  if (!entries.length) return <p className="mt-3 text-xs text-muted">Aucun résultat naturel lu.</p>;
  const shown = entries.slice(0, 10);
  return (
    <ol className="mt-3 space-y-0.5">
      {shown.map((entry) => (
        <Row key={`${entry.rank}-${entry.domain}`} client={entry.client}>
          <Num n={entry.rank} />
          <span className="min-w-0 flex-1 truncate" title={entry.title ?? undefined}>{entry.client ? `${clientName} (${entry.domain})` : entry.domain}</span>
          {entry.directory && <span className="shrink-0 rounded bg-surface-raised px-1.5 py-0.5 text-[10px] text-muted">annuaire</span>}
        </Row>
      ))}
      {(clientRank === null || clientRank > 10) && <Row client><Num n={clientRank} /><span className="flex-1">{clientName}</span><span className="text-xs">{place(clientRank)}</span></Row>}
    </ol>
  );
}
