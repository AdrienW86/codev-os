import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { ProviderError } from "@/lib/providers/errors";
import { ensureResendDomain, getResendDomain, verifyResendDomain } from "@/lib/providers/resend-domains";
import { verifySmtp } from "@/lib/providers/smtp";
import { checkProspectingDomain, PROSPECTING_PROVIDERS, PROSPECTING_SENDER_COLUMNS, prospectingSenderFromRow, prospectingSenderSchema, protectedDomains, SIGNATURE_COLUMNS, signatureSchema, type ProspectingSender } from "./prospecting-sender";
import { infomaniakDnsRecords, mailboxEnvNames, mailboxForDomain, prospectingTransport, spfAllowsInfomaniak } from "./mailbox";
import { verifyImap } from "./mailbox-sync";

// Expéditeur de prospection d'un espace Acquisition (migration 20261218000000_acquisition_prospecting_sender.sql) :
// un seul expéditeur Resend par espace, sur un domaine dédié vérifié (SPF, DKIM) ; DMARC conseillé à l'écran.
const db = () => getSupabaseServerClient() as unknown as SupabaseClient;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Outcome = { ok: boolean; message: string };
type Admin = Actor & { kind: "admin" };
const SYSTEM: Actor = { kind: "system", worker: "acquisition-sender-check" };
/** Contrôle automatique d'une boîte en attente : au plus une fois par heure et par expéditeur. */
export const AUTO_CHECK_INTERVAL_MS = 60 * 60_000;

/** Domaines à protéger pour un espace : EMAIL_FROM, site du client et domaine de ses newsletters. */
export async function workspaceProtectedDomains(workspaceId: string): Promise<string[]> {
  const { data: workspace } = await db().from("acquisition_workspaces").select("client_id").eq("id", workspaceId).maybeSingle();
  const clientId = (workspace as { client_id?: string | null } | null)?.client_id ?? null;
  const extra: (string | null)[] = [];
  if (clientId) {
    const [{ data: client }, settings] = await Promise.all([
      db().from("clients").select("website").eq("id", clientId).maybeSingle(),
      db().from("client_email_settings").select("sending_domain").eq("client_id", clientId).maybeSingle(),
    ]);
    extra.push((client as { website?: string | null } | null)?.website ?? null);
    if (!settings.error) extra.push((settings.data as { sending_domain?: string | null } | null)?.sending_domain ?? null);
  }
  return protectedDomains(process.env, extra);
}

/** Expéditeur de prospection de l'espace (Resend ou boîte Infomaniak) ; undefined si la migration n'est pas appliquée. */
export async function readProspectingSender(workspaceId: string): Promise<ProspectingSender | null | undefined> {
  if (!UUID.test(workspaceId)) return null;
  const query = (columns: string) => db().from("acquisition_senders").select(columns).eq("workspace_id", workspaceId).in("provider", PROSPECTING_PROVIDERS).order("updated_at", { ascending: false }).limit(1);
  // Signature : migration 20261232000000 ; sans elle, l'expéditeur reste lisible (signature vide).
  const full = await query(PROSPECTING_SENDER_COLUMNS + SIGNATURE_COLUMNS);
  const { data, error } = full.error ? await query(PROSPECTING_SENDER_COLUMNS) : full;
  if (error) return undefined;
  return prospectingSenderFromRow(((data ?? [])[0] ?? null) as unknown as Record<string, unknown> | null);
}

/**
 * Fournisseur actif et boîte SMTP d'un domaine d'envoi (passés à resolveProspectingSender) : chaque client prospecte
 * depuis la boîte de SON domaine dédié (variables suffixées par le domaine, voir mailbox.ts).
 */
export const activeTransport = (domain: string | null | undefined) => ({ kind: prospectingTransport(), mailbox: mailboxForDomain(domain)?.address ?? null });

/** Tous les expéditeurs de prospection (écran Acquisition) ; null si la migration n'est pas appliquée. */
export async function listProspectingSenders(): Promise<ProspectingSender[] | null> {
  const query = (columns: string) => db().from("acquisition_senders").select(columns).in("provider", PROSPECTING_PROVIDERS).limit(100);
  const full = await query(PROSPECTING_SENDER_COLUMNS + SIGNATURE_COLUMNS);
  const { data, error } = full.error ? await query(PROSPECTING_SENDER_COLUMNS) : full;
  if (error) return null;
  return ((data ?? []) as unknown as Record<string, unknown>[]).map(prospectingSenderFromRow).filter((value): value is ProspectingSender => value !== null);
}

