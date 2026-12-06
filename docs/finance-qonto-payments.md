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
1. Appliquer la migration `20261241000000_finance_qonto_payments.sql` sur Supabase CODE-V OS.
2. Dans Qonto : Intégrations et partenariats → Clé API. Copier l'identifiant et la clé secrète.
3. Vercel → projet codev-os → Settings → Environment Variables (Production) : `QONTO_API_LOGIN` et `QONTO_API_SECRET_KEY`, puis redéployer.
4. /finance → « Synchroniser maintenant », vérifier le rapprochement des clients.

## Limites
- La clé API Qonto donne aussi des droits d'écriture sur les factures ; c'est le code qui se limite à la lecture.
  Les virements restent protégés par l'authentification forte Qonto.
- Paiements partiels et avoirs non pris en compte : une facture est payée ou non payée selon Qonto.
