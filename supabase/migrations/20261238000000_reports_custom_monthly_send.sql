-- Rapports clients (demande de l'administrateur, 2026-12-03) :
-- 1. Rapport à la demande (kind « custom ») : période et service choisis, un nouveau rapport à chaque génération, hors
--    de l'index d'unicité des rapports récurrents (weekly / monthly). Périmètre dans scope {service, start, end}.
-- 2. Rapport global mensuel généré le 1er à 6 h (heure de Paris) et envoyé seul au client le 1er dès 9 h.
alter table public.reports drop constraint if exists reports_kind_check;
alter table public.reports add constraint reports_kind_check check (kind in ('weekly','monthly','google_ads','custom'));
alter table public.reports drop constraint if exists reports_custom_scope_check;
alter table public.reports add constraint reports_custom_scope_check check (kind <> 'custom' or (
  scope->>'service' in ('all','google_ads','search','site','social') and scope->>'start' = period_start::text and scope->>'end' = period_end::text));
update public.automations set schedule = jsonb_build_object('time','06:00','monthDay',1), next_run_at = '2027-01-01T05:00:00Z'
  where run_type = 'report.generate' and config->>'kind' = 'monthly' and client_id is null;

notify pgrst, 'reload schema';
