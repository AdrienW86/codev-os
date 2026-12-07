-- Autonomie étendue Google Ads (autorisation permanente de l'administrateur, 2026-12-03 : tout s'applique seul sauf
-- budget, enchères au-delà du plafond du client et textes publics).
-- 1. Journal : pause d'un mot-clé coûteux sans conversion (kind keyword_pause, ressource adGroupCriteria, annulable).
-- 2. Réglage : plafond de coût par clic du client (alerte au-delà ; jamais une écriture d'enchère).
alter table public.ads_autopilot_changes drop constraint if exists ads_autopilot_changes_kind_check;
alter table public.ads_autopilot_changes add constraint ads_autopilot_changes_kind_check check (kind in ('negative_keyword_add','keyword_pause'));
alter table public.ads_autopilot_changes drop constraint if exists ads_autopilot_changes_reason_check;
alter table public.ads_autopilot_changes add constraint ads_autopilot_changes_reason_check check (reason in ('client_exclusion','off_target_waste','costly_no_conversion'));
alter table public.ads_autopilot_changes drop constraint if exists ads_autopilot_changes_match_type_check;
alter table public.ads_autopilot_changes add constraint ads_autopilot_changes_match_type_check check (match_type in ('EXACT','PHRASE','BROAD'));
alter table public.ads_autopilot_changes drop constraint if exists ads_autopilot_changes_resource_name_check;
alter table public.ads_autopilot_changes add constraint ads_autopilot_changes_resource_name_check
  check (resource_name ~ '^customers/[0-9]{10}/campaignCriteria/[0-9]+~[0-9]+$' or resource_name ~ '^customers/[0-9]{10}/adGroupCriteria/[0-9]+~[0-9]+$');
drop index if exists public.ads_autopilot_changes_active_uniq;
create unique index ads_autopilot_changes_active_uniq on public.ads_autopilot_changes (client_id, campaign_id, kind, lower(keyword), match_type)
  where status in ('pending','applied','uncertain');
alter table public.ads_autopilot_settings add column if not exists max_cpc_eur numeric(6,2)
  check (max_cpc_eur is null or (max_cpc_eur > 0 and max_cpc_eur <= 100));
notify pgrst, 'reload schema';
