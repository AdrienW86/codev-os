-- CODE-V OS Finance (étape 2) : suivi des paiements clients à partir des factures émises dans Qonto.
-- LECTURE SEULE côté Qonto : l'application ne fait que des GET sur /v2/client_invoices (aucune facture créée,
-- modifiée, annulée ni marquée payée ; aucun virement). Ces tables sont une copie locale, recalculée à chaque synchro.
create table if not exists public.finance_qonto_invoices (
 qonto_id text primary key check (length(qonto_id) between 1 and 100),
 number text check (length(number) <= 100),
 status text not null check (status in ('draft','unpaid','paid','canceled')),
 qonto_client_id text check (length(qonto_client_id) <= 100),
 qonto_client_name text check (length(qonto_client_name) <= 300),
 total_cents bigint not null check (total_cents >= 0),
 currency char(3) not null default 'EUR',
 issue_date date,
 due_date date,
 paid_at timestamptz,
 synced_at timestamptz not null default now()
);
create index if not exists finance_qonto_invoices_client_idx on public.finance_qonto_invoices(qonto_client_id,status,due_date);

-- Correspondance client Qonto → client CODE-V OS. source = auto (même nom ou même e-mail, recalculée à chaque synchro)
-- ou manual (choix de l'administrateur, jamais écrasé). client_id NULL + manual = « pas un client suivi ».
create table if not exists public.finance_qonto_client_links (
 qonto_client_id text primary key check (length(qonto_client_id) between 1 and 100),
 qonto_client_name text check (length(qonto_client_name) <= 300),
 client_id uuid references public.clients(id) on delete set null,
 source text not null check (source in ('auto','manual')),
 updated_by text,
 updated_at timestamptz not null default now()
);
create index if not exists finance_qonto_links_client_idx on public.finance_qonto_client_links(client_id) where client_id is not null;

-- État de la dernière synchro (une seule ligne) : jamais de secret, seulement un code d'erreur lisible.
create table if not exists public.finance_qonto_sync_state (
 id smallint primary key default 1 check (id = 1),
 last_attempt_at timestamptz,
 last_success_at timestamptz,
 last_error text check (length(last_error) <= 300),
 invoices_count integer not null default 0 check (invoices_count >= 0)
);
insert into public.finance_qonto_sync_state(id) values (1) on conflict (id) do nothing;

-- Serveur uniquement ; jamais d'accès direct depuis les rôles navigateur.
alter table public.finance_qonto_invoices enable row level security;
alter table public.finance_qonto_client_links enable row level security;
alter table public.finance_qonto_sync_state enable row level security;
revoke all on table public.finance_qonto_invoices,public.finance_qonto_client_links,public.finance_qonto_sync_state from public,anon,authenticated;
grant select,insert,update,delete on table public.finance_qonto_invoices,public.finance_qonto_client_links to service_role;
grant select,insert,update on table public.finance_qonto_sync_state to service_role;

notify pgrst, 'reload schema';
