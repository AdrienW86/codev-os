import type { Metadata } from "next";
import Link from "next/link";
import { Badge, PageHeading, Panel } from "@/components/ui/primitives";
import { requireAdmin } from "@/lib/require-admin";
import { listClients } from "@/lib/clients/data";
import { getSocialRepliesView, type CommentRow } from "@/lib/social-replies/service";
import { categoryLabels } from "@/lib/social-replies/model";
import { publishCommentReplyAction, redraftCommentAction, saveCommentDraftAction, saveSocialReplySettingsAction, skipCommentAction } from "./actions";

export const metadata: Metadata = { title: "Commentaires Facebook et Instagram" };

const button = "rounded-lg px-3 py-2 text-sm font-semibold";
const input = "w-full rounded-lg border border-border bg-surface p-2 text-sm";
const STATUS: Record<string, { label: string; tone: "neutral" | "green" | "amber" }> = {
  to_draft: { label: "Réponse en préparation", tone: "amber" }, draft: { label: "Réponse à valider", tone: "amber" }, publishing: { label: "Publication en cours", tone: "neutral" },
  published: { label: "Réponse publiée", tone: "green" }, replied_elsewhere: { label: "Déjà répondu", tone: "green" }, skipped: { label: "Sans réponse", tone: "neutral" }, failed: { label: "À traiter", tone: "amber" },
};
const when = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" });
const OPEN = new Set(["to_draft", "draft", "failed", "publishing"]);
const postLink = (r: CommentRow) => (r.platform === "facebook" ? `https://www.facebook.com/${r.post_id}` : null);

