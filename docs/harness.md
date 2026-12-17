# Organisation harness des agents

Objectif : CODE-V OS fonctionne comme une agence autonome, chaque agent étant un expert cantonné à sa mission, sous le contrôle d’un chef de projet par client.

## Les briques

| Brique | Fichier | Rôle |
| --- | --- | --- |
| Charte des agents | `lib/harness/charter.ts` | Mission, niveau d’expertise, périmètre, interdits, déclencheurs et lieu des réglages client de chaque agent. Source unique. |
| Cadre de mission | `withCharter()` | Ajouté en tête de chaque appel IA (Publications, Blog, Visuels, Vidéo, Photothèque, Google Ads, SEO) : rester dans sa mission, ne jamais inventer, ne jamais exécuter une action non demandée. |
| Supervision | `lib/agents/coverage.ts` | Un agent actif sans exécution planifiée est signalé (/agents, accueil) ; les planifications manquantes se créent en un clic, rien n’est réactivé sans l’administrateur. |
| Santé de l’équipe | `lib/harness/health.ts` | État réel de chaque agent d’après le dernier passage du planificateur et les derniers jobs. Jamais « opérationnel » sans preuve. |
| Chef de projet | `lib/harness/client-plan.ts` | Par client : agents attendus selon les services souscrits, ce qui travaille, ce qui est à régler, ce qui attend l’administrateur (fiche client → Agents). |

## Équipes

Pilotage (Chef de projet, Mise en route, Architecte IA, Rapport, Facturation) · Contenu (Publications, Blog, Visuels, Vidéo, Photothèque) · Site et SEO (SEO, Optimisation des pages, Fiche Google, Citations locales, Monitoring) · Réputation (Avis Google, voir `docs/reviews-agent.md` ; Messages et commentaires) · Publicité (Google Ads, Mesure des conversions) · Commercial (Agent Leads, voir `docs/leads.md`) · Prospection · Veille.

L’ancien « Agent Automatisation » n’a jamais eu d’exécution : il n’a pas de charte.

## Réparer plutôt que jeter (Agent Publications)

Une phrase (hors accroche) portant une formulation récurrente ou un terme non confirmé est retirée si le texte garde deux phrases et 60 % de sa longueur. Rien n’est ajouté ni reformulé ; sinon le refus habituel s’applique.

## Ajouter un agent

1. Une entrée dans `harnessCharters` (mission, interdits, déclencheur, réglages client).
2. Ses appels IA passent par `withCharter("<id>", instructions)`.
3. S’il dépend d’une exécution planifiée du registre, l’ajouter à `expectedSchedules` (`lib/agents/coverage.ts`).
4. Sa place dans `buildClientPlan` s’il dépend d’un service client.

## Chef d'orchestre : semaine et contrôle quotidien

- **Semaine du client** (`lib/harness/week-plan.ts`, fiche client → Agents) : les 7 prochains jours, jour par jour, à partir des seules échéances enregistrées (diffusions programmées, articles prévus, exécutions planifiées calculées avec leur récurrence). Les agents à cadence (Visuels, Vidéo, Photothèque) sont listés à part, sans date inventée.
- **Réglages par client** (`settingsOf` dans `lib/harness/client-plan.ts`) : chaque agent affiche ses réglages propres au client (créneaux, validation, cadence, rythme, budget IA, planifications). Rien n'est affiché pour un agent désactivé.
- **Contrôle quotidien** (`lib/harness/control.ts` + `control-service.ts`, étape `harness_control` du planificateur) : une fois par jour à partir de 7 h (Paris), pour chaque client ayant un service actif, chaque écart (agent à régler, semaine sans diffusion alors que la diffusion est active, blog sans article sur 14 jours) ouvre un incident interne `source = system`, empreinte `harness:<client>:<code>`. Un écart disparu est résolu automatiquement. Le contrôle n'active, ne publie et ne réactive rien. Bouton « Lancer le contrôle des clients » sur /agents.

## Budget IA par client

