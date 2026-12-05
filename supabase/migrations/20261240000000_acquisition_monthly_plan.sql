-- Prospection e-mail : plan d'envoi mensuel et cycle automatique (boîte d'envoi façon messagerie).
-- Un lot couvre 30 jours ; il est préparé au 20e jour du lot précédent et validé automatiquement 5 jours après sa
-- préparation si l'utilisateur ne fait rien. Additif et idempotent : aucune donnée existante n'est modifiée.

create table if not exists public.acquisition_send_batches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.acquisition_workspaces(id) on delete cascade,
  period_start date not null,
  period_end date not null,
  status text not null default 'pending_review' check (status in ('pending_review','approved','cancelled')),
  auto_approve_at timestamptz not null,
  approved_at timestamptz,
  approved_by text check (approved_by is null or char_length(approved_by) <= 120),
  follow_up boolean not null default true,
  planned_count integer not null default 0 check (planned_count between 0 and 5000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period_end >= period_start)
);
create unique index if not exists acquisition_send_batches_period on public.acquisition_send_batches(workspace_id, period_start) where status <> 'cancelled';
create index if not exists acquisition_send_batches_due on public.acquisition_send_batches(status, auto_approve_at);

alter table public.acquisition_messages
  add column if not exists batch_id uuid references public.acquisition_send_batches(id) on delete set null;
create index if not exists acquisition_messages_batch on public.acquisition_messages(batch_id) where batch_id is not null;

alter table public.acquisition_workspaces
  add column if not exists autopilot_enabled boolean not null default false,
  add column if not exists autopilot_follow_up boolean not null default true,
  add column if not exists autopilot_enabled_at timestamptz;

-- Accès serveur uniquement (service_role), comme le reste du module Acquisition.
alter table public.acquisition_send_batches enable row level security;
revoke all on public.acquisition_send_batches from public, anon, authenticated;
grant select, insert, update, delete on public.acquisition_send_batches to service_role;

notify pgrst, 'reload schema';
