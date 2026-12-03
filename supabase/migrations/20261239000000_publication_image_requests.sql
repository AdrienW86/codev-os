-- Demandes d'image à ChatGPT (demande de l'administrateur, 2026-12-03 : pas de clé API supplémentaire).
-- Quand l'Agent Photo (Claude) ne trouve aucune photo utilisable dans le Drive du client, il dépose ici le brief de
-- l'image. Le passage horaire de ChatGPT (tâche planifiée de l'abonnement ChatGPT, connecteur Supabase) prend les
-- demandes, génère l'image, la range dans le sous-dossier « Images IA CODE-V » du dossier Drive du client et marque la
-- demande livrée. CODE-V OS importe l'image EN ATTENTE de validation : rien n'est attaché sans l'administrateur.
-- ChatGPT passe UNIQUEMENT par les quatre fonctions codev_image_request_* ci-dessous (lecture des demandes ouvertes,
-- prise en charge, livraison, échec) : aucune autre écriture, aucune donnée métier modifiée.
-- Aucune donnée existante n'est modifiée.

create table if not exists public.publication_image_requests (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  run_id uuid not null references public.publication_agent_v2_runs(id) on delete cascade,
  publication_ids uuid[] not null check (cardinality(publication_ids) between 1 and 5),
  brief text not null check (char_length(brief) between 20 and 4000),
  purpose text check (purpose is null or char_length(purpose) <= 300),
  constraints text not null default '' check (char_length(constraints) <= 2000),
  format text not null check (char_length(format) between 1 and 200),
  drive_folder_id text not null check (drive_folder_id ~ '^[a-zA-Z0-9_-]{10,200}$'),
  file_name text not null check (file_name ~ '^[a-z0-9-]{8,80}$'),
  priority text not null default 'normal' check (priority in ('normal','urgent')),
  status text not null default 'pending' check (status in ('pending','generating','delivered','failed','imported','cancelled')),
  attempts integer not null default 0 check (attempts between 0 and 20),
  generated_file_id text check (generated_file_id is null or generated_file_id ~ '^[a-zA-Z0-9_-]{10,200}$'),
  generated_file_url text check (generated_file_url is null or (char_length(generated_file_url) <= 500 and generated_file_url ~ '^https://')),
  error_message text check (error_message is null or char_length(error_message) <= 1000),
  imported_image_id uuid references public.publication_generated_images(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  claimed_at timestamptz,
  processed_at timestamptz,
  imported_at timestamptz,
  check (status <> 'delivered' or generated_file_id is not null),
  check (status <> 'imported' or imported_image_id is not null)
);
create index if not exists publication_image_requests_open_idx on public.publication_image_requests (status, priority desc, created_at);
create index if not exists publication_image_requests_run_idx on public.publication_image_requests (run_id);
-- Une seule demande ouverte par préparation (anti-doublon).
create unique index if not exists publication_image_requests_one_open on public.publication_image_requests (run_id) where status in ('pending','generating','delivered');

alter table public.publication_image_requests enable row level security;
revoke all on public.publication_image_requests from public, anon, authenticated;
grant select, insert, update on public.publication_image_requests to service_role;

-- Lecture des demandes à traiter (urgentes d'abord), avec le nom du client pour le compte rendu de ChatGPT.
create or replace function public.codev_image_requests_open(p_limit integer default 5)
returns table (id uuid, client_name text, priority text, status text, brief text, purpose text, constraints text, format text,
  drive_folder_id text, drive_subfolder text, file_name text, attempts integer, previous_error text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select r.id, c.name, r.priority, r.status, r.brief, r.purpose, r.constraints, r.format, r.drive_folder_id, 'Images IA CODE-V'::text,
    r.file_name, r.attempts,
    (select f.error_message from public.publication_image_requests f where f.run_id = r.run_id and f.status = 'failed' order by f.updated_at desc limit 1),
    r.created_at
  from public.publication_image_requests r join public.clients c on c.id = r.client_id
  where r.status in ('pending','generating')
  order by (r.priority = 'urgent') desc, r.created_at
  limit greatest(1, least(coalesce(p_limit, 5), 10));
$$;

-- Prise en charge : « à faire » → « en cours ». Faux si la demande n'est plus à faire (déjà prise, annulée…).
create or replace function public.codev_image_request_claim(p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  update public.publication_image_requests set status = 'generating', claimed_at = now(), attempts = attempts + 1, updated_at = now()
  where id = p_id and status = 'pending' and attempts < 20;
  get diagnostics v_count = row_count;
  return v_count = 1;
end $$;

-- Livraison : l'image est dans le Drive du client (identifiant de fichier obligatoire, lien facultatif).
create or replace function public.codev_image_request_deliver(p_id uuid, p_file_id text, p_file_url text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  if p_file_id is null or p_file_id !~ '^[a-zA-Z0-9_-]{10,200}$' then raise exception 'invalid drive file id'; end if;
  if p_file_url is not null and (char_length(p_file_url) > 500 or p_file_url !~ '^https://') then raise exception 'invalid file url'; end if;
  update public.publication_image_requests set status = 'delivered', generated_file_id = p_file_id, generated_file_url = p_file_url,
    error_message = null, processed_at = now(), updated_at = now()
  where id = p_id and status in ('pending','generating');
  get diagnostics v_count = row_count;
  return v_count = 1;
end $$;

-- Échec : ChatGPT n'a pas pu produire ou déposer l'image (message court, sans secret).
create or replace function public.codev_image_request_fail(p_id uuid, p_message text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  update public.publication_image_requests set status = 'failed',
    error_message = left(coalesce(nullif(btrim(p_message), ''), 'Échec sans précision.'), 1000), processed_at = now(), updated_at = now()
  where id = p_id and status in ('pending','generating');
  get diagnostics v_count = row_count;
  return v_count = 1;
end $$;

revoke all on function public.codev_image_requests_open(integer) from public, anon, authenticated;
revoke all on function public.codev_image_request_claim(uuid) from public, anon, authenticated;
revoke all on function public.codev_image_request_deliver(uuid, text, text) from public, anon, authenticated;
revoke all on function public.codev_image_request_fail(uuid, text) from public, anon, authenticated;
grant execute on function public.codev_image_requests_open(integer) to service_role;
grant execute on function public.codev_image_request_claim(uuid) to service_role;
grant execute on function public.codev_image_request_deliver(uuid, text, text) to service_role;
grant execute on function public.codev_image_request_fail(uuid, text) to service_role;

-- Rapports à la demande : contrôle de périmètre durci (un champ manquant de scope donnait NULL, donc accepté).
-- Relevé par la vérification de la migration 20261238000000 le 2026-12-03. Aucune ligne « custom » invalide n'existe.
alter table public.reports drop constraint if exists reports_custom_scope_check;
alter table public.reports add constraint reports_custom_scope_check check (
  kind <> 'custom' or coalesce((scope ->> 'service') in ('all','google_ads','search','site','social')
    and (scope ->> 'start') = period_start::text and (scope ->> 'end') = period_end::text, false)
);
