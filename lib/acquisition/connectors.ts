import "server-only";

export type ConnectorHealth = {
  id: string; label: string; purpose: string; configured: boolean; usable: boolean;
  detail: string;
};

/** Readiness metadata only. Never probes remote mailboxes or sends any mail. */
export function getAcquisitionConnectorReadiness(): ConnectorHealth[] {
  const smtp = Boolean(process.env.ACQUISITION_SMTP_HOST && process.env.ACQUISITION_SMTP_PORT &&
    process.env.ACQUISITION_SMTP_USERNAME && process.env.ACQUISITION_SMTP_PASSWORD);
  const imap = Boolean(process.env.ACQUISITION_IMAP_HOST && process.env.ACQUISITION_IMAP_PORT &&
    process.env.ACQUISITION_IMAP_USERNAME && process.env.ACQUISITION_IMAP_PASSWORD);
  const discovery = Boolean(process.env.ACQUISITION_DISCOVERY_API_KEY);
  const ai = Boolean(process.env.OPENAI_API_KEY);
  const places = Boolean(process.env.GOOGLE_PLACES_API_KEY);
  return [
    {id:"smtp", label:"SMTP — Infomaniak / autre", purpose:"Envoi de la prospection",configured:smtp,usable:smtp,detail:smtp?"Boîte configurée : la prospection part en SMTP (connexion testée par « Vérifier la boîte et le DNS », onglet Expéditeur).":"Renseigner ACQUISITION_SMTP_HOST, _PORT, _USERNAME, _PASSWORD côté serveur."},
    {id:"imap", label:"IMAP — boîte de réponses", purpose:"Réponses, « STOP » et rebonds",configured:imap,usable:imap,detail:imap?"Boîte lue toutes les 15 min par l'Agent Envoi prospection (lecture seule).":"Renseigner ACQUISITION_IMAP_HOST, _PORT, _USERNAME, _PASSWORD côté serveur."},
    {id:"discovery",label:"Recherche d'entreprises",purpose:"Sources autorisées et vérifiables",configured:discovery,usable:false,detail:discovery?"Clé présente ; moteur de recherche non connecté.":"Fournisseur de données et droits d'utilisation à définir."},
    {id:"sirene",label:"Registre Sirene (API Recherche d'entreprises)",purpose:"Agent Prospection : prescripteurs des clients",configured:true,usable:true,detail:"API publique de l'État, sans clé. Entreprises actives uniquement, dirigeants non conservés."},
    {id:"places",label:"Google Places (facultatif)",purpose:"Site web et téléphone des prescripteurs",configured:places,usable:places,detail:places?"Clé présente ; enrichissement limité à 20 fiches par lancement, données effacées après 30 jours.":"Renseigner GOOGLE_PLACES_API_KEY côté serveur pour activer l'enrichissement."},
    {id:"ai",label:"OpenAI",purpose:"Qualification et rédaction",configured:ai,usable:false,detail:ai?"Clé OpenAI présente ; agent Acquisition non activé.":"OPENAI_API_KEY nécessaire."},
  ];
}
