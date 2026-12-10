// Modèles fournis de l'Agent Documents à signer. Rédigés comme base de travail : à faire relire par un professionnel
// du droit avant un usage courant. Aucun fait sur l'agence n'est écrit ici : l'identité légale vient des réglages
// ({{@agence_…}}), les engagements (prestations, prix, durée) sont remplis par l'agence avant l'envoi, et le
// signataire ne complète que son identité ({{?…}}).

export type BuiltinTemplate = { key: string; title: string; description: string; body: string };

const PARTIES = `## Entre les soussignés

{{@agence_nom}}, {{@agence_forme}}, immatriculée sous le SIRET {{@agence_siret}}, dont le siège est situé {{@agence_adresse}}, représentée par {{@agence_representant}}, ci-après « l’Agence »,

et

{{?Raison sociale du client}}, immatriculée sous le SIRET {{?SIRET du client}}, dont le siège est situé {{?Adresse du client}}, représentée par {{?Nom du signataire}}, en qualité de {{?Qualité du signataire}}, ci-après « le Client ».`;

const CLOSING = `## Signature électronique

Le présent document est signé électroniquement par le Client au moyen d’un procédé d’identification par code à usage unique envoyé à son adresse e-mail. Les parties reconnaissent à cette signature la même valeur qu’une signature manuscrite (articles 1366 et 1367 du Code civil). Le certificat de signature joint (date, heure, adresse e-mail, empreinte du document) fait partie intégrante du document. L’envoi du document par l’Agence vaut acceptation de sa part.`;

