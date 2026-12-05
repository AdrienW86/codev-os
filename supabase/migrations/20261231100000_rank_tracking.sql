-- Positions Google (Agent SEO, étape organic_rank) : suivi activé client par client, recherches choisies (10 au plus ;
-- vides = choisies automatiquement depuis le métier, la ville et Search Console). Les relevés vont dans metric_snapshots.
create table public.client_rank_tracking(
 client_id uuid primary key references public.clients(id) on delete cascade,
 enabled boolean not null default true,
 keywords text[] not null default '{}' check(cardinality(keywords) <= 10),
 updated_by text check(updated_by is null or updated_by ~ '^user_[a-zA-Z0-9_-]{1,200}$'),
 updated_at timestamptz not null default now()
);
alter table public.client_rank_tracking enable row level security;
revoke all on public.client_rank_tracking from public, anon, authenticated;
grant select, insert, update on public.client_rank_tracking to service_role;

-- Suivi activé d'emblée pour les 5 clients prioritaires désignés par l'agence (2026-11-30). Les autres l'activent
-- depuis Données et performances → Positions Google.
insert into public.client_rank_tracking(client_id, enabled)
select id, true from public.clients
where lower(coalesce(nullif(company_name, ''), name)) in ('protection nuisibles', 'couverture catalane', 'express nuisibles', 'code-v', 'jrenov')
on conflict (client_id) do nothing;
