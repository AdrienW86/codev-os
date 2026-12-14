-- Agent Blog : exception client par client quand l'IA du client est coupée (plafond IA à 0 €).
-- Case cochée : la rédaction et ses relectures obligatoires (vérification des faits, relecture éditoriale) gardent
-- une enveloppe mensuelle propre (lib/ai/budget.ts, BLOG_AI_OFF_ALLOWANCE_EUR). Les autres agents restent coupés.
-- Additive : colonne à false par défaut, aucun changement pour les clients existants.
alter table public.client_blog_agents
  add column if not exists ai_when_off boolean not null default false;

comment on column public.client_blog_agents.ai_when_off is
  'Agent Blog gardé quand l''IA du client est coupée (plafond 0 €), dans son enveloppe mensuelle propre.';
