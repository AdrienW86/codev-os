import { z } from "zod";
import { normalizeEmail } from "@/lib/emailing/policy";
import { domainStatus, normalizeDomain, readDnsRecords, type DnsRecord, type DomainStatus } from "@/lib/emailing/sender";

// Expéditeur de prospection (fonctions pures, aucun accès réseau ni base).
// La prospection à froid part TOUJOURS d'un domaine dédié, jamais du domaine principal (site, rapports, newsletters) :
// une vague de plaintes ou de rebonds ne doit abîmer que ce domaine-là. Domaine séparé recommandé (ex. code-v-pro.fr),
// sous-domaine accepté avec avertissement (sa réputation reste en partie liée au domaine principal).

type Env = Record<string, string | undefined>;

/** Suffixes publics à deux niveaux les plus courants (le reste : deux derniers libellés). */
const TWO_LEVEL_SUFFIXES = new Set(["co.uk", "org.uk", "gouv.fr", "asso.fr", "com.fr", "co.fr", "com.au", "co.nz", "com.br"]);

/** Domaine enregistrable (exemple.fr pour news.exemple.fr). */
export function registrableDomain(raw: string): string | null {
  const domain = normalizeDomain(raw);
  if (!domain) return null;
  const parts = domain.replace(/^www\./, "").split(".");
  const take = parts.length >= 3 && TWO_LEVEL_SUFFIXES.has(parts.slice(-2).join(".")) ? 3 : 2;
  return parts.slice(-take).join(".");
}

/** Domaine d'une adresse (« Nom <a@b.fr> » ou « a@b.fr »). */
export function domainOfAddress(raw: string | null | undefined): string | null {
  const email = normalizeEmail((raw ?? "").replace(/^.*<|>$/g, ""));
  return email ? normalizeDomain(email.split("@")[1]) : null;
}

/** Domaines à protéger : celui d'EMAIL_FROM (rapports, newsletters), le site et le domaine de newsletter du client. */
export function protectedDomains(env: Env, extra: (string | null | undefined)[] = []): string[] {
  const list = [domainOfAddress(env.EMAIL_FROM), ...extra.map((value) => normalizeDomain(value ?? ""))];
  return [...new Set(list.filter((value): value is string => Boolean(value)).map((value) => value.replace(/^www\./, "")))];
}

export type DomainCheck =
  | { ok: true; kind: "separate" }
  | { ok: true; kind: "subdomain"; warning: string }
  | { ok: false; reason: string };

/** Refuse un domaine de prospection égal à un domaine protégé ; avertit pour un sous-domaine d'un domaine protégé. */
export function checkProspectingDomain(rawDomain: string, protectedList: string[]): DomainCheck {
  const domain = normalizeDomain(rawDomain);
  if (!domain) return { ok: false, reason: "Domaine d'envoi invalide (ex. code-v-pro.fr)." };
  const root = registrableDomain(domain);
  for (const value of protectedList) {
    const protectedDomain = normalizeDomain(value)?.replace(/^www\./, "");
    if (!protectedDomain) continue;
    if (domain === protectedDomain) return { ok: false, reason: `${domain} est déjà utilisé (site, rapports ou newsletters) : la prospection doit partir d'un domaine dédié.` };
    if (domain.endsWith(`.${protectedDomain}`) && protectedDomain.split(".").length > (registrableDomain(protectedDomain) ?? "").split(".").length)
      return { ok: false, reason: `${domain} est un sous-domaine de ${protectedDomain}, déjà utilisé pour d'autres envois : choisissez un domaine dédié.` };
  }
  if (root && protectedList.some((value) => registrableDomain(value) === root) && domain !== root)
    return { ok: true, kind: "subdomain", warning: `Sous-domaine de ${root} accepté, mais sa réputation reste en partie liée à ${root}. Un domaine séparé (ex. ${root.replace(/\.[a-z]+$/, "")}-pro.fr) protège mieux l'adresse principale.` };
  if (root && protectedList.some((value) => registrableDomain(value) === root))
    return { ok: false, reason: `${domain} est le domaine principal : la prospection doit partir d'un domaine dédié.` };
  return { ok: true, kind: "separate" };
}

