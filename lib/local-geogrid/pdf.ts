// PDF « Carte des concurrents » : cartes du pack local Google Maps (top 3 par point, place du client, annonces Maps) et
// comparatif des annonces Google relevées sur les recherches du client. Rendu PUR à partir des relevés archivés, aucune
// donnée inventée : ce qui manque est écrit comme manquant. Mêmes primitives PDF que les rapports (Helvetica, WinAnsi).
import { assemblePdf, BOTTOM, clean, escapeFile, fold, hexText, LEFT, LINE_W, MAX_PAGES, PAGE_H, PAGE_W, RIGHT, textWidth, type Font } from "@/lib/reports/pdf";
import { advertiserStats, geogridCenterLabel, rivalStats, type GeogridSnapshot } from "./model";
import type { RanksReport } from "@/lib/competitor-ranks/model";
import { adsMapSentence, type AdsMapReport } from "@/lib/ads-map/model";

const INK = "0.14 0.18 0.24", MUTED = "0.43 0.47 0.53", ACCENT = "0.14 0.49 1", NAVY = "0.035 0.065 0.11", SOFT = "0.95 0.97 0.99", RULE = "0.83 0.86 0.88";
/** Mêmes teintes que l'écran (chart-1 à chart-6), puis gris pour les suivants ; blanc = le client est 1er. */
const PALETTE = ["0.14 0.49 1", "0.55 0.36 0.96", "0.96 0.25 0.37", "0.06 0.73 0.51", "0.96 0.62 0.04", "0.85 0.27 0.94"];
const OTHER = "0.36 0.44 0.54", UNKNOWN = "0.88 0.90 0.93";
/** Place du client : top 3, 4e-10e, 11e-20e, absent des 20 premiers. */
const GOOD = "0.09 0.64 0.35", FAIR = "0.95 0.58 0.05", POOR = "0.86 0.24 0.22", ABSENT = "0.55 0.58 0.63";
const f2 = (v: number) => v.toFixed(2);
const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }).format(new Date(iso));
const fr = (v: number, digits = 1) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: digits }).format(v).replace(/ | /g, " ");

