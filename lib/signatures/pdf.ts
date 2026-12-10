import { BOTTOM, LEFT, LINE_W, PAGE_H, PAGE_W, RIGHT, assemblePdf, clean, fold, hexText, type Font } from "@/lib/reports/pdf";

// PDF du document signé : le texte figé tel que présenté au signataire, puis une page « Certificat de signature »
// (identité, dates, adresse IP, empreintes, journal). Aucun contenu actif ni ressource externe (générateur des rapports).

export type CertificateEvent = { kind: string; at: string; ip: string | null };
export type SignedPdfInput = {
  title: string; text: string; agencyName: string; requestId: string;
  signerName: string; signerEmail: string; signedName: string; signedAt: string; ip: string | null; userAgent: string | null;
  documentSha: string; events: readonly CertificateEvent[];
};

const EVENT_LABELS: Record<string, string> = {
  created: "Document préparé par l’agence", sent: "Invitation envoyée au signataire", opened: "Document ouvert par le signataire",
  fields_completed: "Informations complétées par le signataire", code_sent: "Code à usage unique envoyé par e-mail", code_failed: "Code erroné saisi",
  signed: "Code vérifié, document signé", reminder: "Relance envoyée", declined: "Signature refusée", expired: "Lien expiré", cancelled: "Demande annulée",
  copy_sent: "Copie signée envoyée", copy_failed: "Envoi de la copie en échec",
};
const paris = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) + " (Paris)";

export function renderSignedPdf(input: SignedPdfInput): Buffer {
  const pages: string[][] = [];
  let commands: string[] = [];
  let y = 0;
  const text = (value: string, x: number, yy: number, size: number, font: Font = "F1", rgb = "0.14 0.18 0.24") =>
    commands.push(rgb + " rg BT /" + font + " " + size + " Tf 1 0 0 1 " + x.toFixed(2) + " " + yy.toFixed(2) + " Tm " + hexText(value) + " Tj ET");
  const rule = (yy: number) => commands.push("0.83 0.86 0.88 RG 0.6 w " + LEFT + " " + yy.toFixed(2) + " m " + (PAGE_W - RIGHT) + " " + yy.toFixed(2) + " l S");
  const nextPage = () => {
    if (pages.length + (commands.length ? 1 : 0) >= 40) throw new Error("PDF trop long");
    if (commands.length) pages.push(commands);
    commands = [];
    text(clean(input.agencyName).toUpperCase() + "  /  " + clean(input.title), LEFT, PAGE_H - 36, 8.5, "F2", "0.30 0.39 0.51");
    rule(PAGE_H - 44);
    y = PAGE_H - 70;
  };
  const ensure = (h: number) => { if (y - h < BOTTOM) nextPage(); };
  const paragraph = (value: string, size = 10.2, leading = 14.5, indent = 0, font: Font = "F1", rgb?: string) => {
    for (const row of fold(value, LINE_W - indent, size, font)) { ensure(leading + 2); text(row, LEFT + indent, y, size, font, rgb); y -= leading; }
  };

  nextPage();
  for (const raw of input.text.split("\n")) {
    const line = raw.trim();
    if (!line) { y -= 6; continue; }
    if (line.startsWith("# ")) { ensure(40); paragraph(line.slice(2), 16, 21, 0, "F2"); y -= 8; continue; }
    if (line.startsWith("## ")) { ensure(44); y -= 6; paragraph(line.slice(3), 11, 16, 0, "F2", "0.10 0.32 0.64"); y -= 2; continue; }
    if (/^[-•] /.test(line)) { ensure(18); text("•", LEFT + 2, y, 10.2, "F1", "0.14 0.49 1"); paragraph(line.slice(2), 10.2, 14.5, 14); continue; }
    paragraph(line);
    y -= 3;
  }

  // Certificat de signature, toujours sur une page à part.
  nextPage();
  paragraph("Certificat de signature électronique", 15, 20, 0, "F2");
  y -= 8;
  const facts: [string, string][] = [
    ["Document", input.title],
    ["Référence", input.requestId],
    ["Émis par", input.agencyName],
    ["Signataire désigné", `${input.signerName} <${input.signerEmail}>`],
    ["Nom saisi à la signature", input.signedName],
    ["Signé le", paris(input.signedAt)],
    ["Méthode", "Signature électronique simple : lien personnel reçu par e-mail + code à usage unique envoyé à la même adresse, consentement exprès"],
    ["Adresse IP", input.ip ?? "non transmise"],
    ["Navigateur", input.userAgent ?? "non transmis"],
    ["Empreinte SHA-256 du document", input.documentSha],
  ];
  for (const [label, value] of facts) {
    const values = fold(value, LINE_W - 170, 9.2, "F1");
    ensure(values.length * 13 + 8);
    text(label, LEFT, y, 9.2, "F2");
    values.forEach((row, i) => text(row, LEFT + 170, y - i * 13, 9.2));
    y -= values.length * 13 + 6;
  }
  y -= 10;
  paragraph("Journal des étapes", 11, 16, 0, "F2", "0.10 0.32 0.64");
  for (const event of input.events) paragraph(`${paris(event.at)}  -  ${EVENT_LABELS[event.kind] ?? event.kind}${event.ip ? `  (IP ${event.ip})` : ""}`, 8.8, 13);
  y -= 10;
  paragraph("L’empreinte SHA-256 est calculée sur le titre, le texte intégral ci-avant et l’adresse du signataire, tels que présentés au signataire au moment où le code lui a été envoyé. Toute modification du texte change l’empreinte. Le journal ci-dessus est conservé par l’émetteur sans possibilité de modification.", 8.5, 12.5, 0, "F1", "0.43 0.47 0.53");

  pages.push(commands);
  pages.forEach((cmds, i) => {
    cmds.push("0.83 0.86 0.88 RG 0.6 w " + LEFT + " 51 m " + (PAGE_W - RIGHT) + " 51 l S");
    cmds.push("0.43 0.47 0.53 rg BT /F1 7.5 Tf 1 0 0 1 " + LEFT + " 36 Tm " + hexText(`Signé électroniquement le ${paris(input.signedAt)}  |  SHA-256 ${input.documentSha.slice(0, 24)}…  |  Page ${i + 1}/${pages.length}`) + " Tj ET");
  });
  return assemblePdf(pages, input.title);
}
