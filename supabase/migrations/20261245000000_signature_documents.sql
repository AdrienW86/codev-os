-- Agent Documents à signer : modèles (mandats, contrats…), demandes de signature électronique simple envoyées au client,
-- code à usage unique par e-mail, dossier de preuve et PDF scellé. Additif et idempotent. Accès service_role uniquement
-- (RLS active, aucun droit anon/authenticated). Le journal de preuve est en ajout seul (ni modification ni suppression),
-- et le texte signé, son empreinte et le PDF ne peuvent plus changer une fois la signature enregistrée.

-- Réglages de l'agence (une seule ligne) : identité légale de CODE-V reprise dans les modèles, adresse d'envoi.
create table if not exists public.signature_settings (
  id boolean primary key default true check (id),
  agency_name text check (agency_name is null or char_length(agency_name) between 2 and 160),
  agency_legal_form text check (agency_legal_form is null or char_length(agency_legal_form) <= 120),
  agency_siret text check (agency_siret is null or agency_siret ~ '^[0-9]{14}$'),
  agency_address text check (agency_address is null or char_length(agency_address) between 5 and 300),
  agency_representative text check (agency_representative is null or char_length(agency_representative) between 2 and 160),
  -- Expéditeur : nom affiché et adresse sur le domaine déjà vérifié pour les envois (celui d'EMAIL_FROM).
  from_name text check (from_name is null or char_length(from_name) between 2 and 80),
  from_address text check (from_address is null or (char_length(from_address) between 6 and 254 and from_address = lower(from_address))),
  reply_to text check (reply_to is null or (char_length(reply_to) between 6 and 254 and reply_to = lower(reply_to))),
  -- Copie du PDF signé et alertes (signature, refus) envoyées à cette adresse.
  notify_email text check (notify_email is null or (char_length(notify_email) between 6 and 254 and notify_email = lower(notify_email))),
  updated_at timestamptz not null default now(),
  updated_by text check (updated_by is null or char_length(updated_by) <= 120)
);

-- Modèles personnalisés (les modèles fournis sont dans le code). Champs écrits dans le texte : {{Libellé}} rempli par
-- l'agence, {{?Libellé}} rempli par le signataire, {{@agence_…}} repris des réglages.
create table if not exists public.signature_templates (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 3 and 160),
  description text check (description is null or char_length(description) <= 400),
  body text not null check (char_length(body) between 20 and 40000),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text check (updated_by is null or char_length(updated_by) <= 120)
);

