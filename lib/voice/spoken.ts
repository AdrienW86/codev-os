// Texte réellement lu à voix haute : sans liens ni balisage, coupé à une fin de phrase (pur, testable).
export const MAX_SPOKEN_CHARS = 700;

export function spokenText(text: string, max = MAX_SPOKEN_CHARS): string {
  const clean = text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "), cut.lastIndexOf(" : "));
  if (end >= max * 0.4) return cut.slice(0, end + 1).trim();
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > 0 ? space : max).trim()}…`;
}
