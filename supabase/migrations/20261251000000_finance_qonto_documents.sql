-- CODE-V OS Finance (étape 3) : devis et factures créés dans Qonto depuis CODE-V OS.
-- Toujours en BROUILLON dans Qonto ; l'administrateur valide et envoie au client d'un clic. Aucun virement, jamais.
-- Écritures Qonto coupées tant que writes_enabled = false (réglage dans /finance).
create table if not exists public.finance_qonto_settings (
 id smallint primary key default 1 check (id = 1),
 writes_enabled boolean not null default false,
 -- Prépare le 1er de chaque mois une facture brouillon par client à partir de ses contrats mensuels actifs.
 monthly_drafts boolean not null default false,
 -- Taux de TVA au format Qonto (« 0.2 » = 20 %, « 0 » = pas de TVA) et mention d'exonération éventuelle.
 vat_rate text not null default '0.2' check (vat_rate ~ '^(0|0\.[0-9]{1,4}|1)$'),
 vat_exemption_reason text check (length(vat_exemption_reason) <= 300),
 terms_and_conditions text not null default 'Paiement à réception de facture.' check (length(terms_and_conditions) between 1 and 3000),
 payment_days integer not null default 30 check (payment_days between 0 and 120),
 quote_validity_days integer not null default 30 check (quote_validity_days between 1 and 365),
 updated_by text,
 updated_at timestamptz not null default now()
);
insert into public.finance_qonto_settings(id) values (1) on conflict (id) do nothing;

create table if not exists public.finance_qonto_documents (
 id uuid primary key default gen_random_uuid(),
 kind text not null check (kind in ('quote','invoice')),
 client_id uuid not null references public.clients(id) on delete restrict,
 qonto_id text unique check (length(qonto_id) <= 100),
 qonto_client_id text check (length(qonto_client_id) <= 100),
 -- pending : création en cours ; draft : brouillon dans Qonto ; sent : validé et envoyé ; failed : refusé par Qonto ;
 -- deleted : brouillon supprimé. Un document validé n'est jamais supprimé (seulement annulable dans Qonto).
 status text not null default 'pending' check (status in ('pending','draft','sent','failed','deleted')),
 source text not null default 'manual' check (source in ('manual','monthly')),
 period text check (period ~ '^\d{4}-\d{2}$'),
 number text check (length(number) <= 100),
 title text not null check (length(title) between 2 and 200),
 lines jsonb not null default '[]'::jsonb,
 total_ht_cents bigint not null default 0 check (total_ht_cents >= 0),
 issue_date date not null,
 due_date date,
 error text check (length(error) <= 500),
 created_by text,
 sent_at timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists finance_qonto_documents_client_idx on public.finance_qonto_documents(client_id,created_at desc);
-- Une seule facture mensuelle par client et par mois (hors brouillon supprimé).
create unique index if not exists finance_qonto_documents_monthly_uidx on public.finance_qonto_documents(client_id,period)
 where source = 'monthly' and status <> 'deleted';

alter table public.finance_qonto_settings enable row level security;
alter table public.finance_qonto_documents enable row level security;
revoke all on table public.finance_qonto_settings,public.finance_qonto_documents from public,anon,authenticated;
grant select,insert,update on table public.finance_qonto_settings,public.finance_qonto_documents to service_role;

notify pgrst, 'reload schema';