- **Passerelle mesurée** (`lib/ai/metered.ts`) : même signature que `structuredResponse`. Les agents Blog, Visuels et Vidéo travaillent dans un périmètre `withAiScope({ agent, clientId })`. Avant chaque appel, la dépense du mois du client est comparée au plafond (avec une marge de 0,02 €) ; au-delà, l'appel n'a pas lieu (`ai_budget_exceeded`). Chaque appel facturé est journalisé dans `ai_usage`.
- **Dépense du mois** : `ai_usage` + Publications (`agent_runs`) + Photothèque (`client_media_ai_month_spend`), en mois civil de Paris. Publications et Photothèque gardent aussi leur propre garde-fou.
- **Plafond** (`client_ai_budgets`, fiche client → Agents) : 5 € par mois par défaut, de 0 à 200 €. 0 coupe l'IA de ces agents pour le client.
- Migration `20261206000000_ai_usage_budget` à appliquer. Sans elle, rien n'est mesuré ni bloqué (comportement d'avant). Si la dépense est illisible, l'appel est refusé.
- **Assistants mesurés** (`meteredProvider`) : l'analyse Google Ads (interactive et rapports), la conversation SEO et la suggestion de légende de la Photothèque passent aussi par le plafond. Les jetons renvoyés par OpenAI ou Anthropic sont journalisés dans `ai_usage`. Le coût est estimé au tarif public du modèle (× 1,25) ; un modèle inconnu est compté au tarif prudent (3 $ / 15 $ par million). Au plafond, Google Ads repasse en analyse déterministe (`ai_budget_exceeded`), SEO répond à partir des règles et la Photothèque ne propose pas de légende. L'assistant du cockpit, sans client, n'est pas compté.

## Point de situation des agents (le Directeur consulte toute l'équipe)

