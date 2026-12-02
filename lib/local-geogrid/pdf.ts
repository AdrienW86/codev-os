// PDF « Carte des concurrents » : cartes du pack local Google Maps (top 3 par point, place du client, annonces Maps) et
// comparatif des annonces Google relevées sur les recherches du client. Rendu PUR à partir des relevés archivés, aucune
// donnée inventée : ce qui manque est écrit comme manquant. Mêmes primitives PDF que les rapports (Helvetica, WinAnsi).
import { assemblePdf, BOTTOM, clean, escapeFile, fold, hexText, LEFT, LINE_W, MAX_PAGES, PAGE_H, PAGE_W, RIGHT, textWidth, type Font } from "@/lib/reports/pdf";
import { advertiserStats, rivalStats, type GeogridSnapshot } from "./model";
import type { RanksReport } from "@/lib/competitor-ranks/model";

const INK = "0.14 0.18 0.24", MUTED = "0.43 0.47 0.53", ACCENT = "0.14 0.49 1", NAVY = "0.035 0.065 0.11", SOFT = "0.95 0.97 0.99", RULE = "0.83 0.86 0.88";
/** Mêmes teintes que l'écran (chart-1 à chart-6), puis gris pour les suivants ; blanc = le client est 1er. */
const PALETTE = ["0.14 0.49 1", "0.55 0.36 0.96", "0.96 0.25 0.37", "0.06 0.73 0.51", "0.96 0.62 0.04", "0.85 0.27 0.94"];
const OTHER = "0.36 0.44 0.54", UNKNOWN = "0.88 0.90 0.93", CLIENT = "1 1 1";
const f2 = (v: number) => v.toFixed(2);
const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }).format(new Date(iso));
const fr = (v: number, digits = 1) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: digits }).format(v).replace(/ | /g, " ");

export type CompetitorMapPdfInput = {
  clientName: string; generatedAt: Date;
  grids: GeogridSnapshot[];
  located: { query: string; checkedAt: string; found: { name: string } | null } | null;
  ranks: RanksReport | null;
};

export const competitorMapPdfFilename = (clientName: string, at: Date) => `carte-concurrents-${escapeFile(clientName) || "client"}-${at.toISOString().slice(0, 10)}.pdf`;

