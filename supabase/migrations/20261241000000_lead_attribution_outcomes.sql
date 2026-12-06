-- Chaîne résultat par client : annonce ou publication → demande → devis → signature → montant.
-- 1. Origine de chaque demande (identifiant de clic Google Ads, UTM, page d'arrivée, site d'origine, consentement).
-- 2. Résultat de chaque demande (devis envoyé et montant, signature et montant).
-- 3. File d'import des demandes qualifiées et des signatures dans Google Ads (conversions hors ligne).
-- Additif et idempotent : aucune donnée existante n'est modifiée ; les demandes déjà reçues restent « origine inconnue ».

alter table public.leads
  add column if not exists gclid text check (gclid is null or gclid ~ '^[A-Za-z0-9_-]{10,200}$'),
  add column if not exists gbraid text check (gbraid is null or gbraid ~ '^[A-Za-z0-9_-]{10,200}$'),
  add column if not exists wbraid text check (wbraid is null or wbraid ~ '^[A-Za-z0-9_-]{10,200}$'),
  add column if not exists utm_source text check (utm_source is null or char_length(utm_source) <= 120),
  add column if not exists utm_medium text check (utm_medium is null or char_length(utm_medium) <= 120),
  add column if not exists utm_campaign text check (utm_campaign is null or char_length(utm_campaign) <= 120),
  add column if not exists utm_term text check (utm_term is null or char_length(utm_term) <= 120),
  add column if not exists utm_content text check (utm_content is null or char_length(utm_content) <= 120),
  add column if not exists landing_url text check (landing_url is null or char_length(landing_url) <= 500),
  add column if not exists referrer_host text check (referrer_host is null or char_length(referrer_host) <= 200),
  add column if not exists channel text not null default 'unknown'
    check (channel in ('google_ads','google_business','social','organic','email','referral','direct','manual','unknown')),
  add column if not exists ad_consent text not null default 'unknown' check (ad_consent in ('granted','denied','unknown')),
  add column if not exists quote_sent_at timestamptz,
  add column if not exists quote_amount_eur numeric(12,2) check (quote_amount_eur is null or quote_amount_eur >= 0),
  add column if not exists won_at timestamptz,
  add column if not exists won_amount_eur numeric(12,2) check (won_amount_eur is null or won_amount_eur >= 0);
create index if not exists leads_client_channel on public.leads(client_id, channel, received_at desc);

alter table public.lead_settings
  add column if not exists ads_conversions_enabled boolean not null default false,
  add column if not exists ads_lead_action text check (ads_lead_action is null or ads_lead_action ~ '^customers/[0-9]{10}/conversionActions/[0-9]+$'),
  add column if not exists ads_won_action text check (ads_won_action is null or ads_won_action ~ '^customers/[0-9]{10}/conversionActions/[0-9]+$');

create table if not exists public.lead_ads_conversions (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  kind text not null check (kind in ('lead','won')),
  status text not null default 'pending' check (status in ('pending','uploaded','failed','skipped')),
  conversion_action text check (conversion_action is null or conversion_action ~ '^customers/[0-9]{10}/conversionActions/[0-9]+$'),
  conversion_at timestamptz not null,
  value_eur numeric(12,2) check (value_eur is null or value_eur >= 0),
  matched_by text check (matched_by is null or matched_by in ('click_id','user_data')),
  attempts integer not null default 0 check (attempts between 0 and 50),
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null or char_length(last_error) <= 300),
  uploaded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (lead_id, kind)
);
create index if not exists lead_ads_conversions_due on public.lead_ads_conversions(status, next_attempt_at);
create index if not exists lead_ads_conversions_client on public.lead_ads_conversions(client_id, created_at desc);

-- Accès serveur uniquement (service_role), comme le reste de l'Agent Leads.
alter table public.lead_ads_conversions enable row level security;
revoke all on public.lead_ads_conversions from public, anon, authenticated;
grant select, insert, update, delete on public.lead_ads_conversions to service_role;

notify pgrst, 'reload schema';
