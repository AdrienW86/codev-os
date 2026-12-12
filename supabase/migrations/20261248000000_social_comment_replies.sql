-- Agent Messages et commentaires : réponses aux commentaires Facebook et Instagram des posts du client, sur le modèle
-- de l'Agent Avis Google. Additif et idempotent. Sans cette migration, rien ne tourne (étape « social_replies »
-- désactivée, écran /commentaires indique la migration à appliquer).
-- Une réponse publique part seulement après « Publier » par l'administrateur, ou par la règle de publication
-- automatique des commentaires positifs (remerciement, compliment) après le délai de relecture. Jamais pour une
-- question, une demande de devis ou de prix, une critique ou un commentaire hors sujet (contrainte ci-dessous).

create table if not exists public.social_comment_settings (
  client_id uuid primary key references public.clients(id) on delete cascade,
  enabled boolean not null default true,
  auto_publish boolean not null default true,
  auto_publish_delay_hours smallint not null default 4 check (auto_publish_delay_hours between 1 and 72),
  tone_notes text not null default '' check (char_length(tone_notes) <= 1000),
  signature text not null default '' check (char_length(signature) <= 120),
  last_sync_at timestamptz,
  last_sync_error text check (last_sync_error is null or char_length(last_sync_error) <= 160),
  updated_by text check (updated_by is null or updated_by ~ '^user_[a-zA-Z0-9_-]{1,200}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.social_comments (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  platform text not null check (platform in ('facebook','instagram')),
  comment_id text not null unique check (comment_id ~ '^[0-9_]{1,80}$'),
  post_id text not null check (post_id ~ '^[0-9_]{1,80}$'),
  publication_account_id uuid references public.publication_accounts(id) on delete set null,
  author text check (author is null or char_length(author) <= 60),
  comment text check (comment is null or char_length(comment) <= 2000),
  comment_created_at timestamptz not null,
  status text not null default 'to_draft' check (status in ('to_draft','draft','publishing','published','replied_elsewhere','skipped','failed')),
  category text check (category is null or category in ('positive','question','request','criticism','spam','other')),
  draft text check (draft is null or char_length(draft) <= 1000),
  draft_attempts smallint not null default 0 check (draft_attempts between 0 and 20),
  draft_score smallint check (draft_score is null or draft_score between 0 and 100),
  draft_at timestamptz,
  auto_publish_at timestamptz,
  published_reply text check (published_reply is null or char_length(published_reply) <= 1000),
  published_at timestamptz,
  published_by text check (published_by is null or published_by = 'auto' or published_by ~ '^user_[a-zA-Z0-9_-]{1,200}$'),
  last_error text check (last_error is null or char_length(last_error) <= 200),
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  purged_at timestamptz
);
-- Une publication automatique n'est possible que pour un commentaire positif.
alter table public.social_comments drop constraint if exists social_comments_auto_positive;
alter table public.social_comments add constraint social_comments_auto_positive check (published_by is distinct from 'auto' or category = 'positive');
create index if not exists social_comments_client_idx on public.social_comments(client_id, comment_created_at desc);
create index if not exists social_comments_open_idx on public.social_comments(status, first_seen_at) where status in ('to_draft','draft','publishing');

alter table public.social_comment_settings enable row level security;
alter table public.social_comments enable row level security;
revoke all on public.social_comment_settings, public.social_comments from public, anon, authenticated;
grant select, insert, update, delete on public.social_comment_settings, public.social_comments to service_role;

notify pgrst, 'reload schema';