function providerMessage(error: unknown): string {
  if (!(error instanceof ProviderError)) return "Resend indisponible : réessayez plus tard.";
  if (error.kind === "not_configured") return "Clé Resend absente (RESEND_ADMIN_API_KEY ou RESEND_API_KEY).";
  if (error.kind === "unauthorized" || error.status === 403) return "La clé Resend ne permet pas de gérer les domaines : créez une clé « Full access » dans RESEND_ADMIN_API_KEY.";
  if (error.kind === "rejected") return "Resend refuse ce domaine (déjà utilisé par un autre compte ou nom invalide).";
  if (error.kind === "rate_limited") return "Quota Resend atteint : réessayez dans une minute.";
  return "Resend indisponible : réessayez plus tard.";
}

/** Enregistre l'expéditeur. Domaine protégé refusé ; changer de domaine remet la vérification (et le préchauffage) à zéro. */
export async function saveProspectingSender(actor: Admin, workspaceId: string, input: Record<string, string>): Promise<Outcome> {
  if (!UUID.test(workspaceId)) return { ok: false, message: "Espace invalide." };
  const parsed = prospectingSenderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Expéditeur invalide." };
  const signature = signatureSchema.safeParse({ signature_name: input.signature_name ?? "", signature_phone: input.signature_phone ?? "", signature_website: input.signature_website ?? "" });
  if (!signature.success) return { ok: false, message: signature.error.issues[0]?.message ?? "Signature invalide." };
  const check = checkProspectingDomain(parsed.data.sending_domain, await workspaceProtectedDomains(workspaceId));
  if (!check.ok) return { ok: false, message: check.reason };
  const current = await readProspectingSender(workspaceId);
  if (current === undefined) return { ok: false, message: "Migration 20261218000000_acquisition_prospecting_sender à appliquer." };
  const { from_local_part, ...fields } = parsed.data;
  const provider = prospectingTransport() === "smtp" ? "infomaniak" : "resend";
  // Changer de domaine ou de fournisseur remet la vérification (et le préchauffage) à zéro.
  const domainChanged = current?.sending_domain !== parsed.data.sending_domain || current?.provider !== provider;
  const row = {
    ...fields, address: `${from_local_part}@${parsed.data.sending_domain}`, updated_at: new Date().toISOString(),
    ...(domainChanged ? { provider, provider_domain_id: null, domain_status: "not_started", dns_records: [], domain_checked_at: null, warmup_started_at: null, status: "verification_pending" } : {}),
  };
  const { error } = current
    ? await db().from("acquisition_senders").update(row).eq("id", current.id).eq("workspace_id", workspaceId)
    : await db().from("acquisition_senders").insert({ ...row, workspace_id: workspaceId, provider, daily_limit: 0 });
  if (error) return { ok: false, message: error.code === "23505" ? "Ce domaine d'envoi est déjà utilisé par un autre espace." : "Enregistrement impossible." };
  // Signature enregistrée à part : sans la migration 20261232000000, l'expéditeur est gardé et l'écran le signale.
  const saved = await readProspectingSender(workspaceId);
  const signatureSaved = saved ? !(await db().from("acquisition_senders").update(signature.data).eq("id", saved.id).eq("workspace_id", workspaceId)).error : false;
  const hasSignature = Boolean(signature.data.signature_name || signature.data.signature_phone || signature.data.signature_website);
  await writeAudit(actor, { action: "acquisition_sender.saved", resource_type: "acquisition_workspace", resource_id: workspaceId, metadata: { sending_domain: parsed.data.sending_domain, domain_changed: domainChanged, kind: check.kind } });
  const base = (domainChanged ? "Expéditeur enregistré. Lancez la vérification du domaine pour obtenir les enregistrements DNS." : "Expéditeur enregistré.")
    + (hasSignature && !signatureSaved ? " Signature non enregistrée : migration 20261232000000_acquisition_sender_signature à appliquer." : "");
  return { ok: true, message: check.kind === "subdomain" ? `${base} ${check.warning}` : base };
}

