-- Prospection pour le compte d'un client : signature en texte brut ajoutée à chaque envoi (nom du contact, téléphone,
-- site écrit en clair), pour que le prospect puisse appeler ou visiter le site principal du client (ex. jrenov.com)
-- alors que l'e-mail part d'un domaine dédié. Additif et idempotent, aucune donnée existante modifiée.

alter table public.acquisition_senders
  add column if not exists signature_name text check (signature_name is null or char_length(signature_name) <= 80),
  add column if not exists signature_phone text check (signature_phone is null or signature_phone ~ '^[+0-9 .()-]{6,25}$'),
  add column if not exists signature_website text check (signature_website is null or signature_website ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(/[A-Za-z0-9._~/-]{0,100})?$');

notify pgrst, 'reload schema';
