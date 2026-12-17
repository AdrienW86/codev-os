import type { Metadata } from "next";
import Link from "next/link";
import { PageHeading, Panel } from "@/components/ui/primitives";
import { requireAdmin } from "@/lib/require-admin";
import { listClients } from "@/lib/clients/data";
import { getRequestEvents, getSignaturesView, fieldsOf, type RequestRow, type SignaturesView } from "@/lib/signatures/service";
import { STATUS_LABELS, renderDocument, settingsValues, missingFields, fieldKey, type FieldDef } from "@/lib/signatures/model";
import { archiveTemplateAction, cancelRequestAction, saveDraftAction, saveSignatureSettingsAction, saveTemplateAction, sendRequestAction } from "./actions";
import type { Client } from "@/lib/clients/types";

export const metadata: Metadata = { title: "Documents à signer" };

const button = "rounded-lg px-3 py-2 text-sm font-semibold";
const input = "w-full rounded-lg border border-border bg-surface p-2 text-sm";
const when = (value: string | null) => (value ? new Date(value).toLocaleString("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }) : "—");
const tone = (status: RequestRow["status"]) => status === "signed" ? "text-success" : status === "sent" ? "text-warning" : status === "draft" ? "text-accent" : "text-muted";
const EVENT_LABELS: Record<string, string> = {
  created: "Préparé", sent: "Envoyé", opened: "Ouvert par le signataire", fields_completed: "Informations complétées", code_sent: "Code envoyé", code_failed: "Code erroné",
  signed: "Signé", reminder: "Relance", declined: "Refusé", expired: "Expiré", cancelled: "Annulé", copy_sent: "Copie PDF envoyée", copy_failed: "Copie PDF en échec",
};

export default async function SignaturesPage({ searchParams }: { searchParams: Promise<{ msg?: string; ok?: string; new?: string; client?: string; edit?: string; template?: string }> }) {
  await requireAdmin();
  const params = await searchParams;
  const [clients, view] = await Promise.all([listClients(), getSignaturesView().catch(() => null)]);
  const editing = view?.requests.find((r) => r.id === params.edit) ?? null;
  const events = editing ? await getRequestEvents(editing.id).catch(() => []) : [];
  const creating = !editing && params.new ? view?.templates.find((t) => t.ref === params.new) ?? null : null;
  const creatingClient = clients.find((c) => c.id === params.client) ?? null;
  const editTemplate = view?.customTemplates.find((t) => t.id === params.template) ?? null;

  return <>
    <PageHeading eyebrow="Agent Documents à signer" title="Documents à signer" description="Mandats, contrats et autorisations préparés depuis un modèle, envoyés au client pour signature électronique (code par e-mail), relancés automatiquement, et rendus en PDF avec certificat de signature." />
    {params.msg && <p role="status" className={`mb-4 rounded-lg border border-border p-3 text-sm ${params.ok === "1" ? "text-success" : "text-danger"}`}>{params.msg}</p>}
    {!view ? <p className="text-sm text-danger">Lecture impossible.</p> : !view.ready ? <p className="text-sm text-warning">Migration 20261245000000_signature_documents à appliquer.</p> :
      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="min-w-0 space-y-4">
          <Warnings view={view} />
          <Panel className="p-4">
            <h2 className="font-semibold">Nouveau document</h2>
            <form action="/signatures" className="mt-3 flex flex-wrap items-end gap-3 text-sm">
              <label>Modèle<br /><select name="new" defaultValue={creating?.ref ?? ""} className="mt-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm" required>
                <option value="">Choisir…</option>
                {view.templates.map((t) => <option key={t.ref} value={t.ref}>{t.title}{t.builtin ? "" : " (personnalisé)"}</option>)}
              </select></label>
              <label>Client<br /><select name="client" defaultValue={creatingClient?.id ?? ""} className="mt-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
                <option value="">Aucun (prospect)</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select></label>
              <button className={`${button} border border-border`}>Préparer</button>
            </form>
          </Panel>
          {creating && <DocumentEditor view={view} body={creating.body} templateRef={creating.ref} title={creating.title} client={creatingClient} clients={clients} />}
          {editing && <DocumentEditor view={view} body={editing.body} templateRef={editing.template_ref} title={editing.title} request={editing} client={clients.find((c) => c.id === editing.client_id) ?? null} clients={clients} events={events} />}
          <Panel className="p-4">
            <h2 id="documents" className="font-semibold">Documents</h2>
            {view.requests.length === 0 ? <p className="mt-2 text-sm text-muted">Aucun document pour l’instant.</p> :
              <ul className="mt-3 divide-y divide-border text-sm">
                {view.requests.map((r) => <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <Link href={`/signatures?edit=${r.id}#document`} className="font-medium hover:underline">{r.title}</Link>
                    <p className="text-xs text-muted">{clients.find((c) => c.id === r.client_id)?.name ?? "Sans client"} · {r.signer_name} ({r.signer_email}) · créé {when(r.created_at)}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={`text-xs font-semibold ${tone(r.status)}`}>{STATUS_LABELS[r.status]}{r.status === "signed" ? ` le ${when(r.signed_at)}` : r.status === "sent" ? ` · ${r.opened_at ? "ouvert" : "non ouvert"} · ${r.reminders_sent} relance(s)` : ""}</span>
                    {r.status === "signed" && <a href={`/api/signatures/${r.id}/pdf`} className="text-xs font-semibold text-accent hover:underline">PDF signé</a>}
                  </div>
                </li>)}
              </ul>}
          </Panel>
        </div>
        <div className="min-w-0 space-y-4">
          <SettingsPanel view={view} />
          <TemplatesPanel view={view} editTemplate={editTemplate} />
        </div>
      </div>}
  </>;
}

function Warnings({ view }: { view: SignaturesView }) {
  const identity = settingsValues(view.settings);
  const missing = ["agence_nom", "agence_siret", "agence_adresse", "agence_representant"].filter((k) => !identity[k]);
  return <>
    {!view.sending.enabled && <p className="text-xs text-warning">{view.sending.reason}</p>}
    {!view.linkBase && <p className="text-xs text-warning">Adresse publique de l’application (PUBLICATIONS_OAUTH_BASE_URL) absente : les liens de signature ne peuvent pas être créés.</p>}
    {missing.length > 0 && <p className="text-xs text-warning">Identité de l’agence incomplète dans les réglages ({missing.length} champ(s)) : les modèles fournis ne peuvent pas être envoyés sans elle.</p>}
  </>;
}

function DocumentEditor({ view, body, templateRef, title, request, client, clients, events = [] }: { view: SignaturesView; body: string; templateRef: string; title: string; request?: RequestRow; client: Client | null; clients: Client[]; events?: { kind: string; at: string; ip: string | null }[] }) {
  const fields = fieldsOf(body);
  const draft = !request || request.status === "draft";
  // Pré-remplissage depuis la fiche client (modifiable) : raison sociale et e-mail du signataire.
  const prefill: Record<string, string> = request ? request.field_values : client ? Object.fromEntries(fields.filter((f) => /raison_sociale/.test(f.key) && f.by === "signer").map((f) => [f.key, client.company_name || client.name])) : {};
  const values = { ...settingsValues(view.settings), ...prefill };
  const preview = renderDocument(body, fields, request && !draft ? request.field_values : values);
  const toFill = missingFields(fields, values).filter((f) => f.by !== "signer");
  return <Panel className="p-4">
    <h2 id="document" className="font-semibold">{request ? `${request.title} · ${STATUS_LABELS[request.status]}` : `Nouveau : ${title}`}</h2>
    {draft ? <form action={saveDraftAction} className="mt-3 space-y-3 text-sm">
      <input type="hidden" name="id" value={request?.id ?? ""} /><input type="hidden" name="template_ref" value={templateRef} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">Titre du document<input name="title" defaultValue={request?.title ?? title} maxLength={160} className={`${input} mt-1`} /></label>
        <label className="block">Client<select name="client_id" defaultValue={request?.client_id ?? client?.id ?? ""} className={`${input} mt-1`}><option value="">Aucun</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="block">Nom du signataire<input name="signer_name" required defaultValue={request?.signer_name ?? ""} maxLength={120} className={`${input} mt-1`} /></label>
        <label className="block">E-mail du signataire<input name="signer_email" type="email" required defaultValue={request?.signer_email ?? client?.email ?? ""} className={`${input} mt-1`} /></label>
      </div>
      <FieldInputs title="Champs remplis par l’agence (engagements : non modifiables par le client)" fields={fields.filter((f) => f.by === "agency")} values={values} />
      <details><summary className="cursor-pointer font-medium">Identité du signataire (il la complète lui-même ; pré-remplir est facultatif)</summary>
        <FieldInputs title="" fields={fields.filter((f) => f.by === "signer")} values={values} />
      </details>
      <label className="block">Message d’accompagnement (facultatif)<textarea name="message" rows={3} maxLength={2000} defaultValue={request?.message ?? ""} className={`${input} mt-1`} /></label>
      <button className={`${button} bg-accent-strong text-accent-foreground`}>Enregistrer le brouillon</button>
    </form> : <p className="mt-2 text-sm text-muted">Envoyé à {request.signer_name} ({request.signer_email}) le {when(request.sent_at)} · expire le {when(request.expires_at)}{request.declined_reason ? ` · motif du refus : ${request.declined_reason}` : ""}</p>}
    {request && draft && <div className="mt-4 flex flex-wrap gap-2">
      <form action={sendRequestAction}><input type="hidden" name="id" value={request.id} /><button disabled={toFill.length > 0 || !view.sending.enabled || !view.linkBase} className={`${button} bg-accent-strong text-accent-foreground disabled:opacity-50`}>Envoyer pour signature</button></form>
      <form action={cancelRequestAction}><input type="hidden" name="id" value={request.id} /><button className={`${button} border border-border`}>Abandonner</button></form>
      {toFill.length > 0 && <p className="text-xs text-warning">À compléter avant l’envoi : {toFill.map((f) => f.label).join(", ")}.</p>}
    </div>}
    {request?.status === "sent" && <form action={cancelRequestAction} className="mt-3"><input type="hidden" name="id" value={request.id} /><button className={`${button} border border-border`}>Annuler l’envoi (le lien ne fonctionnera plus)</button></form>}
    {request?.status === "signed" && <p className="mt-3 text-sm"><a href={`/api/signatures/${request.id}/pdf`} className="font-semibold text-accent hover:underline">Télécharger le PDF signé</a> <span className="text-xs text-muted">· empreinte {request.document_sha256?.slice(0, 16)}…</span></p>}
    <h3 className="mt-5 text-sm font-semibold">{request?.status === "signed" ? "Texte signé" : "Aperçu"}</h3>
    <pre className="mt-2 max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-surface-raised p-3 font-sans text-xs leading-relaxed">{preview}</pre>
    {events.length > 0 && <><h3 className="mt-4 text-sm font-semibold">Journal de preuve</h3>
      <ul className="mt-1 text-xs text-muted">{events.map((e, i) => <li key={i}>{when(e.at)} · {EVENT_LABELS[e.kind] ?? e.kind}{e.ip ? ` · IP ${e.ip}` : ""}</li>)}</ul></>}
  </Panel>;
}

function FieldInputs({ title, fields, values, required = false }: { title: string; fields: FieldDef[]; values: Record<string, string>; required?: boolean }) {
  if (!fields.length) return null;
  return <fieldset className="space-y-2">
    {title && <legend className="font-medium">{title}</legend>}
    {fields.map((f) => <label key={f.key} className="block">{f.label}
      {f.kind === "yesno"
        ? <select name={`f_${f.key}`} required={required} defaultValue={values[f.key] ?? ""} className={`${input} mt-1`}><option value="">Choisir…</option><option value="oui">Oui</option><option value="non">Non</option></select>
        : <input name={`f_${f.key}`} type={f.kind === "date" ? "date" : f.kind === "email" ? "email" : "text"} required={required} maxLength={600} defaultValue={values[f.key] ?? ""} className={`${input} mt-1`} />}
    </label>)}
  </fieldset>;
}

function SettingsPanel({ view }: { view: SignaturesView }) {
  const s = view.settings;
  return <Panel className="p-4">
    <h2 id="reglages" className="font-semibold">Réglages</h2>
    <form action={saveSignatureSettingsAction} className="mt-3 space-y-2 text-sm">
      <p className="text-xs text-muted">Identité légale de l’agence, reprise telle quelle dans les documents. Rien n’est deviné.</p>
      <label className="block">Raison sociale<input name="agency_name" defaultValue={s?.agency_name ?? ""} className={`${input} mt-1`} /></label>
      <label className="block">Forme juridique<input name="agency_legal_form" placeholder="ex. SASU au capital de 1 000 €" defaultValue={s?.agency_legal_form ?? ""} className={`${input} mt-1`} /></label>
      <label className="block">SIRET<input name="agency_siret" inputMode="numeric" defaultValue={s?.agency_siret ?? ""} className={`${input} mt-1`} /></label>
      <label className="block">Adresse du siège<input name="agency_address" defaultValue={s?.agency_address ?? ""} className={`${input} mt-1`} /></label>
      <label className="block">Représentant (nom et qualité)<input name="agency_representative" placeholder="ex. Prénom Nom, président" defaultValue={s?.agency_representative ?? ""} className={`${input} mt-1`} /></label>
      <p className="pt-2 text-xs text-muted">Envoi : adresse sur le domaine déjà vérifié{view.verifiedDomain ? ` (${view.verifiedDomain})` : ""}, aucune boîte à créer. Actuellement : {view.sender || "non configuré"}.</p>
      <label className="block">Nom de l’expéditeur<input name="from_name" placeholder="CODE-V" defaultValue={s?.from_name ?? ""} className={`${input} mt-1`} /></label>
      <label className="block">Adresse d’envoi<input name="from_address" type="email" placeholder={view.verifiedDomain ? `signature@${view.verifiedDomain}` : ""} defaultValue={s?.from_address ?? ""} className={`${input} mt-1`} /></label>
      <label className="block">Adresse de réponse<input name="reply_to" type="email" placeholder="contact@…" defaultValue={s?.reply_to ?? ""} className={`${input} mt-1`} /></label>
      <label className="block">Copie des documents signés et alertes de refus<input name="notify_email" type="email" defaultValue={s?.notify_email ?? ""} className={`${input} mt-1`} /></label>
      <button className={`${button} bg-accent-strong text-accent-foreground`}>Enregistrer</button>
    </form>
  </Panel>;
}

function TemplatesPanel({ view, editTemplate }: { view: SignaturesView; editTemplate: SignaturesView["customTemplates"][number] | null }) {
  return <Panel className="p-4">
    <h2 id="modeles" className="font-semibold">Modèles</h2>
    <ul className="mt-2 space-y-2 text-sm">
      {view.templates.map((t) => <li key={t.ref}>
        <details><summary className="cursor-pointer font-medium">{t.title}{t.builtin ? " · fourni" : ""}</summary>
          <p className="mt-1 text-xs text-muted">{t.description}</p>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded border border-border p-2 font-sans text-xs">{t.body}</pre>
          {!t.builtin && <div className="mt-2 flex gap-2">
            <Link href={`/signatures?template=${t.ref}#modeles`} className="text-xs font-semibold text-accent hover:underline">Modifier</Link>
            <form action={archiveTemplateAction}><input type="hidden" name="id" value={t.ref} /><button className="text-xs text-muted hover:underline">Archiver</button></form>
          </div>}
        </details>
      </li>)}
    </ul>
    <p className="mt-3 text-xs text-muted">Les modèles fournis sont une base de travail : faites-les relire par un juriste avant un usage courant.</p>
    <form action={saveTemplateAction} className="mt-4 space-y-2 border-t border-border pt-3 text-sm">
      <h3 className="font-semibold">{editTemplate ? `Modifier « ${editTemplate.title} »` : "Créer un modèle"}</h3>
      <input type="hidden" name="id" value={editTemplate?.id ?? ""} />
      <label className="block">Titre<input name="title" required maxLength={160} defaultValue={editTemplate?.title ?? ""} className={`${input} mt-1`} /></label>
      <label className="block">Description<input name="description" maxLength={400} defaultValue={editTemplate?.description ?? ""} className={`${input} mt-1`} /></label>
      <label className="block">Texte<textarea name="body" required rows={10} defaultValue={editTemplate?.body ?? ""} className={`${input} mt-1 font-mono text-xs`} /></label>
      <p className="text-xs text-muted">{"{{Prix mensuel HT}}"} : rempli par l’agence. {"{{?SIRET du client}}"} : rempli par le client. {"{{@agence_nom}}"}, {"{{@agence_siret}}"}, {"{{@agence_adresse}}"}, {"{{@agence_representant}}"}, {"{{@agence_forme}}"} : repris des réglages. « (oui/non) » dans un libellé : case oui ou non. « # » titre, « ## » article, « - » puce. Exemple de clé : {fieldKey("Prix mensuel HT")}.</p>
      <button className={`${button} bg-accent-strong text-accent-foreground`}>Enregistrer le modèle</button>
    </form>
  </Panel>;
}