/** Crée le domaine chez Resend si besoin, demande la vérification et enregistre statut et enregistrements DNS. */
export async function checkProspectingSenderDomain(actor: Admin, workspaceId: string): Promise<Outcome> {
  const sender = await readProspectingSender(workspaceId).catch(() => null);
  if (!sender?.sending_domain) return { ok: false, message: "Enregistrez d'abord l'expéditeur et son domaine." };
  const check = checkProspectingDomain(sender.sending_domain, await workspaceProtectedDomains(workspaceId));
  if (!check.ok) return { ok: false, message: check.reason };
  if (prospectingTransport() === "smtp") return checkMailboxSender(actor, workspaceId, sender, sender.sending_domain);
  let domain;
  try {
    domain = sender.provider_domain_id ? await getResendDomain(sender.provider_domain_id) : await ensureResendDomain(sender.sending_domain);
    if (domain.name !== sender.sending_domain) domain = await ensureResendDomain(sender.sending_domain);
    if (domain.status !== "verified") { await verifyResendDomain(domain.id); domain = await getResendDomain(domain.id); }
  } catch (error) { return { ok: false, message: providerMessage(error) }; }
  const now = new Date().toISOString();
  const { error } = await db().from("acquisition_senders").update({
    provider_domain_id: domain.id, domain_status: domain.status, dns_records: domain.records, domain_checked_at: now, updated_at: now,
    status: domain.status === "verified" ? "ready" : "verification_pending",
  }).eq("id", sender.id).eq("sending_domain", sender.sending_domain);
  if (error) return { ok: false, message: "Enregistrement du statut impossible." };
  await writeAudit(actor, { action: "acquisition_sender.domain_checked", resource_type: "acquisition_workspace", resource_id: workspaceId, metadata: { sending_domain: domain.name, status: domain.status } });
  return domain.status === "verified"
    ? { ok: true, message: `Domaine ${domain.name} vérifié : la prospection de cet espace pourra partir de ${sender.address}.` }
    : { ok: true, message: `Domaine ${domain.name} : ${domain.records.length} enregistrement(s) DNS à créer chez le registrar, plus l'enregistrement DMARC conseillé, puis relancez la vérification (jusqu'à 48 h de propagation).` };
}

/**
 * Planificateur : vérifie seul la boîte et le DNS des expéditeurs Infomaniak encore en attente (connexion SMTP/IMAP, SPF,
 * MX), sans attendre un clic dans l'écran Expéditeur. N'active jamais les envois : l'expéditeur passe seulement « prêt ».
 * Un échec est horodaté (contrôle suivant une heure plus tard) et son motif est écrit dans le journal d'audit.
 */
export async function autoCheckPendingSenders(now = new Date()): Promise<{ checked: number; ready: number; failed: number }> {
  const result = { checked: 0, ready: 0, failed: 0 };
  if (prospectingTransport() !== "smtp") return result;
  const { data, error } = await db().from("acquisition_senders").select("id,workspace_id,domain_checked_at")
    .eq("provider", "infomaniak").eq("status", "verification_pending").limit(20);
  if (error) return result;
  const due = ((data ?? []) as { id: string; workspace_id: string; domain_checked_at: string | null }[])
    .filter((row) => !row.domain_checked_at || now.getTime() - Date.parse(row.domain_checked_at) >= AUTO_CHECK_INTERVAL_MS).slice(0, 3);
  for (const row of due) {
    result.checked += 1;
    const sender = await readProspectingSender(row.workspace_id).catch(() => null);
    let outcome: Outcome;
    if (!sender?.sending_domain) outcome = { ok: false, message: "Expéditeur sans domaine d'envoi." };
    else {
      const check = checkProspectingDomain(sender.sending_domain, await workspaceProtectedDomains(row.workspace_id));
      outcome = check.ok ? await checkMailboxSender(SYSTEM, row.workspace_id, sender, sender.sending_domain).catch(() => ({ ok: false, message: "Contrôle impossible." })) : { ok: false, message: check.reason };
    }
    const { data: after } = await db().from("acquisition_senders").select("status").eq("id", row.id).maybeSingle();
    if ((after as { status?: string } | null)?.status === "ready") { result.ready += 1; continue; }
    result.failed += 1;
    if (!outcome.ok) {
      const stamp = now.toISOString();
      await db().from("acquisition_senders").update({ domain_checked_at: stamp, updated_at: stamp }).eq("id", row.id).eq("status", "verification_pending");
      await writeAudit(SYSTEM, { action: "acquisition_sender.domain_checked", resource_type: "acquisition_workspace", resource_id: row.workspace_id, metadata: { status: "failed", reason: outcome.message.slice(0, 300), provider: "infomaniak" } }).catch(() => undefined);
    }
  }
  return result;
}