- **Format commun** (`lib/harness/briefing.ts`, pur) : pour chaque agent, son état d'exécution (santé), ses constats datés tirés des données enregistrées, ses manques, la date de sa dernière activité et un drapeau « sans activité récente » (plus de 14 jours sans constat pour un agent planifié). Une lecture qui échoue rend l'agent « illisible », jamais « opérationnel ».
- **Lecteurs** (`lib/harness/briefing-service.ts`) : `briefingReaders` est un `Record<HarnessAgentId, …>` : un agent ajouté à la charte sans lecteur ne compile pas. Lecture seule, aucun agent relancé, aucune API externe.
- **Directeur** : `director_briefing` joint le point de situation de tous les agents (pour un client nommé ou pour l'ensemble) et cite ceux à examiner dans sa réponse.
- **Assistant** : outil `agent_briefing` (agent et client facultatifs) pour consulter un agent ou toute l'équipe.
- **Contrôles indépendants** : chaque verdict de vérification des faits et d'anti-doublon est journalisé (`audit_logs`, action `editorial_review.checked`, sans le texte) pour que leur activité soit visible.
- **Registres** : la charte reste la référence ; `tests/agent-briefing.test.mjs` vérifie que le registre d'exécution (`lib/agents/registry.ts`) et le catalogue de l'écran Agents (`lib/agents/catalog.ts`) n'ont aucun agent sans charte (hors ancien « Automatisation »).

Pour ajouter un agent : en plus des étapes ci-dessus, lui donner un lecteur dans `briefingReaders`.

## Agent Rapport : croisement référencement × contenus

- **Sources ajoutées** (`lib/reports/extras-service.ts`, lecture seule, source illisible = omise) : fenêtre GA4 de 30 jours la plus récente close dans la période, audits Lighthouse (mobile et ordinateur, avec Core Web Vitals réels quand Chrome les fournit), diffusions publiées par réseau avec leur sujet, articles publiés (et leur requête visée), newsletters envoyées.
- **Sections** (`lib/reports/insights.ts`, pur) : « Contenus diffusés par réseau », « Blog et newsletters », « Audience et conversions (Google Analytics 4) », « Qualité du site (Lighthouse) », « Lectures croisées » ; la version client reprend contenus, résultats et lectures croisées.
- **Lectures croisées** : deux mesures enregistrées mises en regard, chacune avec sa période (posts sociaux × visites venues des réseaux, posts Google Business × visites Google Maps, article × visites en page d'entrée et requête visée, Google Ads × trafic payant/naturel GA4, clics Search Console × conversions naturelles, vitesse mobile × engagement). Jamais présentées comme une cause.
- **Priorités** : baisse de visites ≥ 20 % (GA4), trafic sans conversion suivie, Lighthouse mobile performance < 50 ou SEO < 80 ; une même priorité client n'est affichée qu'une fois.
- Manque connu : statistiques des posts (portée, interactions) et de la fiche Google Business, non récupérées à ce jour.

## Agent Bilan client : le bilan du mois envoyé au client

- **Rôle** (`client-bilan`, équipe Pilotage) : faire du rapport mensuel un bilan lisible par le dirigeant du client, qui montre le travail livré et les résultats. Il tourne avec `report.generate` (rapport mensuel) et réutilise la synthèse rédigée par l'IA de l'Agent Rapport (contrôle anti-invention de `lib/ai/grounded.ts`) : aucun appel IA de plus.
- **Bilan** (`lib/reports/bilan.ts`, pur) : document `bilan` placé en premier dans `client_content.documents` (donc premier PDF joint). Tableau « Ce que nous avons fait pour vous » compté sur les lignes enregistrées de la période (publications diffusées par réseau, articles, newsletters, tâches terminées et actions exécutées, contrôles du site, incidents résolus) ; tableau « Vos chiffres clés » repris à l'identique des documents des agents (valeur et évolution) ; prochaines étapes reprises des priorités client. Le prévu et l'« à valider » ne sont jamais comptés.
- **E-mail** (`lib/reports/email-preview.ts`) : un rapport mensuel qui porte un bilan s'envoie avec un corps lisible sans pièce jointe (synthèse, travail livré, chiffres clés, priorités), puis la liste des PDF.
- **Envoi** : inchangé et manuel (aperçu, destinataire unique confirmé, version approuvée). Les bilans du mois écoulé non envoyés apparaissent dans « À valider » (section `client-bilans`, catégorie cruciale « E-mails à des contacts »).
- **Supervision** : la couverture distingue désormais rapports hebdomadaires et mensuels (`config.kind`) ; sans automatisation mensuelle (modèle `monthly-reports`, le 3 du mois à 8 h), l'écran Agents la signale et « Créer les planifications manquantes » la crée. Réglages par client : Agent Rapport rattaché + e-mail de la fiche client (destinataire).

## Publications découpées : Rédacteur, Photo, Contrôle et diffusion

Le pipeline qui fonctionne est conservé (préparation par lot un mois à l'avance, photothèque, validation, diffusion). Trois agents se partagent désormais les rôles :

- **Agent Rédacteur Publications** (`publications`, étape `publication_preparation`) : idée, textes natifs par réseau, choix d'une photo réelle de la photothèque. Il ne génère aucune image et ne publie rien.
- **Agent Photo** (`publication-photo`, étape `publication_photo`, `lib/publications/photo-agent/service.ts`) : pour une préparation terminée restée sans photo réelle (aucune trouvée, ou reprise média abandonnée après 3 essais), depuis au moins 30 min, il rédige la description d'une image d'illustration (le sujet, jamais une réalisation du client ; ni texte, ni logo, ni visage) puis la génère (`AI_IMAGE_MODEL`, défaut `gpt-image-1`, coût compté dans le budget IA du client). Au plus 2 images par passage, une proposition en attente par préparation, 3 propositions au plus. L'image reste dans un stockage privé jusqu'à la décision de l'administrateur sur **Publications → Images à valider** (`/publications/images`) : valider l'image seulement (publication « À valider »), valider l'image et la publication, ou refuser. Aucune image générée n'est attachée sans cette décision (contrainte en base : décideur `user_…` obligatoire). L'image attachée porte la provenance « générée par IA ».
- **Brief visuel par client** (`lib/visual-brief/model.ts`, lu par `clientVisualBrief` dans `lib/visual-agent/service.ts`) : métier détecté (couverture, nuisibles, peinture, beauté, numérique…) avec sa direction artistique (sujets, détails matériels, ambiance, interdits, angles d'accroche), ambiance régionale déduite de la zone du client, charte (couleurs, logo), consignes de communication et description factuelle des vraies photos de la photothèque (le style à imiter). Partagé par l'Agent Photo (consigne d'image + suffixe de style, format portrait 1024 × 1536, qualité `AI_IMAGE_QUALITY`, défaut `high`, ~0,25 € l'image) et l'Agent Visuels (accroche selon l'angle du jour, accroches génériques « Attirez… », « Boostez… » refusées).
- **Auto-contrôle des visuels** : l'Agent Photo relit chaque image générée (vision : défauts d'IA, texte, logo, visage, cohérence avec le métier et la région) ; sous 70/100 il régénère une fois avec les défauts cités, puis abandonne (proposition « skipped » motivée). L'Agent Visuels pose une vraie photo de la photothèque en fond quand une photo de bonne qualité, sans visage, correspond à la prestation, puis relit le rendu (lisibilité, hiérarchie, photo cohérente) ; refusé, il refait une mise en page, puis n'envoie rien au Drive. Contrôle impossible (IA indisponible) : comportement d'avant.

## Agent Veille concurrence

- **Rôle** (`competitor-watch`, équipe Veille, étape `competitor_watch`, `lib/competitor-watch/`) : un rapport par mois glissant (28 jours après le précédent) pour chaque client local (métier et ville renseignés), un client par passage. Porté par l'Agent SEO du registre : en pause avec lui ; les recommandations ne sont créées que pour les clients rattachés à l'Agent SEO.
- **Concurrents suivis** : 5 au plus, ceux saisis pour le client (**Données et performances → Concurrence**, « Nom | site ») puis les premiers relevés sur Google Maps par l'Agent SEO.
- **Mesures** : évolution des positions Google Maps et des avis entre le dernier relevé de concurrence locale (moins de 10 jours) et celui d'au moins 3 semaines plus tôt (aucun appel supplémentaire) ; positions Google et annonces Google Ads vues sur « métier ville » et les 2 requêtes Search Console hors marque aux plus fortes impressions (DataForSEO SERP organic, 3 appels au plus, seulement si `DATAFORSEO_LOGIN` / `DATAFORSEO_PASSWORD`) ; pages publiées ou mises à jour sur 30 jours d'après les sitemaps publics (dates non fiables écartées) ; articles et diffusions du client en base.
- **Constats et actions** (`evaluateWatch`, pur) : concurrent qui gagne nettement plus d'avis, concurrent passé devant sur Google Maps, concurrent dans le top 3 Google là où le client est au-delà de la 10e place, annonces concurrentes sur une recherche où le client n'apparaît pas, concurrent qui publie quand le client ne publie rien. Chaque constat devient une recommandation à valider ; rien n'est exécuté.
- **Synthèse IA** facultative (famille stratégie, budget du client) : tout nombre et tout site écrits doivent figurer dans les mesures, sinon une correction puis repli sans synthèse.
- **Jamais inventé** : mesure absente = « non relevée » (liste « Non relevé » du rapport) ; réseaux sociaux et posts de fiche Google des concurrents non relevés (aucune source publique autorisée). Concurrents repérés via Google Places : noms et sites retirés du rapport après 30 jours.
- **Stockage** : `metric_snapshots` (provider `competitor-watch`). Réglages : `client_competitor_watch` (migration `20261224300000_competitor_watch`, facultative : sans elle, réglages par défaut).

## Architecte IA : l'équipe revue chaque semaine

- **Rôle** (`architect`, équipe Pilotage, étape `ai_architect`, `lib/architect/`) : méta-agent qui revoit le travail réel des autres agents d'un client et propose leur amélioration (consigne, réglage du modèle ou de la réflexion, plafond de sortie, cadence, correctif de code, nouvel agent). Il n'applique jamais rien.
- **Périmètre** : uniquement les clients dont l'IA est active (plafond mensuel non nul, `client_ai_budgets`). Plafond 0 € = aucune revue. Au 4 décembre 2026, seul Jrenov.
- **Cadence** : le lundi dès 6 h (Paris), un client par passage, rattrapage si la semaine a été manquée, nouvel essai 6 h après un échec. Lancement manuel : **Lancer → Revue de l’Architecte IA** (client).
- **Lectures (7 jours, lecture seule)** : `ai_usage` (agent, jetons, coût, modèle), `agent_runs` (Publications), `audit_logs` des actions en échec du client, recommandations en attente, plafond et dépense du mois, point de situation des agents (`loadAgentBriefings`). Aucun contenu rédigé n'est lu.
- **Constats** (`evaluateArchitect`, pur, 8 au plus) : plafond du mois dépassé au rythme actuel, agent qui fait 40 % ou plus de la dépense, boucle d'appels (4 appels ou plus dans une heure, 3 heures ou plus), réponses arrêtées au même nombre de jetons (tronquées), échecs répétés (3 ou plus), propositions en double, propositions en attente depuis plus de 30 jours, agent planifié en échec ou sans activité depuis 14 jours. Chaque constat a une proposition par défaut issue de la règle.
- **IA** : un seul appel par revue (famille stratégie, réflexion `low`, 1 500 jetons de sortie au plus, budget du client) qui réécrit les propositions à partir des constats et des chartes des agents concernés. Une proposition n'est retenue que si elle vise un constat connu et si ses montants, pourcentages et son effet attendu reprennent les mesures ; sinon la proposition de la règle reste. IA indisponible ou plafond atteint : propositions des règles.
- **Sorties** : rapport archivé dans `metric_snapshots` (provider `ai-architect`, metric `weekly`) ; une recommandation « À valider » par constat, portée par l'Agent Rapport du registre (Rapport en pause = Architecte en pause), titre « Architecte IA : … ». Aucune migration.

## Agent Mesure des conversions

Équipe Publicité, sans IA. Étape `conversion_tracking` : un client par passage, une fois par jour dès 6 h (Paris), pour
les clients qui ont un site et Google Ads ou des demandes de devis suivies. Lit la page d'accueil et ses scripts, le
conteneur Google Tag Manager publié (`gtm.js`, public), le compte Google Ads en lecture seule (identifiant de suivi,
actions de conversion actives, clics et conversions sur 30 jours) et les demandes de l'Agent Leads (gclid, import).
Règles pures dans `lib/conversion-tracking/model.ts` ; relevé dans `metric_snapshots` (provider `conversion-tracking`,
aucune migration). Écarts : balise Ads absente ou d'un autre compte, aucune action de conversion, 0 conversion malgré
de vraies demandes (avec indice « consentement refusé par défaut »), aucune demande reçue malgré les clics, gclid non
transmis, import des demandes coupé, GA4 absent ou non relié. Chaque écart moyen ou fort ouvre un incident « ads »
dédoublonné (`conversion-tracking:<client>:<code>`), résolu seulement par un contrôle réellement passé. Ne modifie
jamais le site, Tag Manager ni Google Ads. Lancement manuel : « Vérifier la mesure des conversions ».

## Agent Fiche Google

Équipe Site et SEO, sans IA. Étape `gbp_profile` : une fiche par passage, une fois par semaine. Lit la fiche Google
Business Profile du client (Business Information API v1, lecture seule, connexion Google déjà accordée) et géocode son
adresse par la Géoplateforme IGN (`data.geopf.fr/geocodage`, gratuit, sans clé). Règles pures dans
`lib/gbp-profile/model.ts` : épingle à plus de 2 km de l'adresse, fiche fermée, téléphone ou site absent ou différent
de la fiche client, horaires absents, description de moins de 250 caractères, aucune catégorie secondaire, aucun
service, modifications de Google à vérifier. Relevé dans `metric_snapshots` (provider `gbp-profile`, aucune
migration) ; incidents « seo » dédoublonnés `gbp-profile:<client>:<code>`. Ne modifie jamais la fiche.

## Agent Facturation

Équipe Pilotage, sans IA. Étape `billing_followup`, juste après la synchro Qonto, une fois par jour dès 9 h (Paris).
Lit la copie locale des factures Qonto (`finance_qonto_invoices`, jamais d'appel ni d'écriture chez Qonto ici) et les
tarifs mensuels des services actifs. Règles pures dans `lib/billing-followup/model.ts` : chaque facture échue ouvre un
incident `billing:<client>:overdue:<facture>` avec une relance graduée prête à envoyer (rappel 1-14 j, relance 15-29 j,
dernière relance 30 j et plus) déposée en recommandation via l'Agent Rapport ; la facture du mois non émise est
signalée à partir du 10. L'incident se ferme dès que Qonto voit la facture payée. N'envoie jamais rien au client.
Sans synchro Qonto réussie (clés `QONTO_API_LOGIN` / `QONTO_API_SECRET_KEY`, migration 20261242000000), l'étape est
« désactivée ».

## Agent Messages et commentaires

Équipe Réputation, sans IA. Étape `social_comments` : un client toutes les 6 h. Lit les commentaires des posts Facebook
et Instagram diffusés sur 30 jours (Graph API en lecture seule, transport `publications-meta-stats` étendu à
`<post>/comments`, jeton de Page déjà accordé). Un commentaire d'un tiers sans réponse de la Page après 4 h est compté ;
une demande de devis, de prix, de disponibilité ou de rappel passe en alerte forte. Aucun texte ni nom d'internaute
n'est conservé (compteurs et liens). Incidents « publications » `social-comments:<client>:<code>`, fermés seulement
après une lecture complète. Instagram peut exiger la permission `instagram_manage_comments` : sans elle, les posts
Instagram sont « non lus » et rien n'est conclu.

Volet réponses (migration `20261248000000_social_comment_replies`, étape `social_replies`, écran `/commentaires`) :
relevé horaire par client (2 clients par passage) des commentaires de moins de 7 jours sans réponse de la Page ;
l'IA (famille writing, enveloppe propre de 3 €/mois quand l'IA du client est coupée) classe chaque commentaire
(`positive`, `question`, `request`, `criticism`, `spam`, `other`) et rédige une réponse contrôlée (rien d'inventé,
pas de prix, pas de hashtag, pas de répétition des réponses récentes). Seule une réponse à un compliment part seule,
après le délai du client (4 h par défaut), avec un double contrôle sans IA (pas de « ? », pas de demande commerciale,
pas de mot négatif) et une contrainte en base. Le reste attend « Publier » (section « À faire » public-reply). Spam :
pas de réponse, rien n'est masqué ni supprimé. Transport d'écriture `meta-comment-replies` (POST
`/{comment}/comments` Facebook, `/{comment}/replies` Instagram) avec le jeton de Page. Droits Meta requis :
`pages_read_user_content`, `pages_manage_engagement`, `instagram_manage_comments` (reconnexion du client). Texte et
prénom effacés 90 jours après le relevé.

## Agent Citations locales

Équipe Site et SEO, sans IA. Étape `local_citations` : un client par passage, tous les 30 jours (nouvel essai 24 h après
un échec), clients ayant une fiche Google. Une recherche Google « site:annuaire "nom" ville » par annuaire (PagesJaunes,
Yelp, Mappy, 118 712, Cylex, Hoodspot) via DataForSEO SERP, soit 6 recherches dans le plafond mensuel existant (agent
`local-citations` du compteur). Référence nom / ville / téléphone : dernier relevé de l'Agent Fiche Google, sinon la fiche
client. Écarts : absent de PagesJaunes (moyen), absent d'au moins 3 autres annuaires (faible), téléphone différent de la
référence (moyen). Une recherche ratée = annuaire « non vérifié », jamais « absent ». Instantané `metric_snapshots`
provider `local-citations`, incidents « seo » `local-citations:<client>:<code>`. Ne crée ni ne modifie aucune fiche.
Sans `DATAFORSEO_LOGIN` / `DATAFORSEO_PASSWORD`, l'étape est désactivée.

## Agent Optimisation des pages

Équipe Site et SEO, porté par le registre de l'Agent SEO. Étape `page_optimization` : un site par passage, chaque semaine
(nouvel essai 24 h après un échec). Pages lues : les 12 plus vues sur Google en 28 jours (Search Console, recherche
principale de chaque page) ou, sans Search Console, celles du sitemap. Contrôles : noindex, canonical vers une autre page,
titre / description / H1 absents, longueurs, doublons, plusieurs H1, contenu de moins de 250 mots, images sans alt,
schéma LocalBusiness de l'accueil, page vue mais deux fois moins cliquée qu'attendu à sa position, recherche principale
absente du titre. Instantané `metric_snapshots` provider `page-optimizer`, incidents « seo » `page-optimizer:<client>:<code>`,
fermés seulement après une lecture complète (et avec les chiffres Search Console pour les règles qui en dépendent).
Client dont le plafond IA est ouvert (Jrenov aujourd'hui) : un appel IA (famille rédaction, réflexion moyenne) propose
titre et description pour 5 pages au plus ; une proposition qui sort des longueurs ou cite un chiffre absent de la page
est écartée. Recommandations « Optimisation des pages : <page> » à valider. Ne modifie jamais le site.

## Agent Mise en route

Équipe Pilotage, sans IA ni appel externe. Étape `client_onboarding` : une fois par jour dès 8 h (Paris), tous les clients
ayant un service actif. Liste propre aux services souscrits : adresse du site, téléphone et e-mail, métier et zone, fiche
Google, Search Console, GA4, compte Google Ads, Page Facebook ou Instagram, dossier photos Drive, formulaire de devis
(actif et au moins une demande en 60 jours), logo pour les visuels, lien Qonto. Une étape est bloquante quand un service
payé ne peut pas tourner sans elle. Incident « system » `onboarding:<client>:<étape>` pour toute étape manquante pendant les
90 premiers jours du client, puis pour les seules bloquantes ; fermé dès que l'étape est faite ou n'est plus demandée.
Instantané provider `client-onboarding` (avancement en %). Le Chef de projet reste seul juge des agents à régler.
