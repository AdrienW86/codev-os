// Agent Citations locales : présence et cohérence nom / téléphone du client sur les principaux annuaires français, lues
// dans les résultats Google (DataForSEO SERP, une recherche « site: » par annuaire). Règles PURES, sans import ni IA.
// Un annuaire dont la recherche a échoué est « non vérifié », jamais « absent ».

export type Directory = { domain: string; label: string; major: boolean };
export const DIRECTORIES: readonly Directory[] = [
  { domain: "pagesjaunes.fr", label: "PagesJaunes", major: true },
  { domain: "yelp.fr", label: "Yelp", major: false },
  { domain: "mappy.com", label: "Mappy", major: false },
  { domain: "118712.fr", label: "118 712", major: false },
  { domain: "cylex-france.fr", label: "Cylex", major: false },
  { domain: "hoodspot.fr", label: "Hoodspot", major: false },
];
export const CITATIONS_INTERVAL_DAYS = 30;
export const CITATIONS_RETRY_HOURS = 24;

export type SerpItem = { url: string; title: string; description: string };
export type DirectoryResult = { domain: string; label: string; major: boolean; state: "present" | "absent" | "unverified"; url: string | null; phones: string[] };

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** Résultats naturels d'une réponse DataForSEO organic/live/advanced ; null si la tâche n'a pas abouti. */
export function readSerpItems(body: unknown): SerpItem[] | null {
  const task = Array.isArray(obj(body).tasks) ? obj((obj(body).tasks as unknown[])[0]) : {};
  if (task.status_code !== 20000) return null;
  const result = Array.isArray(task.result) ? obj(task.result[0]) : {};
  const items = Array.isArray(result.items) ? result.items : [];
  return items.flatMap((raw) => {
    const i = obj(raw);
    return i.type === "organic" && typeof i.url === "string" ? [{ url: i.url, title: typeof i.title === "string" ? i.title : "", description: typeof i.description === "string" ? i.description : "" }] : [];
  });
}

export const normalize = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Mots distinctifs du nom (sans les formes juridiques ni les mots de liaison). */
export function nameTokens(name: string) {
  const stop = new Set(["sarl", "sas", "sasu", "eurl", "sa", "ei", "et", "de", "des", "du", "la", "le", "les", "l", "d", "entreprise", "ets", "societe"]);
  return normalize(name).split(" ").filter((w) => w.length > 1 && !stop.has(w));
}

/** Numéros français cités (0X XX XX XX XX ou +33…), en chiffres sur 10 positions. */
export function phonesIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:\+33\s?|0)[1-9](?:[\s.-]?\d{2}){4}/g)) {
    let d = m[0].replace(/\D/g, "");
    if (d.startsWith("33")) d = `0${d.slice(2)}`;
    if (d.length === 10) out.add(d);
  }
  return [...out];
}

export const searchFor = (dir: Directory, name: string, city: string | null) => `site:${dir.domain} "${name.replace(/"/g, "").slice(0, 60)}"${city ? ` ${city.slice(0, 40)}` : ""}`;

/** Fiche de l'annuaire qui porte le nom du client (au moins 2 mots distinctifs, ou le seul s'il n'y en a qu'un). */
export function matchDirectory(dir: Directory, items: readonly SerpItem[] | null, name: string): DirectoryResult {
  if (!items) return { domain: dir.domain, label: dir.label, major: dir.major, state: "unverified", url: null, phones: [] };
  const tokens = nameTokens(name);
  const need = Math.min(2, tokens.length);
  const hit = items.find((i) => {
    let host = "";
    try { host = new URL(i.url).hostname.replace(/^www\./, ""); } catch { return false; }
    if (host !== dir.domain && !host.endsWith(`.${dir.domain}`)) return false;
    const text = ` ${normalize(`${i.title} ${i.description}`)} `;
    return need > 0 && tokens.filter((t) => text.includes(` ${t} `)).length >= need;
  });
  return hit
    ? { domain: dir.domain, label: dir.label, major: dir.major, state: "present", url: hit.url, phones: phonesIn(`${hit.title} ${hit.description}`) }
    : { domain: dir.domain, label: dir.label, major: dir.major, state: "absent", url: null, phones: [] };
}

export type CitationFinding = { code: "major_missing" | "directories_missing" | "phone_mismatch"; severity: "medium" | "low"; title: string; detail: string; fix: string };

export function evaluateCitations(results: readonly DirectoryResult[], referencePhone: string | null): CitationFinding[] {
  const findings: CitationFinding[] = [];
  const ref = referencePhone ? referencePhone.replace(/\D/g, "").replace(/^33/, "0") : null;
  const major = results.filter((r) => r.major && r.state === "absent");
  if (major.length) findings.push({ code: "major_missing", severity: "medium", title: `Absent de ${major.map((r) => r.label).join(", ")}`,
    detail: `Aucune fiche au nom du client trouvée sur ${major.map((r) => r.label).join(", ")} : c'est l'annuaire le plus repris par les GPS, assistants vocaux et autres annuaires.`,
    fix: "Créer ou revendiquer la fiche gratuite avec exactement le même nom, la même adresse et le même téléphone que la fiche Google." });
  const minor = results.filter((r) => !r.major && r.state === "absent");
  if (minor.length >= 3) findings.push({ code: "directories_missing", severity: "low", title: `Absent de ${minor.length} annuaires`,
    detail: `Pas de fiche trouvée sur ${minor.map((r) => r.label).join(", ")}.`, fix: "Créer les fiches gratuites manquantes avec le même nom, la même adresse et le même téléphone." });
  if (ref && ref.length === 10) {
    const wrong = results.filter((r) => r.state === "present" && r.phones.length && !r.phones.includes(ref));
    if (wrong.length) findings.push({ code: "phone_mismatch", severity: "medium", title: `Téléphone différent sur ${wrong.map((r) => r.label).join(", ")}`,
      detail: wrong.map((r) => `${r.label} affiche ${r.phones.join(", ")} (${r.url})`).join(" ; ") + `. Numéro de référence : ${ref}. Des numéros incohérents brouillent Google sur l'identité de l'entreprise.`,
      fix: "Corriger le numéro sur chaque fiche citée (revendiquer la fiche si besoin)." });
  }
  return findings;
}

export const citationsFingerprint = (clientId: string, code: CitationFinding["code"]) => `local-citations:${clientId}:${code}`;

export function citationsDue(row: { lastAt: string | null; lastFailureAt: string | null }, now: Date) {
  const last = row.lastAt ? Date.parse(row.lastAt) : NaN, failure = row.lastFailureAt ? Date.parse(row.lastFailureAt) : NaN;
  if (Number.isFinite(failure) && now.getTime() - failure < CITATIONS_RETRY_HOURS * 3_600_000 && (!Number.isFinite(last) || failure > last)) return false;
  return !Number.isFinite(last) || now.getTime() - last >= CITATIONS_INTERVAL_DAYS * 86_400_000;
}
