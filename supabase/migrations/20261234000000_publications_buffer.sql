-- Buffer, fournisseur de connexion pour TikTok (publication publique par l'accès officiel de Buffer).
-- Chaque client crée son propre compte Buffer (offre gratuite, API incluse) ; sa clé API est saisie dans CODE-V OS,
-- vérifiée chez Buffer et rangée CHIFFRÉE dans le coffre (publication_credential_secrets) : la base ne voit qu'une
-- référence opaque, comme pour les jetons OAuth. Les chaînes TikTok du compte Buffer deviennent des comptes de
-- publication (provider « buffer », plateforme « tiktok ») qu'un administrateur choisit dans le canal TikTok.
-- Additive : aucune ligne existante n'est modifiée ; la connexion TikTok directe reste disponible.

-- 1) Fournisseur accepté partout où les fournisseurs de publication le sont (contrôles, coffre, états, RPC).
create or replace function publications_private.connection_provider(p_provider text)
returns boolean language sql immutable set search_path to 'pg_catalog' as $$
 select coalesce(p_provider in('meta','google_business_profile','tiktok','snapchat','buffer'),false);
$$;
-- 2) Buffer ne sert que TikTok (Snapchat n'est pas géré par Buffer ; Meta et Google restent en direct).
create or replace function publications_private.connection_provider_platform(p_provider text, p_platform text)
returns boolean language sql immutable set search_path to 'pg_catalog' as $$
 select coalesce((p_provider='meta' and p_platform in('facebook','instagram')) or (p_provider='google_business_profile' and p_platform='google_business_profile')
  or (p_provider='tiktok' and p_platform='tiktok') or (p_provider='snapchat' and p_platform='snapchat') or (p_provider='buffer' and p_platform='tiktok'),false);
$$;
-- 3) Comptes disponibles : le fournisseur de la connexion (texte non sensible) permet d'afficher « via Buffer » et de
--    calculer la disponibilité avec la bonne connexion. Même définition qu'avant, une clé de plus.
create or replace function public.publication_accounts_available(p_client_id uuid) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'platform',a.platform,'display_name',a.display_name,'status',a.status,'enabled',a.enabled,
   'connection_status',c.status,'assignable',publications_private.account_assignable(a.id,a.client_id,a.platform),
   'used_by_other_client',publications_private.account_used_by_other_client(a.id),'provider',c.provider) order by a.platform,a.display_name,a.id),'[]'::jsonb)
 from public.publication_accounts a join public.client_connections c on c.id=a.connection_id and c.client_id=a.client_id
 where a.client_id=p_client_id;
$$;
revoke all on function public.publication_accounts_available(uuid) from public,anon,authenticated;
grant execute on function public.publication_accounts_available(uuid) to service_role;