const singleLine = (max: number, message: string) => z.string().trim().min(1, message).max(max).refine((value) => !/[<>"\r\n\x00]/.test(value), "Caractères non autorisés.");

export const prospectingSenderSchema = z.object({
  sending_domain: z.string().transform((value, ctx) => { const domain = normalizeDomain(value); if (!domain) { ctx.addIssue({ code: "custom", message: "Domaine d'envoi invalide (ex. code-v-pro.fr)." }); return z.NEVER; } return domain; }),
  from_name: singleLine(80, "Nom d'expéditeur requis."),
  from_local_part: z.string().trim().toLowerCase().regex(/^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/, "Partie avant @ invalide (ex. contact)."),
  reply_to: z.string().transform((value, ctx) => { if (!value.trim()) return null; const email = normalizeEmail(value); if (!email) { ctx.addIssue({ code: "custom", message: "Adresse de réponse invalide." }); return z.NEVER; } return email; }),
  legal_name: singleLine(160, "Raison sociale requise (mention légale de chaque message)."),
  legal_address: singleLine(240, "Adresse postale requise (mention légale de chaque message)."),
  privacy_url: z.string().transform((value, ctx) => {
    if (!value.trim()) return null;
    try { const url = new URL(value.trim()); if (url.protocol === "https:" && !url.username && !url.password && url.hostname.includes(".")) return url.toString(); } catch { /* invalide */ }
    ctx.addIssue({ code: "custom", message: "Lien de politique de confidentialité invalide (https://…)." }); return z.NEVER;
  }),
});
/** Site écrit en clair dans la signature (www.jrenov.com → jrenov.com) ; null si vide, undefined si invalide. */
export function signatureWebsite(raw: string): string | null | undefined {
  const value = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  if (!value) return null;
  return /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(\/[a-z0-9._~/-]{0,100})?$/.test(value) ? value : undefined;
}

/** Signature en texte brut (aucun lien cliquable inséré) : contact, entreprise, téléphone, site. */
export const signatureSchema = z.object({
  signature_name: z.string().transform((value, ctx) => { const v = value.replace(/\s+/g, " ").trim(); if (!v) return null; if (v.length > 80 || /[<>"\r\n\x00@]/.test(v)) { ctx.addIssue({ code: "custom", message: "Nom du contact invalide (80 caractères, sans adresse e-mail)." }); return z.NEVER; } return v; }),
  signature_phone: z.string().transform((value, ctx) => { const v = value.replace(/\s+/g, " ").trim(); if (!v) return null; if (!/^[+0-9 .()-]{6,25}$/.test(v) || (v.match(/\d/g) ?? []).length < 6) { ctx.addIssue({ code: "custom", message: "Téléphone invalide (ex. 06 12 34 56 78)." }); return z.NEVER; } return v; }),
  signature_website: z.string().transform((value, ctx) => { const v = signatureWebsite(value); if (v === undefined) { ctx.addIssue({ code: "custom", message: "Site invalide (ex. jrenov.com)." }); return z.NEVER; } return v; }),
});
export type SenderSignature = { name: string | null; phone: string | null; website: string | null };

export type ProspectingSenderInput = z.infer<typeof prospectingSenderSchema>;

/** Fournisseur de l'expéditeur : Resend (historique) ou boîte Infomaniak en SMTP/IMAP (variables ACQUISITION_SMTP_*). */
export type ProspectingProvider = "resend" | "infomaniak";
export const PROSPECTING_PROVIDERS: ProspectingProvider[] = ["resend", "infomaniak"];

export type ProspectingSender = {
  id: string; workspace_id: string; provider: ProspectingProvider; address: string; status: string; daily_limit: number;
  sending_domain: string | null; from_name: string | null; reply_to: string | null;
  legal_name: string | null; legal_address: string | null; privacy_url: string | null;
  provider_domain_id: string | null; domain_status: DomainStatus; dns_records: DnsRecord[]; domain_checked_at: string | null;
  warmup_started_at: string | null; signature: SenderSignature;
};

export const PROSPECTING_SENDER_COLUMNS = "id,workspace_id,address,provider,status,daily_limit,sending_domain,from_name,reply_to,legal_name,legal_address,privacy_url,provider_domain_id,domain_status,dns_records,domain_checked_at,warmup_started_at";
/** Colonnes de signature (migration 20261232000000_acquisition_sender_signature). */
export const SIGNATURE_COLUMNS = ",signature_name,signature_phone,signature_website";

export function prospectingSenderFromRow(row: Record<string, unknown> | null): ProspectingSender | null {
  if (!row || (row.provider !== "resend" && row.provider !== "infomaniak") || typeof row.id !== "string" || typeof row.workspace_id !== "string") return null;
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  return {
    id: row.id, workspace_id: row.workspace_id, provider: row.provider, address: text(row.address) ?? "", status: text(row.status) ?? "unconfigured",
    daily_limit: typeof row.daily_limit === "number" ? row.daily_limit : 0,
    sending_domain: normalizeDomain(row.sending_domain), from_name: text(row.from_name), reply_to: normalizeEmail(row.reply_to),
    legal_name: text(row.legal_name), legal_address: text(row.legal_address), privacy_url: text(row.privacy_url),
    provider_domain_id: text(row.provider_domain_id), domain_status: domainStatus(row.domain_status), dns_records: readDnsRecords(row.dns_records),
    domain_checked_at: text(row.domain_checked_at), warmup_started_at: text(row.warmup_started_at),
    signature: { name: text(row.signature_name), phone: text(row.signature_phone), website: text(row.signature_website) },
  };
}

export type ResolvedProspectingSender = { provider: ProspectingProvider; from: string; fromName: string; replyTo: string | null; domain: string; legalName: string; legalAddress: string; privacyUrl: string | null; signature: SenderSignature };

/**
 * Expéditeur utilisable pour un envoi : domaine vérifié (Resend, ou SPF/MX + connexion de la boîte), statut prêt,
 * mention légale complète, et domaine toujours distinct des domaines protégés (contrôle refait à chaque envoi).
 * L'expéditeur doit correspondre au fournisseur actif : boîte SMTP configurée → expéditeur « infomaniak » dont l'adresse
 * est exactement celle de la boîte ; sinon expéditeur Resend. Sinon null : aucun envoi.
 */
export function resolveProspectingSender(sender: ProspectingSender | null, protectedList: string[], transport: { kind: "smtp" | "resend"; mailbox: string | null } = { kind: "resend", mailbox: null }): ResolvedProspectingSender | null {
  if (!sender || sender.provider !== (transport.kind === "smtp" ? "infomaniak" : "resend") || sender.status !== "ready" || sender.domain_status !== "verified" || !sender.sending_domain || !sender.from_name || !sender.legal_name || !sender.legal_address) return null;
  if (!checkProspectingDomain(sender.sending_domain, protectedList).ok) return null;
  const email = normalizeEmail(sender.address);
  if (!email || domainOfAddress(email) !== sender.sending_domain) return null;
  if (sender.provider === "infomaniak" && email !== transport.mailbox) return null;
  const name = sender.from_name.replace(/[<>"\r\n\x00]/g, "").trim();
  if (!name) return null;
  return { provider: sender.provider, from: `${name} <${email}>`, fromName: name, signature: sender.signature ?? { name: null, phone: null, website: null }, replyTo: sender.reply_to, domain: sender.sending_domain, legalName: sender.legal_name, legalAddress: sender.legal_address, privacyUrl: sender.privacy_url };
}

/** Enregistrement DMARC conseillé (Resend ne le fournit pas) : surveillance d'abord, durcissement après quelques semaines. */
export function dmarcRecord(domain: string): { name: string; value: string } {
  return { name: `_dmarc.${domain}`, value: "v=DMARC1; p=none; adkim=s; aspf=s;" };
}

// Boîte de prospection propre à un domaine d'envoi (détail dans mailbox.ts) : noms des variables Vercel, jamais les valeurs.
/** Suffixe des variables d'une boîte : domaine en majuscules (jrenov-pro.fr → JRENOV_PRO_FR) ; null si invalide. */
export function mailboxEnvSuffix(domain: string | null | undefined): string | null {
  const d = (domain ?? "").trim().toLowerCase();
  return d && /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(d) ? d.toUpperCase().replace(/[^A-Z0-9]/g, "_") : null;
}

/** Noms exacts des variables à créer dans Vercel pour la boîte d'un domaine (affichés à l'écran, jamais les valeurs). */
export function mailboxEnvNames(domain: string | null | undefined): { required: string[]; optional: string[] } | null {
  const s = mailboxEnvSuffix(domain);
  if (!s) return null;
  return {
    required: [`ACQUISITION_SMTP_USERNAME_${s}`, `ACQUISITION_SMTP_PASSWORD_${s}`],
    optional: ["SMTP_HOST", "SMTP_PORT", "IMAP_HOST", "IMAP_PORT", "IMAP_USERNAME", "IMAP_PASSWORD"].map((n) => `ACQUISITION_${n}_${s}`),
  };
}
