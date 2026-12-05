"use client";

import { useMemo, useState } from "react";
import type { AcquisitionMessage, AcquisitionSendBatch, AcquisitionWorkspace } from "@/lib/acquisition/model";
import type { ProspectingStats } from "@/lib/acquisition/stats";
import { auditOutreachDraft } from "@/lib/acquisition/outreach";
import { INBOX_FOLDERS, folderOf, rowDate, statusOf, type InboxFolder, type InboxStatus } from "@/lib/acquisition/inbox";
import { PERIOD_DAYS, PREPARE_AFTER_DAYS, REVIEW_DAYS, WARMUP_TIERS, addDays, localDate, planPeriod } from "@/lib/acquisition/monthly-plan";
import { autopilotAction, cancelMessageAction, inboxSelectionAction, saveSendingSettingsAction, updateDraftAction } from "@/app/(cockpit)/acquisition/actions";

const input = "mt-1 w-full rounded-lg border border-border bg-surface-raised p-2 text-sm";
const button = "rounded-lg px-3 py-2 text-sm font-semibold";
const PAGE = 25;
const fullDate = (value: string | null | undefined) => value ? new Date(value).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" }) : "";
const shortDate = (value: string | null | undefined) => value ? new Date(value).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "short" }) : "";
const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("fr-FR", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const TONES: Record<InboxStatus["tone"], string> = {
  muted: "bg-surface-raised text-muted", accent: "bg-accent/10 text-accent", success: "bg-success/10 text-success", warning: "bg-warning/10 text-warning", danger: "bg-danger/10 text-danger",
};

// Onglet E-mails : plan d'envoi du mois (paliers de préchauffage), cycle automatique, puis boîte d'envoi façon
// messagerie (dossiers, statuts, cases à cocher pour valider ou exclure, lecture d'un message au clic).
export function EmailsPanel({ workspace, messages, companyOf, senderReady, sendingReady, stats, batches, warmupStartedAt }: {
  workspace: AcquisitionWorkspace; messages: AcquisitionMessage[]; companyOf: Map<string, string>; senderReady: boolean; sendingReady: boolean; stats?: ProspectingStats | null;
  /** Lots mensuels de cet espace (null : migration 20261240000000 non appliquée). */
  batches: AcquisitionSendBatch[] | null; warmupStartedAt?: string | null;
}) {
  const [folder, setFolder] = useState<InboxFolder>("review");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);

  const rows = useMemo(() => messages.map((m) => ({ m, company: companyOf.get(m.prospect_id) ?? "", folder: folderOf(m, companyOf.get(m.prospect_id)) })), [messages, companyOf]);
  const counts = useMemo(() => Object.fromEntries(INBOX_FOLDERS.map((f) => [f.id, rows.filter((r) => r.folder === f.id).length])) as Record<InboxFolder, number>, [rows]);
  const visible = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("fr");
    const list = rows.filter((r) => r.folder === folder && (!q || `${r.company} ${r.m.recipient_email} ${r.m.subject}`.toLocaleLowerCase("fr").includes(q)));
    // Prochains envois d'abord pour ce qui reste à partir ; plus récents d'abord pour l'historique.
    const upcoming = folder === "review" || folder === "fix" || folder === "scheduled";
    return list.sort((a, b) => { const da = rowDate(a.m) ?? "", dbb = rowDate(b.m) ?? ""; return upcoming ? da.localeCompare(dbb) : dbb.localeCompare(da); });
  }, [rows, folder, query]);
  const pages = Math.max(1, Math.ceil(visible.length / PAGE));
  const current = Math.min(page, pages - 1);
  const pageRows = visible.slice(current * PAGE, current * PAGE + PAGE);
  const selectable = (m: AcquisitionMessage) => m.state === "draft" || m.state === "approved";
  const pageSelectable = pageRows.filter((r) => selectable(r.m)).map((r) => r.m.id);
  const allOnPage = pageSelectable.length > 0 && pageSelectable.every((id) => selected.has(id));
  const toggle = (id: string) => setSelected((s) => { const next = new Set(s); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const changeFolder = (f: InboxFolder) => { setFolder(f); setSelected(new Set()); setPage(0); setOpen(null); };
  const selectedDrafts = [...selected].filter((id) => messages.find((m) => m.id === id)?.state === "draft").length;

  const active = workspace.sending_enabled && !workspace.emergency_stop;
  const planReady = batches !== null;
  const autopilot = Boolean(workspace.autopilot_enabled);
  const today = localDate(new Date(), workspace.timezone);
  const live = (batches ?? []).filter((b) => b.status !== "cancelled" && b.period_end >= today).sort((a, b) => a.period_start.localeCompare(b.period_start));
  const pending = live.find((b) => b.status === "pending_review");
  const shown = live[0];

  return <div className="space-y-4 text-sm">
    {/* 1. Cycle automatique et état des envois */}
    <section className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Envoi automatique du mois : <span className={autopilot ? "text-success" : "text-muted"}>{autopilot ? "activé" : "désactivé"}</span></h3>
        <span className="text-xs text-muted">Envois réels : <strong className={active ? "text-success" : "text-warning"}>{active ? "actifs" : "arrêtés"}</strong>{active ? ` · plafond ${workspace.daily_send_limit}/jour` : ""}</span>
      </div>
      {!planReady ? <p className="mt-2 text-warning">Migration 20261240000000_acquisition_monthly_plan à appliquer pour le plan mensuel.</p> : <>
        <p className="mt-1 text-xs text-muted">Chaque période couvre {PERIOD_DAYS} jours. Au {PREPARE_AFTER_DAYS}e jour, la période suivante est préparée. Vous avez {REVIEW_DAYS} jours pour cocher ce que vous validez ou exclure ce qui ne doit pas partir ; sans réponse, les e-mails propres sont validés automatiquement. Les textes génériques ou en défaut au contrôle qualité attendent toujours une correction.</p>
        {pending && <p className="mt-2 rounded-lg bg-accent/10 p-2 text-xs"><strong>Lot du {shortDate(pending.period_start)} au {shortDate(pending.period_end)}</strong> : {pending.planned_count} e-mail(s). Validation automatique le <strong>{fullDate(pending.auto_approve_at)}</strong> si vous ne faites rien.</p>}
        {autopilot
          ? <form action={autopilotAction} className="mt-2"><input type="hidden" name="workspace_id" value={workspace.id} /><input type="hidden" name="mode" value="disable" />
            <button className={`${button} border border-border`}>Couper le cycle automatique</button></form>
          : <form action={autopilotAction} className="mt-2 flex flex-wrap items-center gap-3"><input type="hidden" name="workspace_id" value={workspace.id} /><input type="hidden" name="mode" value="enable" />
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" name="confirm" required /> J&apos;accepte que les e-mails non exclus partent sans action de ma part {REVIEW_DAYS} jours après chaque préparation.</label>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" name="follow_up" defaultChecked /> Une seule relance à J+5 ouvrés sans réponse</label>
            <button className={`${button} bg-accent-strong text-accent-foreground`}>Activer et planifier 30 jours</button>
          </form>}
      </>}
      {workspace.send_paused_reason && <p className="mt-2 text-danger">Arrêt automatique le {fullDate(workspace.send_paused_at)} : {workspace.send_paused_reason}. Vérifiez la liste et le domaine avant de relancer.</p>}
      {!sendingReady ? <p className="mt-2 text-warning">Migration 20261220000000_acquisition_sending à appliquer.</p> : active
        ? <form action={saveSendingSettingsAction} className="mt-2"><input type="hidden" name="workspace_id" value={workspace.id} /><input type="hidden" name="mode" value="stop" />
          <input type="hidden" name="daily_limit" value={workspace.daily_send_limit} />
          <button className={`${button} border border-danger text-danger`}>Arrêter tous les envois maintenant</button></form>
        : <details className="mt-2"><summary className="cursor-pointer text-xs text-accent">Activer les envois réels (expéditeur vérifié requis)</summary>
          <form action={saveSendingSettingsAction} className="mt-2 flex flex-wrap items-end gap-3"><input type="hidden" name="workspace_id" value={workspace.id} /><input type="hidden" name="mode" value="enable" />
            <label className="text-xs">Plafond par jour<input name="daily_limit" type="number" min={1} max={50} defaultValue={workspace.daily_send_limit || 50} className="mt-1 block w-24 rounded-lg border border-border bg-surface-raised px-2 py-1.5 text-sm" /></label>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" name="confirm" required /> Je confirme l&apos;envoi réel des e-mails validés depuis le domaine dédié.</label>
            <button disabled={!senderReady} className={`${button} bg-accent-strong text-accent-foreground disabled:opacity-50`}>Activer les envois</button>
            {!senderReady && <span className="text-xs text-warning">Expéditeur à vérifier d&apos;abord (onglet Expéditeur).</span>}
          </form></details>}
    </section>

    {/* 2. Calendrier de la période (paliers recommandés) */}
    {shown && <PlanCalendar batch={shown} messages={messages} workspace={workspace} warmupStartedAt={warmupStartedAt ?? null} />}

    {stats && stats.sent > 0 && <p className="text-xs text-muted">90 jours : {stats.firstContacts} premiers contacts, {stats.followUps} relances, {stats.replies} réponse(s){stats.replyRate !== null ? ` (${stats.replyRate} %)` : ""}, {stats.stops} désinscription(s), {stats.hardBounces} rebond(s){stats.bounceRate !== null ? ` (${stats.bounceRate} %)` : ""}, {stats.complaints} plainte(s).</p>}

    {/* 3. Boîte d'envoi */}
    <section className="overflow-hidden rounded-lg border border-border">
      <div className="flex gap-1 overflow-x-auto border-b border-border p-2" role="tablist" aria-label="Dossiers">
        {INBOX_FOLDERS.map((f) => <button key={f.id} type="button" role="tab" aria-selected={folder === f.id} onClick={() => changeFolder(f.id)}
          className={`shrink-0 rounded-lg px-3 py-1.5 text-xs ${folder === f.id ? "bg-accent/15 font-semibold text-foreground" : "text-muted hover:bg-surface-raised"}`}>
          {f.label} <span className="text-muted">{counts[f.id]}</span></button>)}
      </div>
      <form action={inboxSelectionAction}>
        <input type="hidden" name="workspace_id" value={workspace.id} />
        {[...selected].map((id) => <input key={id} type="hidden" name="ids" value={id} />)}
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <input type="checkbox" aria-label="Tout cocher sur cette page" checked={allOnPage} disabled={!pageSelectable.length}
            onChange={() => setSelected((s) => { const next = new Set(s); for (const id of pageSelectable) { if (allOnPage) next.delete(id); else next.add(id); } return next; })} />
          {selected.size > 0
            ? <>
              <span className="text-xs text-muted">{selected.size} coché(s)</span>
              {selectedDrafts > 0 && <button name="intent" value="validate" className={`${button} bg-accent-strong py-1.5 text-xs text-accent-foreground`}>Valider ({selectedDrafts})</button>}
              <button name="intent" value="exclude" className={`${button} border border-border py-1.5 text-xs`}>Exclure</button>
            </>
            : <span className="text-xs text-muted">{folder === "review" && !autopilot ? "Cochez puis validez : chaque e-mail validé part au prochain créneau, au rythme des paliers." : INBOX_FOLDERS.find((f) => f.id === folder)?.hint}</span>}
          <label htmlFor="inbox-search" className="sr-only">Rechercher</label>
          <input id="inbox-search" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} placeholder="Rechercher" className="ml-auto w-full rounded-lg border border-border bg-surface-raised px-2 py-1 text-xs sm:w-48" />
        </div>
      </form>
      {pageRows.length === 0 ? <p className="p-6 text-center text-muted">{messages.length ? "Aucun e-mail dans ce dossier." : "Aucun e-mail. Transmettez une liste depuis l'onglet Prospects, ou activez le cycle automatique."}</p>
        : <ul className="divide-y divide-border">{pageRows.map(({ m, company }) => {
          const status = statusOf(m, company), isOpen = open === m.id;
          return <li key={m.id} className={isOpen ? "bg-surface-raised/50" : ""}>
            <div className="flex items-center gap-2 px-3 py-2">
              {selectable(m) ? <input type="checkbox" checked={selected.has(m.id)} onChange={() => toggle(m.id)} aria-label={`Cocher ${company || m.recipient_email}`} /> : <span className="w-[13px]" />}
              <button type="button" onClick={() => setOpen(isOpen ? null : m.id)} className="grid min-w-0 flex-1 grid-cols-1 gap-x-3 text-left sm:grid-cols-[11rem_1fr_auto]">
                <span className="truncate font-medium">{company || m.recipient_email}</span>
                <span className="truncate text-muted"><span className="text-foreground">{m.subject}</span>{m.step === 2 ? " (relance)" : ""} — {m.body_text.slice(0, 120)}</span>
                <span className="flex items-center gap-2 text-xs">
                  <span className={`rounded-full px-2 py-0.5 ${TONES[status.tone]}`}>{status.label}</span>
                  <span className="whitespace-nowrap text-muted">{shortDate(rowDate(m))}</span>
                </span>
              </button>
            </div>
            {isOpen && <div className="px-3 pb-3 sm:pl-9">
              <p className="text-xs text-muted">À : {m.recipient_email} · {status.label}
                {m.sent_at ? ` le ${fullDate(m.sent_at)}` : m.scheduled_for ? ` · prévu le ${fullDate(m.scheduled_for)}` : ""}
                {m.state === "approved" && !m.scheduled_for && m.step === 2 ? " · 5 jours ouvrés après le premier message" : ""}
                {m.last_error && m.state !== "sent" ? ` · ${m.last_error}` : ""}</p>
              {editing === m.id && m.state === "draft"
                ? <form action={updateDraftAction} className="mt-2 space-y-2"><input type="hidden" name="workspace_id" value={workspace.id} /><input type="hidden" name="id" value={m.id} />
                  <label className="block text-xs">Objet<input name="subject" defaultValue={m.subject} maxLength={200} className={input} /></label>
                  <label className="block text-xs">Texte<textarea name="body" defaultValue={m.body_text} rows={10} className={input} /></label>
                  <div className="flex gap-2"><button className={`${button} border border-border`}>Enregistrer</button><button type="button" onClick={() => setEditing(null)} className="text-xs text-muted">Annuler</button></div>
                </form>
                : <p className="mt-2 whitespace-pre-wrap">{m.body_text}</p>}
              {m.reply_excerpt && <blockquote className="mt-2 whitespace-pre-wrap rounded-lg border-l-4 border-accent bg-surface-raised p-2 text-xs"><span className="font-semibold">{m.reply_kind === "stop" ? "Demande d'arrêt (adresse exclue)" : "Réponse reçue"} :</span>{"\n"}{m.reply_excerpt}</blockquote>}
              {(m.facts?.length ?? 0) > 0 && <ul className="mt-2 text-xs text-muted">{m.facts!.map((f, i) => <li key={i}>Fait utilisé : {f.statement} (<a className="text-accent hover:underline" href={f.sourceUrl} target="_blank" rel="noopener noreferrer">source</a>)</li>)}</ul>}
              {m.state === "draft" && <DraftQuality subject={m.subject} body={m.body_text} company={company} />}
              {selectable(m) && <div className="mt-2 flex gap-3 text-xs">
                {m.state === "draft" && editing !== m.id && <button type="button" onClick={() => setEditing(m.id)} className="text-accent hover:underline">Corriger</button>}
                <form action={cancelMessageAction}><input type="hidden" name="workspace_id" value={workspace.id} /><input type="hidden" name="id" value={m.id} /><button className="text-muted hover:underline">Annuler ce message</button></form>
              </div>}
            </div>}
          </li>;
        })}</ul>}
      {pages > 1 && <div className="flex items-center justify-between border-t border-border px-3 py-2 text-xs">
        <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="text-accent disabled:text-muted">Précédent</button>
        <span className="text-muted">{current * PAGE + 1}–{Math.min(visible.length, (current + 1) * PAGE)} sur {visible.length}</span>
        <button type="button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="text-accent disabled:text-muted">Suivant</button>
      </div>}
    </section>
  </div>;
}

