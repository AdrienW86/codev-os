-- Audit du jour (demande de l'administrateur, 2026-12-03) : UNE notification par jour à 12 h (heure de Paris), clé
-- daily-audit:<AAAA-MM-JJ>:<points>:<clients>, lien /audit (tous les clients, une solution en un clic par problème).
-- Catégorie ajoutée aux préférences existantes (cloche et push pour ceux qui reçoivent déjà les échecs de publication).
alter table public.admin_notifications drop constraint if exists admin_notifications_category_check;
alter table public.admin_notifications add constraint admin_notifications_category_check
  check (category in ('report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank','daily_audit'));
alter table public.admin_notifications drop constraint if exists admin_notifications_href_check;
alter table public.admin_notifications add constraint admin_notifications_href_check
  check (href ~ '^/(reports|advertising/analyses|agents|publications|blog)/[0-9a-f-]{36}$' or href='/work?kind=incident' or href='/publications/review'
    or href ~ '^/clients/[0-9a-f-]{36}\?tab=(media|ads|health|overview)$' or href='/settings/whatsapp' or href='/notifications' or href='/publications/images' or href ~ '^/avis\?client=[0-9a-f-]{36}$'
    or href='/audit');
alter table public.admin_notification_preferences drop constraint if exists admin_notification_preferences_categories_check;
alter table public.admin_notification_preferences drop constraint if exists admin_notification_preferences_push_categories_check;
alter table public.admin_notification_preferences
  add constraint admin_notification_preferences_categories_check check (categories <@ array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank','daily_audit']),
  add constraint admin_notification_preferences_push_categories_check check (push_categories <@ array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank','daily_audit']),
  alter column categories set default array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank','daily_audit'];
update public.admin_notification_preferences set categories = categories || array['daily_audit']::text[] where not ('daily_audit' = any(categories));
update public.admin_notification_preferences set push_categories = push_categories || array['daily_audit']::text[]
  where 'delivery_failed' = any(push_categories) and not ('daily_audit' = any(push_categories));
create or replace function public.codev_unread_notifications(p_user_id text) returns bigint language sql security invoker set search_path=pg_catalog as $$
 select count(*) from public.admin_notifications n where n.category=any(coalesce((select categories from public.admin_notification_preferences where user_id=p_user_id),
  array['report_ready','analysis_completed','analysis_failed','incident','delivery_failed','media_received','media_missing','publication_review','blog_scheduled','negative_review','ads_alert','site_performance','local_rank','daily_audit']))
 and not exists(select 1 from public.admin_notification_reads r where r.user_id=p_user_id and r.notification_id=n.id);
$$;

notify pgrst, 'reload schema';