export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  {
    key: "mandat-gestion-comptes",
    title: "Mandat de gestion des comptes en ligne",
    description: "Le client autorise l’agence à administrer en son nom ses comptes (fiche Google, Google Ads, Search Console, réseaux sociaux…).",
    body: `# Mandat de gestion des comptes en ligne

${PARTIES}

## Article 1 - Objet du mandat

Le Client donne mandat à l’Agence, qui l’accepte, pour administrer en son nom et pour son compte les comptes et services en ligne suivants : {{Comptes et services concernés}}.

Dans ce cadre, l’Agence est autorisée à : {{Actions autorisées}}.

## Article 2 - Limites du mandat

L’Agence n’engage aucune dépense au nom du Client au-delà de {{Plafond de dépenses publicitaires mensuel}}, sauf accord écrit préalable du Client. Elle ne modifie ni les moyens de paiement, ni la propriété des comptes, ni les droits d’accès du Client.

Le Client reste seul propriétaire de ses comptes, de leurs données et de leurs contenus. L’Agence y accède avec ses propres identifiants d’administrateur, sans jamais demander les mots de passe personnels du Client.

## Article 3 - Durée

Le présent mandat prend effet le {{Date de prise d’effet}} pour une durée de {{Durée du mandat}}. Il peut être révoqué à tout moment par le Client, par écrit (e-mail compris), avec effet {{Délai de révocation}} après réception.

## Article 4 - Fin du mandat

À la fin du mandat, l’Agence retire ses accès sous sept jours et remet au Client, sur demande, les éléments nécessaires à la reprise de la gestion de ses comptes.

## Article 5 - Données personnelles

L’Agence traite les données accessibles dans les comptes du Client uniquement pour l’exécution du mandat, en qualité de sous-traitant au sens du règlement (UE) 2016/679, et ne les conserve pas au-delà de sa fin.

${CLOSING}`,
  },
  {
    key: "contrat-prestation",
    title: "Contrat de prestation de services",
    description: "Prestations, prix, durée d’engagement et résiliation : le bon de commande à faire signer au démarrage d’un client.",
    body: `# Contrat de prestation de services

${PARTIES}

## Article 1 - Prestations

L’Agence réalise pour le Client les prestations suivantes : {{Prestations}}.

## Article 2 - Prix et paiement

En contrepartie, le Client verse à l’Agence {{Prix et périodicité (HT)}}, auxquels s’ajoute la TVA au taux en vigueur. Frais de mise en place : {{Frais de mise en place (HT)}}.

Les factures sont payables {{Conditions de paiement}}. Tout retard de paiement entraîne des pénalités au taux de trois fois le taux d’intérêt légal et une indemnité forfaitaire de 40 euros pour frais de recouvrement (article L441-10 du Code de commerce).

## Article 3 - Durée

Le contrat prend effet le {{Date de début}} pour une durée de {{Durée d’engagement}}. {{Reconduction et préavis de résiliation}}

## Article 4 - Obligations des parties

L’Agence exécute les prestations avec soin, selon les règles de l’art, au titre d’une obligation de moyens. Le Client fournit les informations, accès et contenus nécessaires et en garantit l’exactitude.

## Article 5 - Propriété

Les contenus créés pour le Client et payés lui appartiennent. Les outils, méthodes et logiciels de l’Agence restent sa propriété.

## Article 6 - Données personnelles et confidentialité

Chaque partie garde confidentielles les informations de l’autre. L’Agence traite les données personnelles confiées par le Client uniquement pour exécuter le contrat, en qualité de sous-traitant au sens du règlement (UE) 2016/679.

## Article 7 - Litiges

Le contrat est soumis au droit français. En cas de différend, les parties recherchent d’abord une solution amiable ; à défaut, le tribunal compétent est celui du siège de l’Agence.

${CLOSING}`,
  },
  {
    key: "autorisation-contenus",
    title: "Autorisation d’utilisation de photos et contenus",
    description: "Le client autorise l’agence à publier ses photos, logo et textes sur ses propres canaux, et précise s’il accepte d’être cité en référence.",
    body: `# Autorisation d’utilisation de photos, logo et contenus

${PARTIES}

## Article 1 - Contenus concernés

Le Client autorise l’Agence à utiliser les photos, vidéos, logo, marques et textes qu’il lui transmet, ainsi que les visuels créés à partir de ceux-ci.

## Article 2 - Usages autorisés

Ces contenus peuvent être publiés sur les canaux du Client gérés par l’Agence : {{Canaux concernés}}. Mention du Client comme référence dans la communication de l’Agence : {{Référence autorisée (oui ou non)}}.

## Article 3 - Garanties du Client

Le Client garantit détenir les droits sur les contenus transmis et avoir obtenu l’accord des personnes reconnaissables sur les photos et vidéos. Il peut demander à tout moment le retrait d’un contenu publié.

## Article 4 - Durée

L’autorisation est donnée à compter du {{Date de début}}, pour la durée de la collaboration. Elle prend fin à la demande écrite du Client ; les publications déjà diffusées peuvent rester en ligne sauf demande expresse de retrait.

${CLOSING}`,
  },
  {
    key: "pouvoir-inpi-ei",
    title: "Pouvoir pour formalités INPI (entreprise individuelle)",
    description: "L’entrepreneur individuel autorise l’agence à déclarer pour lui, sur le guichet unique, un changement de nom commercial, d’activité ou d’adresse, et rien d’autre.",
    body: `# Pouvoir pour formalités au guichet unique - entreprise individuelle

## Le mandant

Je soussigné(e) {{?Nom et prénom de l’entrepreneur}}, né(e) le {{?Date de naissance}} à {{?Lieu de naissance}}, entrepreneur individuel immatriculé sous le SIRET {{?SIRET de l’entreprise}}, dont l’adresse professionnelle actuelle est {{?Adresse professionnelle actuelle}}, ci-après « le Mandant »,

## Le mandataire

donne pouvoir à {{@agence_nom}}, {{@agence_forme}}, immatriculée sous le SIRET {{@agence_siret}}, dont le siège est situé {{@agence_adresse}}, représentée par {{@agence_representant}}, ci-après « le Mandataire »,

## Objet du pouvoir

pour déposer en mon nom, sur le guichet unique des formalités des entreprises géré par l’INPI, la déclaration de modification de mon entreprise individuelle portant uniquement sur les points suivants :

- Changement de nom commercial : {{Changement de nom commercial (oui/non)}}. Nouveau nom commercial : {{Nouveau nom commercial (ou sans objet)}}.
- Modification de l’activité : {{Modification de l’activité (oui/non)}}. Nouvelle activité : {{Nouvelle activité (ou sans objet)}}.
- Changement d’adresse : {{Changement d’adresse (oui/non)}}. Nouvelle adresse : {{Nouvelle adresse (ou sans objet)}}.

Date d’effet souhaitée de la modification : {{Date d’effet de la modification}}.

## Étendue du pouvoir

Le Mandataire est autorisé à remplir et signer la déclaration de modification, à y joindre les pièces justificatives que je lui ai remises, à répondre aux demandes de régularisation et à suivre le dossier jusqu’à son enregistrement.

Le Mandataire n’est autorisé à accomplir aucune autre formalité, notamment aucune création, cessation, mise en sommeil, modification de mon identité ou de mon régime fiscal et social. Les éventuels frais de formalité restent à ma charge.

## Déclarations du Mandant

Je certifie l’exactitude des informations à déclarer et je remets au Mandataire une copie de ma pièce d’identité en cours de validité, ainsi que les justificatifs nécessaires (par exemple un justificatif de la nouvelle adresse).

## Durée

Le présent pouvoir vaut pour cette seule formalité, jusqu’à son enregistrement, et au plus tard jusqu’au {{Date de fin de validité du pouvoir}}. Je peux le révoquer à tout moment par écrit (e-mail compris).

## Signature électronique

Le présent pouvoir est signé électroniquement par le Mandant au moyen d’un procédé d’identification par code à usage unique envoyé à son adresse e-mail, auquel il reconnaît la même valeur qu’à une signature manuscrite (articles 1366 et 1367 du Code civil). Le certificat de signature joint (date, heure, adresse e-mail, empreinte du document) en fait partie intégrante.`,
  },
];

export const builtinTemplate = (key: string) => BUILTIN_TEMPLATES.find((t) => t.key === key) ?? null;
