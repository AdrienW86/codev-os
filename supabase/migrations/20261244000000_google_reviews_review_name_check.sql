-- Agent Avis Google : la contrainte d'origine sur review_name utilisait {1,300}, au-delà de la borne des expressions
-- régulières PostgreSQL (255). Chaque insertion d'avis échouait (« invalid regular expression: invalid repetition
-- count(s) »), aucun avis n'était enregistré. Même forme, identifiant d'avis non borné par la regex, longueur totale
-- bornée à part.
alter table public.google_reviews drop constraint if exists google_reviews_review_name_check;
alter table public.google_reviews add constraint google_reviews_review_name_check check (
  char_length(review_name) <= 520
  and review_name ~ '^accounts/[0-9A-Za-z_-]{1,100}/locations/[0-9A-Za-z_-]{1,100}/reviews/[0-9A-Za-z_-]+$'
);
