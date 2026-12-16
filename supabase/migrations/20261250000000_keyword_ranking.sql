-- Classement Google du jour par mot clé Google Ads (demande de l'administrateur, 2026-12-16).
-- 1) Réglages par client : mots clés de la campagne (10 au plus) et villes d'où les poser (5 au plus, nom + coordonnées).
--    Vides = rien n'est relevé.
alter table public.client_competitor_watch
  add column if not exists ads_keywords jsonb not null default '[]'::jsonb
  check (jsonb_typeof(ads_keywords) = 'array' and jsonb_array_length(ads_keywords) <= 10),
  add column if not exists ads_cities jsonb not null default '[]'::jsonb
  check (jsonb_typeof(ads_cities) = 'array' and jsonb_array_length(ads_cities) <= 5);

-- 2) Alerte du jour : catégorie keyword_rank (une notification par client et par jour, clé keyword_rank:<jour>:<alertes>:<client>),
--    lien vers Données et performances → Concurrence du client. Ajoutée aux préférences existantes (cloche, et push pour ceux
--    qui reçoivent déjà les alertes Google Ads).
alter table public.admin_notifications drop constraint if exists admin_notifications_category_check;
alter table public.admin_notifications add constraint admin_notifications_category_check
  check (category in ('report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank','daily_audit','keyword_rank'));
alter table public.admin_notifications drop constraint if exists admin_notifications_href_check;
alter table public.admin_notifications add constraint admin_notifications_href_check
  check (href ~ '^/(reports|advertising/analyses|agents|publications|blog)/[0-9a-f-]{36}$' or href='/work?kind=incident' or href='/publications/review'
    or href ~ '^/clients/[0-9a-f-]{36}\?tab=(media|ads|health|overview)$' or href='/settings/whatsapp' or href='/notifications' or href='/publications/images' or href ~ '^/avis\?client=[0-9a-f-]{36}$'
    or href='/audit' or href ~ '^/analytics\?source=competition&client=[0-9a-f-]{36}$');
alter table public.admin_notification_preferences drop constraint if exists admin_notification_preferences_categories_check;
alter table public.admin_notification_preferences drop constraint if exists admin_notification_preferences_push_categories_check;
alter table public.admin_notification_preferences
  add constraint admin_notification_preferences_categories_check check (categories <@ array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank','daily_audit','keyword_rank']),
  add constraint admin_notification_preferences_push_categories_check check (push_categories <@ array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank','daily_audit','keyword_rank']),
  alter column categories set default array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank','daily_audit','keyword_rank'];
update public.admin_notification_preferences set categories = categories || array['keyword_rank']::text[] where not ('keyword_rank' = any(categories));
update public.admin_notification_preferences set push_categories = push_categories || array['keyword_rank']::text[]
  where 'ads_alert' = any(push_categories) and not ('keyword_rank' = any(push_categories));
create or replace function public.codev_unread_notifications(p_user_id text) returns bigint language sql security invoker set search_path=pg_catalog as $$
 select count(*) from public.admin_notifications n where n.category=any(coalesce((select categories from public.admin_notification_preferences where user_id=p_user_id),
  array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank','daily_audit','keyword_rank']))
 and not exists(select 1 from public.admin_notification_reads r where r.user_id=p_user_id and r.notification_id=n.id);
$$;

notify pgrst, 'reload schema';
