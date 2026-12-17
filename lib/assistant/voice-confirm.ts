// Confirmation à la voix (pur, sans import, partagé navigateur/serveur).
// Règle de l'administrateur (2026-12-17) : une action proposée se confirme en disant « je confirme »,
// SAUF une action cruciale (argent, envoi à un tiers, réponse publique, site du client, image IA),
// qui garde le bouton Confirmer. Toute nouvelle écriture cruciale de l'assistant DOIT figurer ici.
export const VOICE_CONFIRM_BLOCKED_TOOLS: ReadonlySet<string> = new Set<string>([]);

export const voiceConfirmable = (tool: string) => !VOICE_CONFIRM_BLOCKED_TOOLS.has(tool);

const normalize = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Phrase de confirmation explicite. Un « oui » ou « ok » seul ne suffit pas : trop facile à entendre par erreur.
 * Accepté : « je confirme », « confirme », « oui je confirme », « je valide », « vas-y », « c'est bon, lance »…
 */
export function isVoiceConfirmation(text: string) {
  return /^(oui |ok |d accord |alors )?(je confirme|confirme[rz]?|je valide|valide[rz]?|vas y|c est bon|lance|lance le|lance la|go)( (le|la|stp|s il te plait|merci|oui|c est bon|vas y|lance))*$/.test(normalize(text));
}

/** « annule », « non », « laisse tomber » : la proposition est abandonnée, rien n'est modifié. */
export function isVoiceCancel(text: string) {
  return /^(non|non merci|annule[rz]?|j annule|stop|laisse tomber|oublie|abandonne)( (le|la|ca|tout|merci|stp))*$/.test(normalize(text));
}

export const VOICE_CONFIRM_HINT = "Dites « je confirme » pour lancer, ou « annule ».";
export const CRUCIAL_BUTTON_HINT = "Action cruciale : elle se confirme uniquement avec le bouton Confirmer.";