export function renderCompetitorMapPdf(input: CompetitorMapPdfInput): Buffer {
  const client = clean(input.clientName).slice(0, 120) || "Client";
  const pages: string[][] = [];
  let cmds: string[] = [];
  let y = 0;
  const text = (value: string, x: number, yy: number, size: number, font: Font = "F1", rgb = INK) => cmds.push(`${rgb} rg BT /${font} ${size} Tf 1 0 0 1 ${f2(x)} ${f2(yy)} Tm ${hexText(value)} Tj ET`);
  const centered = (value: string, cx: number, yy: number, size: number, font: Font = "F1", rgb = INK) => text(value, cx - textWidth(value, size, font) / 2, yy, size, font, rgb);
  const rect = (x: number, yy: number, w: number, h: number, rgb: string) => cmds.push(`${rgb} rg ${f2(x)} ${f2(yy)} ${f2(w)} ${f2(h)} re f`);
  const nextPage = () => {
    if (pages.length + (cmds.length ? 1 : 0) >= MAX_PAGES) throw new Error("PDF trop long");
    if (cmds.length) pages.push(cmds);
    cmds = [];
    rect(0, PAGE_H - 66, PAGE_W, 66, NAVY);
    rect(0, PAGE_H - 66, PAGE_W, 3, ACCENT);
    text("CODE-V  /  CARTE DES CONCURRENTS", LEFT, PAGE_H - 28, 12, "F2", "1 1 1");
    text(fold(`${client} · édité le ${day(input.generatedAt.toISOString())}`, LINE_W, 9.5)[0], LEFT, PAGE_H - 46, 9.5, "F1", "0.85 0.89 0.94");
    y = PAGE_H - 98;
  };
  const ensure = (h: number) => { if (y - h < BOTTOM) nextPage(); };
  const paragraph = (value: string, size = 9.5, leading = 13.5, indent = 0, font: Font = "F1", rgb = INK, width = LINE_W) => {
    for (const row of fold(value, width - indent, size, font)) { ensure(leading + 2); text(row, LEFT + indent, y, size, font, rgb); y -= leading; }
  };
  const heading = (value: string, following: number) => {
    ensure(26 + following);
    text(clean(value).toUpperCase(), LEFT, y, 10.5, "F2", "0.10 0.32 0.64");
    y -= 9;
    cmds.push(`${ACCENT} RG 1.2 w ${LEFT} ${f2(y)} m ${LEFT + 28} ${f2(y)} l S`);
    y -= 16;
  };

  nextPage();
  paragraph("Positions relevées sur Google Maps depuis une grille de points autour de la fiche du client (recherche faite depuis chaque point, téléphone, 20 premières fiches), et annonces Google vues sur ses recherches. Rien n'est estimé : un point ou une recherche non relevé est indiqué comme tel.", 9.5, 13.5, 0, "F1", MUTED);
  y -= 6;
  if (input.located && !input.located.found) { paragraph(`Fiche Google du client introuvable sur Google Maps en cherchant « ${input.located.query} » : les cartes sont centrées sur les concurrents.`, 9.5, 13.5, 0, "F2", "0.80 0.20 0.18"); y -= 4; }

  const mapped = input.grids.filter((grid) => grid.rivals && grid.podium);
  if (!mapped.length) { heading("Pack local Google Maps", 20); paragraph("Aucune carte des concurrents relevée pour ce client.", 10, 14, 0, "F1", MUTED); }
  for (const grid of mapped) {
    const size = grid.size, side = 228, cell = side / size, measured = grid.cells.length - grid.failed.length, failed = new Set(grid.failed);
    const stats = rivalStats(grid), ads = advertiserStats(grid);
    heading(`Pack local Google Maps · « ${grid.keyword} »`, side + 64);
    paragraph(`Relevé du ${day(grid.checkedAt)} · ${size} × ${size} points sur ${fr((size - 1) * grid.spacingKm)} km · ${grid.center.origin === "listing" ? "centré sur la fiche du client" : "centré sur les concurrents (fiche non localisée)"} · client dans le top 3 sur ${grid.top3}/${measured} points, présent sur ${grid.found}, position moyenne ${grid.average === null ? "—" : fr(grid.average)}.`, 8.8, 12.5, 0, "F1", MUTED);
    y -= 6;
    ensure(side + 10);
    const top = y, x0 = LEFT;
    grid.cells.forEach((rank, i) => {
      const row = Math.floor(i / size), col = i % size, leader = grid.podium![i]?.[0];
      const unknown = failed.has(i), mine = rank === 1;
      const fill = unknown ? UNKNOWN : mine ? CLIENT : leader === undefined ? OTHER : PALETTE[leader] ?? OTHER;
      const cx = x0 + col * cell, cy = top - (row + 1) * cell;
      rect(cx + 1, cy + 1, cell - 2, cell - 2, fill);
      if (mine) cmds.push(`${INK} RG 0.8 w ${f2(cx + 1.4)} ${f2(cy + 1.4)} ${f2(cell - 2.8)} ${f2(cell - 2.8)} re S`);
      centered(unknown ? "?" : rank === null ? "–" : String(rank), cx + cell / 2, cy + cell / 2 - 3.5, 10, "F2", mine || unknown ? INK : "1 1 1");
    });
    if (grid.center.origin === "listing") { const c = x0 + Math.floor(size / 2) * cell, cy = top - (Math.floor(size / 2) + 1) * cell; cmds.push(`${ACCENT} RG 2 w ${f2(c + 0.5)} ${f2(cy + 0.5)} ${f2(cell - 1)} ${f2(cell - 1)} re S`); }
    // Liste des concurrents à droite de la grille.
    const lx = x0 + side + 16, lw = LINE_W - side - 16;
    let ly = top - 4;
    stats.forEach((rival, i) => {
      if (ly < top - side - 2) return;
      rect(lx, ly - 2, 8, 8, PALETTE[i] ?? OTHER);
      text(String(i + 1), lx + (i + 1 >= 10 ? 0.6 : 2.2), ly - 0.2, 6, "F2", "1 1 1");
      text(fold(rival.name, lw - 14, 8.2, "F2")[0], lx + 13, ly, 8.2, "F2", INK);
      const meta = `${rival.first ? `1er sur ${rival.first} pt` : "jamais 1er"} · top 3 sur ${rival.top3}/${measured}${rival.rating !== null ? ` · ${fr(rival.rating)}/5` : ""}${rival.reviews !== null ? ` · ${rival.reviews} avis` : ""}${rival.distanceKm !== null ? ` · ${fr(rival.distanceKm)} km` : ""}`;
      text(fold(meta, lw - 14, 7.2)[0], lx + 13, ly - 9, 7.2, "F1", MUTED);
      ly -= 18.5;
    });
    if (!stats.length) text("Aucun concurrent relevé dans le top 3.", lx, ly, 8.5, "F1", MUTED);
    y = top - side - 14;
    paragraph("Couleur d'une case = fiche classée 1re depuis ce point (numéro de la liste, gris = n° 7 ou suivant) ; case blanche = le client est 1er ; chiffre = place du client (« – » au-delà de la 20e, « ? » point non relevé) ; case cerclée de bleu = fiche du client.", 7.6, 10.5, 0, "F1", MUTED);
    y -= 4;
    if (ads.length) paragraph(`Annonces Google Maps vues : ${ads.map((ad) => `${ad.name}${ad.domain ? ` (${ad.domain})` : ""} sur ${ad.points}/${measured} points`).join(" ; ")}.`, 8.8, 12.5);
    else paragraph(`Aucune annonce Google Maps vue sur les ${measured} points relevés.`, 8.8, 12.5, 0, "F1", MUTED);
    y -= 12;
  }

  heading("Annonces Google sur les recherches du client", 40);
  const ranks = input.ranks;
  if (!ranks) paragraph("Aucun relevé des annonces Google pour ce client.", 10, 14, 0, "F1", MUTED);
  else {
    paragraph(`Relevé du ${day(ranks.checkedAt)} · ${ranks.keywords.length} recherche(s) ${ranks.localized === true ? " · recherches faites depuis la zone du client" : ranks.localized === false ? " · recherches faites depuis la France : les annonces ciblées sur la ville du client n'y apparaissent pas" : ""}.`, 8.8, 12.5, 0, "F1", MUTED);
    y -= 4;
    const measured = ranks.keywords.filter((row) => row.measured);
    const advertisers = new Map<string, Set<string>>();
    for (const row of measured) for (const ad of row.ads) advertisers.set(ad.domain, (advertisers.get(ad.domain) ?? new Set()).add(row.keyword));
    if (!measured.length) paragraph("Aucune recherche relevée.", 9.5, 13.5, 0, "F1", MUTED);
    else if (!advertisers.size) paragraph(`Aucune annonce Google vue sur les ${measured.length} recherche(s) relevée(s).`, 9.5, 13.5);
    else {
      const rows = [...advertisers.entries()].sort((a, b) => b[1].size - a[1].size);
      const colW = [170, LINE_W - 170];
      ensure(20); rect(LEFT, y - 4, LINE_W, 15, SOFT);
      text("ANNONCEUR", LEFT + 6, y, 7.6, "F2", MUTED); text("RECHERCHES OÙ SON ANNONCE APPARAÎT", LEFT + colW[0] + 6, y, 7.6, "F2", MUTED); y -= 16;
      for (const [domain, keywords] of rows) {
        const lines = fold([...keywords].join(", "), colW[1] - 12, 8.6);
        ensure(lines.length * 11.5 + 6);
        text(fold(domain, colW[0] - 12, 8.6, "F2")[0], LEFT + 6, y, 8.6, "F2", INK);
        lines.forEach((line, i) => text(line, LEFT + colW[0] + 6, y - i * 11.5, 8.6, "F1", INK));
        y -= lines.length * 11.5 + 4;
        cmds.push(`${RULE} RG 0.4 w ${LEFT} ${f2(y + 7)} m ${PAGE_W - RIGHT} ${f2(y + 7)} l S`);
      }
      y -= 6;
      heading("Textes des annonces", 30);
      const seen = new Set<string>();
      for (const row of measured) for (const ad of row.ads) {
        const key = `${ad.domain}|${ad.title}`; if (seen.has(key) || seen.size >= 15) continue; seen.add(key);
        paragraph(`${ad.title ?? "Annonce sans titre lisible"} — ${ad.domain} · « ${row.keyword} »`, 9, 12.5, 0, "F2");
        if (ad.description) paragraph(ad.description, 8.6, 12, 8, "F1", MUTED);
        y -= 3;
      }
    }
    y -= 4;
    const auction = ranks.auction;
    if (auction.status === "ok" && auction.rows.length) {
      heading("Auction Insights (compte Google Ads du client)", 30);
      paragraph(`Du ${auction.periodStart} au ${auction.periodEnd}.`, 8.8, 12.5, 0, "F1", MUTED);
      for (const row of auction.rows) paragraph(`${row.domain === "vous" ? "Le client" : row.domain} : part d'impressions ${row.impressionShare === null ? "—" : `${fr(row.impressionShare * 100, 0)} %`}${row.domain === "vous" ? "" : ` · chevauchement ${row.overlapRate === null ? "—" : `${fr(row.overlapRate * 100, 0)} %`} · au-dessus du client ${row.positionAboveRate === null ? "—" : `${fr(row.positionAboveRate * 100, 0)} %`}`}`, 9, 12.5);
    }
    for (const gap of ranks.gaps) paragraph(`• ${gap}`, 8.6, 12, 0, "F1", MUTED);
  }

  if (cmds.length) pages.push(cmds);
  pages.forEach((page, i) => {
    page.push(`${RULE} RG 0.6 w ${LEFT} 51 m ${PAGE_W - RIGHT} 51 l S`);
    page.push(`${MUTED} rg BT /F1 8 Tf 1 0 0 1 ${LEFT} 36 Tm ${hexText(`CODE-V OS · carte des concurrents · ${client} · page ${i + 1}/${pages.length}`)} Tj ET`);
  });
  return assemblePdf(pages, `Carte des concurrents · ${client}`);
}