/** Calendrier de la période : e-mails prévus par jour face au palier recommandé. */
function PlanCalendar({ batch, messages, workspace, warmupStartedAt }: { batch: AcquisitionSendBatch; messages: AcquisitionMessage[]; workspace: AcquisitionWorkspace; warmupStartedAt: string | null }) {
  const plan = planPeriod({ start: batch.period_start, workspaceLimit: workspace.daily_send_limit, warmupStart: warmupStartedAt ? localDate(new Date(warmupStartedAt), workspace.timezone) : null, followUp: batch.follow_up });
  const perDay = new Map<string, number>();
  for (const m of messages) {
    if (!m.scheduled_for || !["draft", "approved", "queued", "sending", "sent"].includes(m.state)) continue;
    const day = localDate(new Date(m.sent_at ?? m.scheduled_for), workspace.timezone);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  const max = Math.max(1, ...plan.map((d) => d.cap));
  return <section className="rounded-lg border border-border p-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="font-medium">Plan du {dayLabel(batch.period_start)} au {dayLabel(batch.period_end)}</h3>
      <span className="text-xs text-muted">Prochaine préparation le {dayLabel(addDays(batch.period_start, PREPARE_AFTER_DAYS))}</span>
    </div>
    <p className="mt-1 text-xs text-muted">Paliers recommandés : {WARMUP_TIERS.map((t) => `${t.label.toLowerCase()} ${t.perDay}/jour`).join(", ")} (relances comprises), du lundi au vendredi en heures de bureau.</p>
    <div className="mt-3 overflow-x-auto"><div className="flex min-w-max items-end gap-1" role="list" aria-label="E-mails prévus par jour">
      {plan.map((d) => {
        const count = perDay.get(d.date) ?? 0;
        return <div key={d.date} role="listitem" className="flex w-7 flex-col items-center gap-1" title={`${dayLabel(d.date)} : ${count} prévu(s), palier ${d.cap}`}>
          <span className="text-[10px] text-muted">{d.business ? count : ""}</span>
          <div className="relative h-16 w-4 overflow-hidden rounded bg-surface-raised">
            {d.business && <div className="absolute inset-x-0 bottom-0 bg-border" style={{ height: `${(d.cap / max) * 100}%` }} />}
            <div className="absolute inset-x-0 bottom-0 bg-accent" style={{ height: `${(Math.min(count, max) / max) * 100}%` }} />
          </div>
          <span className={`text-[10px] ${d.business ? "text-muted" : "text-border"}`}>{Number(d.date.slice(8))}</span>
        </div>;
      })}
    </div></div>
  </section>;
}

/** Contrôle qualité d'un brouillon (délivrabilité et efficacité) affiché avant validation. */
export function DraftQuality({ subject, body, company }: { subject: string; body: string; company?: string }) {
  const audit = auditOutreachDraft({ subject, body }, company);
  const tone = audit.score >= 80 ? "text-success" : audit.score >= 60 ? "text-warning" : "text-danger";
  return <div className="mt-2 rounded-lg border border-border p-2 text-xs">
    <p><span className={`font-semibold ${tone}`}>Qualité {audit.score}/100</span> <span className="text-muted">· {audit.words} mots</span></p>
    {audit.issues.length > 0 && <ul className="mt-1 space-y-0.5">{audit.issues.map((i) => <li key={i.code} className={i.level === "warning" ? "text-warning" : "text-muted"}>{i.message}</li>)}</ul>}
  </div>;
}
