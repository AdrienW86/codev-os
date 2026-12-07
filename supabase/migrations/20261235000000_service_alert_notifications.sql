-- Notifications de défaillance par service (demande de l'administrateur, 2026-12-03) : en plus des échecs de publication,
-- de l'avis Google négatif et de l'avis mensuel, on notifie seulement :
--  - ads_alert : une campagne Google Ads défaillante (peu de clics pour son budget, CPC en forte hausse, dépense sans conversion…) ;
--  - site_performance : un test Lighthouse mauvais (score faible ou baisse nette) ;
--  - local_rank : une fiche Google qui gagne ou perd une place dans le classement local.
-- Lien vers la fiche client (onglet ads / health / overview). Ajoutées aux préférences qui reçoivent déjà les échecs de publication.
alter table public.admin_notifications drop constraint if exists admin_notifications_category_check;
alter table public.admin_notifications add constraint admin_notifications_category_check
  check (category in ('report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank'));
alter table public.admin_notifications drop constraint if exists admin_notifications_href_check;
alter table public.admin_notifications add constraint admin_notifications_href_check
  check (href ~ '^/(reports|advertising/analyses|agents|publications|blog)/[0-9a-f-]{36}$' or href='/work?kind=incident' or href='/publications/review'
    or href ~ '^/clients/[0-9a-f-]{36}\?tab=(media|ads|health|overview)$' or href='/settings/whatsapp' or href='/notifications' or href='/publications/images' or href ~ '^/avis\?client=[0-9a-f-]{36}$');
alter table public.admin_notification_preferences drop constraint if exists admin_notification_preferences_categories_check;
alter table public.admin_notification_preferences drop constraint if exists admin_notification_preferences_push_categories_check;
alter table public.admin_notification_preferences
  add constraint admin_notification_preferences_categories_check check (categories <@ array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank']),
  add constraint admin_notification_preferences_push_categories_check check (push_categories <@ array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank']),
  alter column categories set default array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank'];
update public.admin_notification_preferences set categories = categories || array['ads_alert','site_performance','local_rank']::text[]
  where not (categories @> array['ads_alert','site_performance','local_rank']::text[]);
update public.admin_notification_preferences set push_categories = push_categories || array(select unnest(array['ads_alert','site_performance','local_rank']) except select unnest(push_categories))
  where 'delivery_failed' = any(push_categories);
update public.admin_notification_preferences set categories = array(select distinct unnest(categories));
create or replace function public.codev_unread_notifications(p_user_id text) returns bigint language sql security invoker set search_path=pg_catalog as $$
 select count(*) from public.admin_notifications n where n.category=any(coalesce((select categories from public.admin_notification_preferences where user_id=p_user_id),
  array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank']))
 and not exists(select 1 from public.admin_notification_reads r where r.user_id=p_user_id and r.notification_id=n.id);
$$;

notify pgrst, 'reload schema';