export default async function CommentsPage({ searchParams }: { searchParams: Promise<{ client?: string; msg?: string; ok?: string; all?: string }> }) {
  await requireAdmin();
  const clients = await listClients();
  const { client, msg, ok, all } = await searchParams;
  const selected = clients.find((c) => c.id === client) ?? null;
  const view = selected ? await getSocialRepliesView(selected.id).catch(() => null) : null;
  const shown = view ? (all === "1" ? view.comments : view.comments.filter((r) => OPEN.has(r.status))) : [];
  const hidden = (id: string) => <><input type="hidden" name="client_id" value={selected?.id ?? ""} /><input type="hidden" name="id" value={id} /></>;

  return <>
    <PageHeading eyebrow="Réputation" title="Commentaires Facebook et Instagram" description="L’agent relève toutes les heures les commentaires laissés sous les posts du client, rédige une réponse dans son ton et publie seul les réponses aux compliments après le délai choisi. Questions, demandes de prix et critiques attendent votre validation." />
    <form className="mb-6 flex flex-wrap items-end gap-3" action="/commentaires">
      <label className="text-sm">Client<br />
        <select name="client" defaultValue={selected?.id ?? ""} className="mt-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
          <option value="">Choisir…</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <button type="submit" className={`${button} border border-border`}>Ouvrir</button>
    </form>
    {msg && <p className={`mb-4 rounded-lg border border-border p-3 text-sm ${ok === "1" ? "text-success" : "text-danger"}`}>{msg}</p>}
    {!selected ? <p className="text-sm text-muted">Choisissez un client.</p> : !view ? <p className="text-sm text-danger">Lecture impossible.</p> : !view.ready ?
      <p className="text-sm text-warning">Migration 20261248000000_social_comment_replies à appliquer.</p> : <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <div className="space-y-4">
        <Panel className="p-4">
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <p><span className="text-lg font-semibold">{view.stats.toValidate}</span><span className="text-muted"> réponse(s) à valider</span></p>
            <p><span className="text-lg font-semibold">{view.stats.published30}</span><span className="text-muted"> réponse(s) publiée(s) sur 30 jours</span></p>
          </div>
          <p className="mt-2 text-xs text-muted">
            {view.stats.accounts ? "" : <>Aucun compte Facebook ou Instagram connecté pour ce client : <Link className="text-accent" href={`/clients/${selected.id}?tab=publications`}>les connecter</Link>. </>}
            {view.settings.lastSyncAt ? `Dernier relevé ${when(view.settings.lastSyncAt)}${view.settings.lastSyncError ? ` (${view.settings.lastSyncError})` : ""}.` : "Aucun relevé pour l’instant."}
            {!view.settings.enabled && " Agent désactivé pour ce client."}
            {!view.ai && " IA non configurée : aucune réponse ne peut être rédigée."}
            {" "}<Link className="text-accent" href={`/lancer?agent=social-comments&client=${selected.id}`}>Relever maintenant</Link>
          </p>
        </Panel>
        <div className="flex gap-3 text-sm">
          <Link href={`/commentaires?client=${selected.id}`} className={all === "1" ? "text-muted" : "font-semibold"}>À traiter</Link>
          <Link href={`/commentaires?client=${selected.id}&all=1`} className={all === "1" ? "font-semibold" : "text-muted"}>Tous les commentaires</Link>
        </div>
        {shown.length === 0 && <p className="text-sm text-muted">{all === "1" ? "Aucun commentaire relevé." : "Aucun commentaire à traiter."}</p>}
        {shown.map((r) => {
          const editable = ["draft", "failed", "to_draft", "skipped"].includes(r.status);
          const sensitive = r.category === "criticism" || r.category === "request";
          const link = postLink(r);
          return <Panel key={r.id} className={`p-4 ${sensitive && OPEN.has(r.status) ? "ring-1 ring-danger/40" : ""}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-semibold">{r.platform === "facebook" ? "Facebook" : "Instagram"} <span className="font-normal">{r.author ?? "Internaute"}</span></p>
                <p className="text-xs text-muted">{when(r.comment_created_at)}{r.category ? ` · ${categoryLabels[r.category]}` : ""}{link ? <> · <a className="text-accent" href={link} target="_blank" rel="noreferrer">voir le post</a></> : ""}</p>
              </div>
              <Badge tone={STATUS[r.status]?.tone ?? "neutral"}>{STATUS[r.status]?.label ?? r.status}</Badge>
            </div>
            <p className="mt-2 whitespace-pre-line text-sm">{r.comment ?? <span className="text-muted">Commentaire sans texte (photo, emoji ou texte effacé).</span>}</p>
            {r.status === "published" && r.published_reply && <div className="mt-3 rounded-lg bg-surface-raised p-3 text-sm"><p className="mb-1 text-xs text-muted">Réponse publiée {r.published_at ? when(r.published_at) : ""}{r.published_by === "auto" ? " (règle des compliments)" : ""}</p><p className="whitespace-pre-line">{r.published_reply}</p></div>}
            {r.last_error && (OPEN.has(r.status) || r.status === "skipped") && <p className="mt-2 text-xs text-warning">{r.last_error}</p>}
            {r.status === "to_draft" && <p className="mt-2 text-xs text-muted">L’agent rédige la réponse au prochain passage (quelques minutes).</p>}
            {editable && r.status !== "to_draft" && <form className="mt-3 space-y-2">
              {hidden(r.id)}
              <textarea name="reply" rows={3} defaultValue={r.draft ?? ""} placeholder="Votre réponse" maxLength={1000} className={input} />
              {r.status === "draft" && <p className="text-xs text-muted">{r.draft_score !== null ? `Note de naturel ${r.draft_score}/100` : ""}{r.auto_publish_at ? ` · publication automatique prévue ${when(r.auto_publish_at)} (modifiez ou ignorez pour l’arrêter)` : " · attend votre validation"}</p>}
              <div className="flex flex-wrap gap-2">
                <button formAction={publishCommentReplyAction} className={`${button} bg-accent-strong text-accent-foreground`}>Publier la réponse</button>
                <button formAction={saveCommentDraftAction} className={`${button} border border-border`}>Enregistrer</button>
                <button formAction={redraftCommentAction} className={`${button} border border-border`}>{r.draft ? "Refaire la réponse" : "Rédiger une réponse"}</button>
                {r.status !== "skipped" && <button formAction={skipCommentAction} className={`${button} border border-border`}>Ne pas répondre</button>}
              </div>
            </form>}
          </Panel>;
        })}
      </div>
      <div className="space-y-4">
        <Panel className="p-4"><div id="reglages" />
          <h2 className="font-semibold">Réglages pour {selected.name}</h2>
          <form action={saveSocialReplySettingsAction} className="mt-3 space-y-3 text-sm"><input type="hidden" name="client_id" value={selected.id} />
            <label className="flex gap-2"><input type="checkbox" name="enabled" defaultChecked={view.settings.enabled} />Agent actif pour ce client</label>
            <label className="flex gap-2"><input type="checkbox" name="auto_publish" defaultChecked={view.settings.autoPublish} />Publier seul les réponses aux compliments et remerciements</label>
            <label className="block">Délai de relecture avant publication automatique (heures)<input name="auto_publish_delay_hours" type="number" min={1} max={72} defaultValue={view.settings.autoPublishDelayHours} className={`${input} mt-1`} /></label>
            <p className="text-xs text-muted">Une question, une demande de devis ou de prix, une critique ou un commentaire hors sujet n’est jamais publié automatiquement. Rien n’est masqué ni supprimé.</p>
            <label className="block">Ton des réponses<textarea name="tone_notes" rows={3} maxLength={1000} defaultValue={view.settings.toneNotes} placeholder="Ex. chaleureux, tutoiement, un emoji au plus" className={`${input} mt-1`} /></label>
            <p className="text-xs text-muted">Les consignes de communication et les faits confirmés de la fiche client sont aussi utilisés.</p>
            <label className="block">Signature<input name="signature" maxLength={120} defaultValue={view.settings.signature} placeholder="Ex. Monica" className={`${input} mt-1`} /></label>
            <button className={`${button} border border-border`}>Enregistrer les réglages</button>
          </form>
        </Panel>
        <Panel className="p-4 text-xs text-muted">
          <h2 className="mb-1 text-sm font-semibold text-foreground">Droit de répondre chez Meta</h2>
          Pour publier, la connexion Meta du client doit inclure les droits « pages_manage_engagement » (Facebook) et « instagram_manage_comments » (Instagram). Si une réponse est refusée pour un droit manquant, reconnectez Facebook et Instagram depuis la fiche client.
        </Panel>
      </div>
    </div>}
  </>;
}