export type CompetitorMapPdfInput = {
  clientName: string; generatedAt: Date;
  grids: GeogridSnapshot[];
  located: { query: string; checkedAt: string; found: { name: string } | null } | null;
  ranks: RanksReport | null;
  /** Carte des annonces Google (absente = page non imprimée). */
  adsMap?: AdsMapReport | null;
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

  const circle = (cx: number, cy: number, r: number, fill: string | null, stroke?: string, width = 0.8) => {
    const k = 0.5523 * r;
    const path = `${f2(cx + r)} ${f2(cy)} m ${f2(cx + r)} ${f2(cy + k)} ${f2(cx + k)} ${f2(cy + r)} ${f2(cx)} ${f2(cy + r)} c ${f2(cx - k)} ${f2(cy + r)} ${f2(cx - r)} ${f2(cy + k)} ${f2(cx - r)} ${f2(cy)} c ${f2(cx - r)} ${f2(cy - k)} ${f2(cx - k)} ${f2(cy - r)} ${f2(cx)} ${f2(cy - r)} c ${f2(cx + k)} ${f2(cy - r)} ${f2(cx + r)} ${f2(cy - k)} ${f2(cx + r)} ${f2(cy)} c`;
    cmds.push(`${fill ? `${fill} rg ` : ""}${stroke ? `${stroke} RG ${width} w ` : ""}${path} ${fill && stroke ? "B" : fill ? "f" : "S"}`);
  };
  const mapped = input.grids.filter((grid) => grid.rivals && grid.podium);

  // Page 1 : l'essentiel en chiffres, lisible par le client sans connaître l'outil.
  nextPage();
  text("Votre visibilité sur Google Maps", LEFT, y, 20, "F2", INK); y -= 24;
  text("face à vos concurrents", LEFT, y, 20, "F2", "0.10 0.32 0.64"); y -= 22;
  paragraph("Nous avons fait la recherche Google Maps depuis une grille de points autour de votre fiche, comme un client qui cherche sur son téléphone depuis chez lui. Chaque point dit si vous apparaissez dans les 3 premiers résultats (le « pack local », celui qui reçoit la grande majorité des appels) et qui est classé 1er. Tous les chiffres viennent de ces relevés : rien n'est estimé.", 9.8, 14, 0, "F1", MUTED);
  y -= 8;
  if (input.located && !input.located.found) { paragraph(`Fiche Google du client introuvable sur Google Maps en cherchant « ${input.located.query} » : les cartes sont centrées sur les concurrents.`, 9.5, 13.5, 0, "F2", "0.80 0.20 0.18"); y -= 4; }
  if (!mapped.length) { heading("Pack local Google Maps", 20); paragraph("Aucune carte des concurrents relevée pour ce client.", 10, 14, 0, "F1", MUTED); }
  for (const grid of mapped) {
    const measured = grid.cells.length - grid.failed.length, first = grid.cells.filter((rank) => rank === 1).length;
    const leader = rivalStats(grid).map((rival, i) => ({ ...rival, i })).sort((a, b) => b.first - a.first)[0];
    ensure(112);
    rect(LEFT, y - 98, LINE_W, 108, SOFT);
    rect(LEFT, y - 98, 3, 108, ACCENT);
    text(fold(`Recherche « ${grid.keyword} »`, LINE_W - 28, 12, "F2")[0], LEFT + 16, y - 8, 12, "F2", INK);
    const tiles: [string, string][] = [[`${grid.top3}/${measured}`, "points où vous êtes dans le top 3"], [`${first}/${measured}`, "points où vous êtes 1er"], [grid.average === null ? "—" : fr(grid.average), "position moyenne quand vous apparaissez"]];
    const tw = (LINE_W - 32) / 3;
    tiles.forEach(([value, label], i) => {
      const tx = LEFT + 16 + i * tw;
      text(value, tx, y - 42, 22, "F2", i === 0 ? "0.10 0.32 0.64" : INK);
      fold(label, tw - 14, 8, "F1").slice(0, 2).forEach((row, r) => text(row, tx, y - 56 - r * 10, 8, "F1", MUTED));
    });
    if (leader && leader.first) text(fold(`Concurrent le plus souvent 1er : ${leader.name} (${leader.first} point${leader.first > 1 ? "s" : ""} sur ${measured})`, LINE_W - 32, 8.6, "F2")[0], LEFT + 16, y - 86, 8.6, "F2", INK);
    y -= 122;
  }
  if (mapped.length) {
    y -= 4;
    paragraph("Les pages suivantes montrent, pour chaque recherche, deux cartes de la même zone : à gauche votre position depuis chaque point, à droite le concurrent classé 1er au même endroit. Puis la liste de ces concurrents et les annonces payantes vues sur Google.", 9, 13, 0, "F1", MUTED);
  }

  // Une page par recherche : deux cartes côte à côte, puis les concurrents et les annonces Maps.
  for (const grid of mapped) {
    nextPage();
    const size = grid.size, gap = 18, side = (LINE_W - gap) / 2, cell = side / size;
    const measured = grid.cells.length - grid.failed.length, failed = new Set(grid.failed);
    const stats = rivalStats(grid), ads = advertiserStats(grid);
    heading(`Recherche « ${grid.keyword} »`, 0);
    paragraph(`Relevé du ${day(grid.checkedAt)} · ${size} × ${size} = ${grid.cells.length} points espacés de ${fr(grid.spacingKm)} km, soit une zone de ${fr((size - 1) * grid.spacingKm)} × ${fr((size - 1) * grid.spacingKm)} km ${geogridCenterLabel(grid.center, "votre fiche Google")}.`, 8.8, 12.5, 0, "F1", MUTED);
    y -= 10;
    text("Votre position depuis chaque point", LEFT, y, 9.6, "F2", INK);
    text("Le concurrent classé 1er depuis chaque point", LEFT + side + gap, y, 9.6, "F2", INK);
    y -= 8;
    const top = y, maps = [LEFT, LEFT + side + gap];
    for (const x0 of maps) {
      rect(x0, top - side, side, side, "0.96 0.97 0.98");
      for (let k = 1; k < size; k++) {
        cmds.push(`0.90 0.92 0.94 RG 0.4 w ${f2(x0 + k * cell)} ${f2(top - side)} m ${f2(x0 + k * cell)} ${f2(top)} l S`);
        cmds.push(`0.90 0.92 0.94 RG 0.4 w ${f2(x0)} ${f2(top - k * cell)} m ${f2(x0 + side)} ${f2(top - k * cell)} l S`);
      }
      cmds.push(`${RULE} RG 0.6 w ${f2(x0)} ${f2(top - side)} ${f2(side)} ${f2(side)} re S`);
    }
    const r = cell * 0.4;
    grid.cells.forEach((rank, i) => {
      const row = Math.floor(i / size), col = i % size, cy = top - (row + 0.5) * cell, unknown = failed.has(i);
      // Carte de gauche : position du client.
      const cx = LEFT + (col + 0.5) * cell;
      const band = unknown ? UNKNOWN : rank === null ? ABSENT : rank <= 3 ? GOOD : rank <= 10 ? FAIR : POOR;
      circle(cx, cy, r, band, "1 1 1", 1);
      centered(unknown ? "?" : rank === null ? "20+" : String(rank), cx, cy - (rank === null ? 2.6 : 3.4), rank === null ? 7 : 9.5, "F2", unknown ? INK : "1 1 1");
      // Carte de droite : fiche classée 1re.
      const rx = LEFT + side + gap + (col + 0.5) * cell, lead = grid.podium![i]?.[0];
      if (unknown) { circle(rx, cy, r, UNKNOWN, "1 1 1", 1); centered("?", rx, cy - 3.4, 9.5, "F2", INK); }
      else if (rank === 1) { circle(rx, cy, r, NAVY, "1 1 1", 1); centered("Vous", rx, cy - 2.4, 6.8, "F2", "1 1 1"); }
      else if (lead === undefined) circle(rx, cy, r * 0.45, UNKNOWN);
      else { circle(rx, cy, r, PALETTE[lead] ?? OTHER, "1 1 1", 1); centered(String(lead + 1), rx, cy - 3.4, 9.5, "F2", "1 1 1"); }
    });
    if (grid.center.origin === "listing") for (const x0 of maps) circle(x0 + side / 2, top - side / 2, r + 3.2, null, ACCENT, 1.6);
    // Échelle et nord sous chaque carte, puis légendes.
    y = top - side - 12;
    for (const x0 of maps) {
      cmds.push(`${INK} RG 1 w ${f2(x0)} ${f2(y)} m ${f2(x0 + cell)} ${f2(y)} l S ${f2(x0)} ${f2(y - 2)} m ${f2(x0)} ${f2(y + 2)} l S ${f2(x0 + cell)} ${f2(y - 2)} m ${f2(x0 + cell)} ${f2(y + 2)} l S`);
      text(`${fr(grid.spacingKm)} km entre deux points`, x0 + cell + 5, y - 2.6, 7.4, "F1", MUTED);
      const nx = x0 + side - 4;
      cmds.push(`${INK} rg ${f2(nx)} ${f2(y + 5)} m ${f2(nx - 3.5)} ${f2(y - 5)} l ${f2(nx)} ${f2(y - 2.5)} l ${f2(nx + 3.5)} ${f2(y - 5)} l f`);
      text("N", nx - 13, y - 2.6, 7.4, "F2", INK);
    }
    y -= 15;
    const legend = (items: readonly (readonly [string | null, string])[], x0: number) => {
      let lx = x0;
      for (const [color, label] of items) {
        if (color) { circle(lx + 4, y + 2.4, 4, color); lx += 11; }
        text(label, lx, y, 7.2, "F1", MUTED); lx += textWidth(label, 7.2, "F1") + 12;
      }
    };
    legend([[GOOD, "top 3"], [FAIR, "4e à 10e"], [POOR, "11e à 20e"], [ABSENT, "au-delà de la 20e"]], LEFT);
    legend([[NAVY, "vous êtes 1er"], [null, "couleur et n° = concurrent de la liste"]], LEFT + side + gap);
    y -= 13;
    paragraph(`Chiffre de gauche = votre place dans les résultats Google Maps depuis ce point. Petit point clair = aucune fiche classée depuis ce point${grid.center.origin === "listing" ? " ; cercle bleu = l'emplacement de votre fiche" : ""}.`, 7.6, 10.5, 0, "F1", MUTED);
    y -= 8;

    // Concurrents, sur deux colonnes.
    heading("Vos concurrents dans le top 3", 40);
    if (!stats.length) paragraph("Aucun concurrent relevé dans le top 3 sur cette zone.", 9, 12.5, 0, "F1", MUTED);
    const colW = (LINE_W - 16) / 2, rowH = 27, rows = Math.ceil(stats.length / 2);
    ensure(Math.min(rows, 6) * rowH);
    const listTop = y;
    stats.forEach((rival, i) => {
      const col = i < rows ? 0 : 1, row = col ? i - rows : i, x = LEFT + col * (colW + 16), yy = listTop - row * rowH;
      circle(x + 6, yy + 3, 6, PALETTE[i] ?? OTHER);
      centered(String(i + 1), x + 6, yy + 0.6, 7, "F2", "1 1 1");
      text(fold(rival.name, colW - 18, 8.6, "F2")[0], x + 17, yy, 8.6, "F2", INK);
      const meta = `${rival.first ? `1er sur ${rival.first} point${rival.first > 1 ? "s" : ""}` : "jamais 1er"} · top 3 sur ${rival.top3}/${measured}${rival.rating !== null ? ` · ${fr(rival.rating)}/5` : ""}${rival.reviews !== null ? ` (${rival.reviews} avis)` : ""}${rival.distanceKm !== null ? ` · à ${fr(rival.distanceKm)} km` : ""}`;
      text(fold(meta, colW - 18, 7.4)[0], x + 17, yy - 10.5, 7.4, "F1", MUTED);
    });
    y = listTop - rows * rowH - 4;

    heading("Annonces payantes sur Google Maps", 30);
    if (ads.length) for (const ad of ads) {
      ensure(14);
      text(fold(`${ad.name}${ad.domain ? ` · ${ad.domain}` : ""}`, LINE_W - 140, 9, "F2")[0], LEFT, y, 9, "F2", INK);
      const label = `vue sur ${ad.points}/${measured} point${ad.points > 1 ? "s" : ""}`;
      text(label, PAGE_W - RIGHT - textWidth(label, 8.6, "F1"), y, 8.6, "F1", MUTED);
      y -= 13;
    }
    else paragraph(`Aucune annonce Google Maps vue sur les ${measured} points relevés.`, 9, 12.5, 0, "F1", MUTED);
    y -= 8;
  }

  // Carte des annonces Google : une mini-carte par recherche, puis les annonceurs et leur présence.
  const adsMap = input.adsMap;
  if (adsMap && adsMap.keywords.length) {
    nextPage();
    heading("Qui fait de la publicité Google, et où", 0);
    paragraph(`Relevé du ${day(adsMap.postedAt)} · chaque recherche posée à Google depuis ${adsMap.size} × ${adsMap.size} points espacés de ${fr(adsMap.spacingKm)} km (zone de ${fr((adsMap.size - 1) * adsMap.spacingKm)} × ${fr((adsMap.size - 1) * adsMap.spacingKm)} km ${geogridCenterLabel(adsMap.center, "votre fiche Google")}), sur ordinateur. Chiffre = nombre d'annonces Google Ads vues depuis ce point.`, 8.8, 12.5, 0, "F1", MUTED);
    y -= 10;
    const count = adsMap.keywords.length, gap = 14, side = Math.min(170, (LINE_W - gap * (count - 1)) / count), cell = side / adsMap.size, r = cell * 0.36;
    ensure(side + 40);
    adsMap.keywords.forEach((row, k) => text(fold(`« ${row.keyword} »`, side, 9, "F2")[0], LEFT + k * (side + gap), y, 9, "F2", INK));
    y -= 8;
    const top = y;
    adsMap.keywords.forEach((row, k) => {
      const x0 = LEFT + k * (side + gap);
      rect(x0, top - side, side, side, "0.96 0.97 0.98");
      cmds.push(`${RULE} RG 0.6 w ${f2(x0)} ${f2(top - side)} ${f2(side)} ${f2(side)} re S`);
      row.cells.forEach((c, i) => {
        const cx = x0 + ((i % adsMap.size) + 0.5) * cell, cy = top - (Math.floor(i / adsMap.size) + 0.5) * cell;
        if (!c) { circle(cx, cy, r * 0.8, UNKNOWN); centered("?", cx, cy - 3, 8, "F2", INK); return; }
        const total = c.ads.length + (c.client !== null ? 1 : 0);
        if (!total) { circle(cx, cy, r * 0.35, ABSENT); return; }
        circle(cx, cy, r, c.client !== null ? GOOD : POOR, "1 1 1", 1);
        centered(String(total), cx, cy - 3.4, 9.5, "F2", "1 1 1");
      });
    });
    y = top - side - 14;
    let lx = LEFT;
    for (const [color, label] of [[GOOD, "votre annonce est affichée"], [POOR, "seuls des concurrents s'affichent"], [ABSENT, "aucune annonce"], [UNKNOWN, "point non relevé"]] as const) {
      circle(lx + 4, y + 2.4, 4, color); lx += 11; text(label, lx, y, 7.2, "F1", MUTED); lx += textWidth(label, 7.2, "F1") + 12;
    }
    y -= 18;
    for (const row of adsMap.keywords) { paragraph(adsMapSentence(row, adsMap, client), 9, 12.5); y -= 2; }
    y -= 6;
    heading("Annonceurs vus", 40);
    const total = adsMap.totals.measured;
    const share = (n: number) => (total ? `${fr((n / total) * 100, 0)} %` : "—");
    const line = (name: string, value: string, keywords: string, bold: boolean) => {
      const lines = fold(keywords, LINE_W - 250, 8.4);
      ensure(lines.length * 11 + 6);
      text(fold(name, 170, 8.8, "F2")[0], LEFT + 6, y, 8.8, "F2", bold ? "0.10 0.32 0.64" : INK);
      text(value, LEFT + 182, y, 8.8, bold ? "F2" : "F1", INK);
      lines.forEach((l, i) => text(l, LEFT + 250, y - i * 11, 8.4, "F1", MUTED));
      y -= lines.length * 11 + 4;
      cmds.push(`${RULE} RG 0.4 w ${LEFT} ${f2(y + 7)} m ${PAGE_W - RIGHT} ${f2(y + 7)} l S`);
    };
    ensure(20); rect(LEFT, y - 4, LINE_W, 15, SOFT);
    text("ANNONCEUR", LEFT + 6, y, 7.6, "F2", MUTED); text("PRÉSENCE", LEFT + 182, y, 7.6, "F2", MUTED); text("RECHERCHES", LEFT + 250, y, 7.6, "F2", MUTED); y -= 16;
    line(`${client} (vous)`, `${share(adsMap.totals.client)} (${adsMap.totals.client}/${total})`, adsMap.keywords.filter((row) => row.client).map((row) => row.keyword).join(", ") || "aucune", true);
    for (const ad of adsMap.advertisers.slice(0, 15)) line(ad.domain, `${share(ad.points)} (${ad.points}/${total})`, ad.keywords.join(", "), false);
    y -= 4;
    paragraph("Présence = part des points relevés (toutes recherches confondues) où l'annonce s'affiche. Relevé à un moment donné : l'affichage d'une annonce dépend du budget restant, de l'heure et des enchères. C'est une tendance fiable, pas une photo exacte de chaque recherche.", 7.8, 11, 0, "F1", MUTED);
    y -= 8;
  }

  heading("Annonces Google sur la recherche classique", 40);
  const ranks = input.ranks;
  if (!ranks) paragraph("Aucun relevé des annonces Google pour ce client.", 10, 14, 0, "F1", MUTED);
  else {
    paragraph(`Relevé du ${day(ranks.checkedAt)} · ${ranks.keywords.length} recherche(s) : ${ranks.keywords.map((row) => `« ${row.keyword} »`).join(", ")}${ranks.localized === true ? " · recherches faites depuis la zone du client" : ranks.localized === false ? " · recherches faites depuis la France : les annonces ciblées sur la ville du client n'y apparaissent pas" : ""}.`, 8.8, 12.5, 0, "F1", MUTED);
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
  }

  if (cmds.length) pages.push(cmds);
  pages.forEach((page, i) => {
    page.push(`${RULE} RG 0.6 w ${LEFT} 51 m ${PAGE_W - RIGHT} 51 l S`);
    page.push(`${MUTED} rg BT /F1 8 Tf 1 0 0 1 ${LEFT} 36 Tm ${hexText(`CODE-V OS · carte des concurrents · ${client} · page ${i + 1}/${pages.length}`)} Tj ET`);
  });
  return assemblePdf(pages, `Carte des concurrents · ${client}`);
}
