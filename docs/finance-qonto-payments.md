# Prestations & Finance — étape 2 : paiements clients via Qonto

Objectif : savoir dans CODE-V OS si chaque client est à jour, ce qu'il doit et depuis combien de jours, à partir des
factures émises directement dans Qonto.

## Fonctionnement
- `lib/finance/qonto.ts` lit `GET https://thirdparty.qonto.com/v2/client_invoices` (pagination `page`/`per_page`, `meta.next_page`).
  Méthode GET imposée : l'application ne crée, ne modifie, n'annule ni ne marque payée aucune facture, et ne fait aucun virement.
- Copie locale dans `finance_qonto_invoices` (numéro, statut, client Qonto, montant en centimes, émission, échéance, paiement).
- `finance_qonto_client_links` relie un client Qonto à un client CODE-V OS : automatiquement s'il y a un seul client au même
  nom (formes juridiques ignorées) ou au même e-mail ; sinon choix manuel dans /finance, jamais écrasé.
- Étape planificateur `qonto_payments` : synchro au plus toutes les 2 h, juste avant l'audit de midi. Bouton
  « Synchroniser maintenant » dans /finance.
- États par client (`lib/finance/qonto-payments.ts`) : En retard (facture non payée dont l'échéance est passée),
  Facture en cours (non payée, pas encore échue), À jour, Aucune facture. Brouillons et factures annulées exclus.
- Audit du jour (12 h) : point « Paiement en retard » par client, bloquant au-delà de 30 jours, avec lien vers les factures.

## Mise en route (manuel, administrateur)
1. Appliquer la migration `20261242000000_finance_qonto_payments.sql` sur Supabase CODE-V OS.
2. Dans Qonto : Intégrations et partenariats → Clé API. Copier l'identifiant et la clé secrète.
3. Vercel → projet codev-os → Settings → Environment Variables (Production) : `QONTO_API_LOGIN` et `QONTO_API_SECRET_KEY`, puis redéployer.
4. /finance → « Synchroniser maintenant », vérifier le rapprochement des clients.

## Limites
- La clé API Qonto donne aussi des droits d'écriture sur les factures ; c'est le code qui se limite à la lecture.
  Les virements restent protégés par l'authentification forte Qonto.
- Paiements partiels et avoirs non pris en compte : une facture est payée ou non payée selon Qonto.

# Étape 3 : devis et factures créés depuis CODE-V OS

- `lib/finance/qonto-billing.ts` : crée dans Qonto un client (si absent), un **brouillon** de facture (`POST /v2/client_invoices`)
  ou de devis (`POST /v2/quotes`). Clé `X-Qonto-Idempotency-Key` = identifiant local : une relance ne crée pas de doublon.
- Validation par l'administrateur, d'un clic dans /finance : facture finalisée (`/finalize`, numéro définitif) puis envoyée
  (`/send`) à l'e-mail du client ; devis envoyé (`/v2/quotes/{id}/send`). Un brouillon peut être supprimé ; un document validé jamais.
- Factures du mois : si « Préparer chaque 1er du mois » est coché, l'étape `qonto_payments` crée le 1er (Paris) une facture
  brouillon par client à partir de ses contrats **mensuels actifs** (une seule par client et par mois). L'audit de midi
  signale les brouillons à valider.
- Réglages (table `finance_qonto_settings`) : écritures coupées par défaut, TVA (fraction Qonto « 0.2 »), mention
  d'exonération, conditions de paiement, délais. Jamais de virement, de marquage « payé » ni d'annulation automatique.
- Mise en route : appliquer `20261244000000_finance_qonto_documents.sql`, puis cocher « Autoriser CODE-V OS… » dans /finance.
- Formats vérifiés d'après la documentation Qonto et le client open source qontoctl 3.0.1 ; docs.qonto.com n'est pas joignable
  depuis l'environnement cloud. Toute erreur de format est affichée telle que Qonto la renvoie, sur le document concerné.
- Récurrence native Qonto (`/v2/recurring_invoices`, envoi automatique) non utilisée : chaque facture passe par ta validation.