create table if not exists public.signature_requests (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references public.clients(id) on delete set null,
  -- Modèle d'origine (clé du modèle fourni ou identifiant du modèle personnalisé) ; le texte est copié ici.
  template_ref text not null check (char_length(template_ref) between 2 and 80),
  title text not null check (char_length(title) between 3 and 160),
  body text not null check (char_length(body) between 20 and 40000),
  -- Valeurs des champs (clé → texte) : celles de l'agence, puis celles saisies par le signataire.
  field_values jsonb not null default '{}'::jsonb check (jsonb_typeof(field_values) = 'object'),
  signer_name text not null check (char_length(signer_name) between 2 and 120),
  signer_email text not null check (char_length(signer_email) between 6 and 254 and signer_email = lower(signer_email)),
  message text check (message is null or char_length(message) <= 2000),
  status text not null default 'draft' check (status in ('draft','sent','signed','declined','expired','cancelled')),
  sent_at timestamptz,
  opened_at timestamptz,
  expires_at timestamptz,
  reminders_sent smallint not null default 0 check (reminders_sent between 0 and 2),
  last_reminder_at timestamptz,
  -- Code à usage unique : empreinte HMAC seulement, lié à l'empreinte du texte présenté au signataire.
  otp_hash text check (otp_hash is null or otp_hash ~ '^[a-f0-9]{64}$'),
  otp_document_sha256 text check (otp_document_sha256 is null or otp_document_sha256 ~ '^[a-f0-9]{64}$'),
  otp_expires_at timestamptz,
  otp_attempts smallint not null default 0 check (otp_attempts between 0 and 50),
  otp_sent_count smallint not null default 0 check (otp_sent_count between 0 and 50),
  -- Signature : texte final figé, empreinte SHA-256, nom saisi, adresse IP et navigateur, PDF scellé (base64).
  final_text text check (final_text is null or char_length(final_text) <= 60000),
  document_sha256 text check (document_sha256 is null or document_sha256 ~ '^[a-f0-9]{64}$'),
  signed_at timestamptz,
  signed_name text check (signed_name is null or char_length(signed_name) between 2 and 120),
  signer_ip text check (signer_ip is null or char_length(signer_ip) <= 64),
  signer_user_agent text check (signer_user_agent is null or char_length(signer_user_agent) <= 400),
  signed_pdf_base64 text check (signed_pdf_base64 is null or char_length(signed_pdf_base64) <= 6000000),
  pdf_sha256 text check (pdf_sha256 is null or pdf_sha256 ~ '^[a-f0-9]{64}$'),
  declined_reason text check (declined_reason is null or char_length(declined_reason) <= 500),
  closed_at timestamptz,
  created_by text check (created_by is null or char_length(created_by) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'signed' or (final_text is not null and document_sha256 is not null and signed_at is not null and signed_pdf_base64 is not null))
);
create index if not exists signature_requests_client on public.signature_requests(client_id, created_at desc);
create index if not exists signature_requests_open on public.signature_requests(sent_at) where status = 'sent';

-- Journal de preuve : chaque étape (création, envoi, ouverture, code, signature, refus, relance) avec date, IP, navigateur.
create table if not exists public.signature_events (
  id bigint generated always as identity primary key,
  request_id uuid not null references public.signature_requests(id) on delete restrict,
  kind text not null check (kind in ('created','sent','opened','fields_completed','code_sent','code_failed','signed','declined','reminder','expired','cancelled','copy_sent','copy_failed')),
  at timestamptz not null default now(),
  ip text check (ip is null or char_length(ip) <= 64),
  user_agent text check (user_agent is null or char_length(user_agent) <= 400),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object')
);
create index if not exists signature_events_request on public.signature_events(request_id, at);

-- Preuve intangible : le journal ne se modifie ni ne se supprime ; une demande signée ne change plus de contenu.
create or replace function public.signature_events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'signature_events est en ajout seul';
end $$;
drop trigger if exists signature_events_no_change on public.signature_events;
create trigger signature_events_no_change before update or delete on public.signature_events
  for each row execute function public.signature_events_append_only();

create or replace function public.signature_requests_freeze_signed() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'signed' then raise exception 'document signé : suppression interdite'; end if;
    return old;
  end if;
  if old.status = 'signed' and (new.status is distinct from old.status or new.final_text is distinct from old.final_text
    or new.document_sha256 is distinct from old.document_sha256 or new.signed_at is distinct from old.signed_at
    or new.signed_name is distinct from old.signed_name or new.signed_pdf_base64 is distinct from old.signed_pdf_base64
    or new.pdf_sha256 is distinct from old.pdf_sha256 or new.field_values is distinct from old.field_values or new.body is distinct from old.body
    or new.signer_email is distinct from old.signer_email or new.signer_ip is distinct from old.signer_ip) then
    raise exception 'document signé : contenu figé';
  end if;
  return new;
end $$;
drop trigger if exists signature_requests_frozen on public.signature_requests;
create trigger signature_requests_frozen before update or delete on public.signature_requests
  for each row execute function public.signature_requests_freeze_signed();

alter table public.signature_settings enable row level security;
alter table public.signature_templates enable row level security;
alter table public.signature_requests enable row level security;
alter table public.signature_events enable row level security;
revoke all on public.signature_settings, public.signature_templates, public.signature_requests, public.signature_events from anon, authenticated;

notify pgrst, 'reload schema';