const records = (lookup: Promise<string[][]>) => lookup.then((rows) => rows.map((parts) => parts.join(""))).catch(() => [] as string[]);

/**
 * Boîte Infomaniak : l'adresse d'envoi doit être la boîte SMTP, la connexion SMTP et IMAP doit réussir (sans lecture des
 * réponses, un « STOP » ne serait pas appliqué), le SPF doit autoriser Infomaniak et le domaine recevoir du courrier (MX).
 * DKIM (à activer dans le Manager Infomaniak) et DMARC sont affichés comme recommandations.
 */
async function checkMailboxSender(actor: Actor, workspaceId: string, sender: ProspectingSender, domain: string): Promise<Outcome> {
  const box = mailboxForDomain(domain);
  const names = mailboxEnvNames(domain);
  if (sender.provider !== "infomaniak") return { ok: false, message: "Enregistrez à nouveau l'expéditeur : il passe sur la boîte Infomaniak (SMTP)." };
  if (!box) return { ok: false, message: `Aucune boîte configurée pour ${domain} : créez la boîte ${sender.address} chez Infomaniak puis, dans Vercel, ${names?.required.join(" et ") ?? "les variables de la boîte"} (et redéployez).` };
  if (sender.address !== box.address) return { ok: false, message: `L'adresse d'envoi (${sender.address}) doit être exactement la boîte configurée côté serveur (${box.address}). Corrigez la partie avant @.` };
  if (!box.imap) return { ok: false, message: "Lecture des réponses non configurée (IMAP) : sans elle, un « STOP » ne serait pas appliqué." };
  const [smtp, imap] = await Promise.all([verifySmtp(box.smtp), verifyImap(box.imap)]);
  if (!smtp.ok) return { ok: false, message: smtp.kind === "unauthorized" ? "Connexion SMTP refusée : identifiant ou mot de passe de la boîte incorrect." : `Serveur SMTP injoignable (${box.smtp.host}:${box.smtp.port}) : vérifiez l'hôte et le port (Infomaniak : mail.infomaniak.com, 465).` };
  if (!imap.ok) return { ok: false, message: imap.kind === "unauthorized" ? "Connexion IMAP refusée : identifiant ou mot de passe de la boîte incorrect." : `Serveur IMAP injoignable (${box.imap.host}:${box.imap.port}) : vérifiez l'hôte et le port (Infomaniak : mail.infomaniak.com, 993).` };
  const mailbox = box.address;
  const { promises: dns } = await import("node:dns");
  const [txt, dmarc, mx] = await Promise.all([records(dns.resolveTxt(domain)), records(dns.resolveTxt(`_dmarc.${domain}`)), dns.resolveMx(domain).then((rows) => rows.map((r) => r.exchange)).catch(() => [] as string[])]);
  const dnsRecords = infomaniakDnsRecords(domain, { txt, mx, dmarc });
  const verified = spfAllowsInfomaniak(txt) && mx.length > 0;
  const now = new Date().toISOString();
  const { error } = await db().from("acquisition_senders").update({
    provider_domain_id: null, domain_status: verified ? "verified" : "pending", dns_records: dnsRecords, domain_checked_at: now, updated_at: now,
    status: verified ? "ready" : "verification_pending",
  }).eq("id", sender.id).eq("sending_domain", domain);
  if (error) return { ok: false, message: "Enregistrement du statut impossible." };
  await writeAudit(actor, { action: "acquisition_sender.domain_checked", resource_type: "acquisition_workspace", resource_id: workspaceId, metadata: { sending_domain: domain, status: verified ? "verified" : "pending", provider: "infomaniak" } });
  return verified
    ? { ok: true, message: `Boîte ${mailbox} connectée et domaine ${domain} prêt (SPF et réception). Activez DKIM dans le Manager Infomaniak si ce n'est pas fait, puis ajoutez DMARC.` }
    : { ok: true, message: `Boîte connectée, mais le DNS de ${domain} n'est pas prêt : ${spfAllowsInfomaniak(txt) ? "" : "SPF (include:spf.infomaniak.ch) manquant. "}${mx.length ? "" : "MX de réception manquant. "}Corrigez chez Infomaniak puis relancez la vérification.` };
}
