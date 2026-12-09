import { geogridSummary, type GeogridSnapshot } from "@/lib/local-geogrid/model";

// Phrase en clair au-dessus d'une carte Google Maps, et repère de fiabilité (date et méthode du relevé).
const fr = (value: number) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 }).format(value);
const day = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(new Date(iso));
const place = (rank: number) => (rank === 1 ? "1er" : `${rank}e`);

export function GeogridSummaryText({ grid, clientName, now = new Date() }: { grid: GeogridSnapshot; clientName?: string; now?: Date }) {
  const s = geogridSummary(grid, now);
  const name = clientName?.trim() || "le client", Name = name.charAt(0).toUpperCase() + name.slice(1);
  const age = s.ageDays === 0 ? " (aujourd'hui)" : s.ageDays === 1 ? " (hier)" : ` (il y a ${s.ageDays} jours)`;
  const sentences: string[] = [];
  if (s.centerRank !== undefined) sentences.push(s.centerRank === null ? `Quelqu'un qui cherche « ${grid.keyword} » près de la fiche ne voit pas ${name} dans les 20 premiers résultats.` : `Quelqu'un qui cherche « ${grid.keyword} » près de la fiche voit ${name} ${place(s.centerRank)}.`);
  if (!s.found) sentences.push(`${Name} n'apparaît dans les 20 premiers depuis aucun des ${s.measured} points relevés.`);
  else {
    sentences.push(s.top3 ? `${Name} est dans les 3 premiers sur ${s.top3} des ${s.measured} points relevés${s.top3Km ? `, jusqu'à ${fr(s.top3Km)} km ${grid.center.origin === "listing" ? "de la fiche" : "du centre de la zone"} environ` : ""}.` : `${Name} n'est dans les 3 premiers sur aucun point.`);
    if (s.found < s.measured) sentences.push(`Plus loin${s.foundKm && s.foundKm !== s.top3Km ? ` (au-delà de ${fr(s.foundKm)} km environ)` : ""}, il n'apparaît plus dans les 20 premiers.`);
  }
  if (s.unanswered) sentences.push(`Sur ${s.unanswered} des ${grid.cells.length} points (marqués « ? »), Google n'a affiché aucune fiche pour cette recherche : ces points ne sont pas comptés.`);
  return (
    <div className="mt-2 space-y-1">
      <p className="text-sm">{sentences.join(" ")}</p>
      <p className="text-xs text-muted">
        Résultats Google Maps réels relevés le {day(grid.checkedAt)}{age}, recherche sur téléphone simulée depuis chaque point. Fiable pour savoir où {name} est visible ; la place exacte peut bouger d&apos;une personne ou d&apos;un jour à l&apos;autre.
      </p>
    </div>
  );
}
