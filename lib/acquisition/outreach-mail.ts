import { OPT_OUT_FOOTER } from "./outreach";
import { UNSUBSCRIBE_PATH, unsubscribeToken, type SuppressionScope } from "@/lib/emailing/policy";

// Message de prospection tel qu'il part (fonctions pures). Le brouillon relu garde sa courte mention d'opposition ;
// à l'envoi, elle est remplacée par la mention complète exigée en prospection B2B (CNIL, art. 14 RGPD, LCEN) :
// identité de l'expéditeur, origine de l'adresse, finalité, lien de désinscription en un clic, confidentialité.

type Env = Record<string, string | undefined>;
export type MailSender = { legalName: string; legalAddress: string; privacyUrl: string | null; fromName?: string; signature?: { name: string | null; phone: string | null; website: string | null } };

/**
 * Signature en texte brut (contact, entreprise, téléphone, site écrit en clair), pour qu'un prospect puisse appeler ou
 * aller sur le site principal du client alors que l'e-mail part d'un domaine dédié. Le nom d'entreprise qui termine déjà
 * le message (« Bien cordialement,\nJrenov ») est remplacé par la signature complète, jamais répété.
 */
export function applySignature(main: string, sender: MailSender): string {
  const sig = sender.signature;
  if (!sig || (!sig.name && !sig.phone && !sig.website)) return main;
  const company = (sender.fromName ?? "").trim();
  const lines = main.split("\n");
  if (company && lines.length && lines[lines.length - 1].trim().toLowerCase() === company.toLowerCase()) lines.pop();
  const block = [sig.name, company || null, sig.phone ? `Tél. ${sig.phone}` : null, sig.website].filter((v): v is string => Boolean(v));
  return `${lines.join("\n").trimEnd()}\n${block.join("\n")}`;
}

/** Lien de désinscription signé (même jeton que les en-têtes RFC 8058) ; null si la configuration manque. */
export function unsubscribeLink(email: string, target: SuppressionScope, baseUrl: string | null, env: Env = process.env): string | null {
  const token = unsubscribeToken(email, target, env);
  return token && baseUrl && /^https:\/\/[^/?#]+$/.test(baseUrl) ? `${baseUrl}${UNSUBSCRIBE_PATH}?t=${token}` : null;
}

/** Site d'où vient l'adresse (nom d'hôte seulement), pour l'information sur l'origine des données. */
export function sourceLabel(sourceUrl: string | null | undefined): string {
  try { const host = new URL(sourceUrl ?? "").hostname.replace(/^www\./, ""); return host === "openstreetmap.org" ? "OpenStreetMap (données publiques)" : host || "le site de votre entreprise"; }
  catch { return "le site de votre entreprise"; }
}

export function legalFooter(sender: MailSender, unsubscribeUrl: string, sourceUrl: string | null | undefined): string {
  return [
    "--",
    `${sender.legalName} · ${sender.legalAddress}`,
    `Votre adresse professionnelle provient de ${sourceLabel(sourceUrl)}. Elle sert uniquement à ce contact entre professionnels (intérêt légitime) et n'est jamais cédée.`,
    `Ne plus recevoir nos messages : ${unsubscribeUrl} (ou répondez « STOP »).`,
    ...(sender.privacyUrl ? [`Vos données et vos droits : ${sender.privacyUrl}`] : []),
  ].join("\n");
}

/** Corps envoyé : texte relu (sans la courte mention du brouillon) + mention complète. */
export function composeProspectingText(bodyText: string, sender: MailSender, unsubscribeUrl: string, sourceUrl: string | null | undefined): string {
  const main = applySignature(bodyText.replace(OPT_OUT_FOOTER, "").trimEnd(), sender);
  return `${main}\n\n${legalFooter(sender, unsubscribeUrl, sourceUrl)}`.slice(0, 10_000);
}

/** Relance unique, courte et honnête (aucune nouvelle affirmation), envoyée seulement sans réponse ni opposition. */
export function followUpMessage(parentSubject: string, senderName: string): { subject: string; body: string } {
  const name = senderName.replace(/[\r\n\t]+/g, " ").trim().slice(0, 120) || "Notre équipe";
  const subject = `Re: ${parentSubject.replace(/^\s*re\s*:\s*/i, "")}`.replace(/[\r\n\t]+/g, " ").slice(0, 200);
  const body = `Bonjour,

Je reviens brièvement vers vous au sujet de mon précédent message. Si une recommandation mutuelle avec ${name} peut vous être utile, je serais ravi d'en parler 10 minutes, au moment qui vous convient.

Sinon, aucun souci : je ne vous relancerai pas.

Bien cordialement,
${name}

${OPT_OUT_FOOTER}`;
  return { subject, body };
}

/** Relance : 5 jours ouvrés après le premier message. */
export const FOLLOW_UP_BUSINESS_DAYS = 5;
