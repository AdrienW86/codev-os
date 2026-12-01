-- DataForSEO : journal des dépenses (coût réel renvoyé par chaque réponse, par client, agent et étape) et plafond
-- mensuel commun. Aucune donnée de recherche, uniquement des compteurs. Lecture et écriture côté serveur seulement.
create table public.dataforseo_usage(
 id uuid primary key default gen_random_uuid(),
 agent text not null check(agent ~ '^[a-z][a-z-]{1,30}$'),
 step text not null check(step ~ '^[a-z][a-z_]{1,40}$'),
 client_id uuid references public.clients(id) on delete set null,
 endpoint text not null check(endpoint ~ '^[a-z][a-z_/-]{1,80}$'),
 mode text not null check(mode in ('live','priority','standard')),
 tasks integer not null check(tasks between 1 and 10000),
 cost_usd numeric(10,6) not null check(cost_usd between 0 and 100),
 estimated boolean not null default false,
 created_at timestamptz not null default now()
);
create index dataforseo_usage_recent on public.dataforseo_usage(created_at desc);
create index dataforseo_usage_client_recent on public.dataforseo_usage(client_id, created_at desc);
alter table public.dataforseo_usage enable row level security;
revoke all on public.dataforseo_usage from public, anon, authenticated;
grant select, insert on public.dataforseo_usage to service_role;

-- Une seule ligne (id = true) : plafond mensuel en dollars. Sans ligne, le plafond par défaut (20 $) s'applique.
create table public.dataforseo_settings(
 id boolean primary key default true check(id),
 monthly_cap_usd numeric(7,2) not null check(monthly_cap_usd between 0 and 500),
 updated_by text check(updated_by is null or updated_by ~ '^user_[a-zA-Z0-9_-]{1,200}$'),
 updated_at timestamptz not null default now()
);
alter table public.dataforseo_settings enable row level security;
revoke all on public.dataforseo_settings from public, anon, authenticated;
grant select, insert, update on public.dataforseo_settings to service_role;
