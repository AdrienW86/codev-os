-- Clics venus de l'IA de Google (AI Overviews et AI Mode, comptés ensemble par Google) dans l'historique quotidien
-- Search Console : relevés par l'API Search Analytics avec `scope: "generativeAi"` (annonce Google du 9 décembre 2026,
-- données disponibles depuis le 18 mai 2026). Ni position moyenne ni détail par requête : Google ne les fournit pas.
-- null = non relevé (ou jour antérieur au 18 mai 2026), jamais un zéro inventé. Additif et idempotent, aucun droit modifié.
alter table public.search_console_daily_metrics add column if not exists ai_clicks integer;
alter table public.search_console_daily_metrics add column if not exists ai_impressions integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'search_console_daily_metrics_ai_check' and conrelid = 'public.search_console_daily_metrics'::regclass) then
    alter table public.search_console_daily_metrics add constraint search_console_daily_metrics_ai_check check (
      (ai_clicks is null and ai_impressions is null)
      or (ai_clicks is not null and ai_impressions is not null and ai_clicks >= 0 and ai_impressions >= 0 and ai_clicks <= ai_impressions)
    );
  end if;
end $$;

comment on column public.search_console_daily_metrics.ai_clicks is 'Clics venus des fonctions IA de Google (AI Overviews, AI Mode), inclus dans clicks ; null = non relevé.';
comment on column public.search_console_daily_metrics.ai_impressions is 'Impressions dans les fonctions IA de Google, incluses dans impressions ; null = non relevé.';
