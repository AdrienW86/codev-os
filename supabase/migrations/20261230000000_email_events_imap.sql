-- Prospection par boîte Infomaniak (SMTP/IMAP) : les réponses et avis de non-remise lus en IMAP sont journalisés dans
-- email_events avec le fournisseur « imap » (traitement unique de chaque message, rebonds comptés dans la réputation).
-- Seule la contrainte du fournisseur change ; aucune donnée modifiée.
alter table public.email_events drop constraint if exists email_events_provider_check;
alter table public.email_events add constraint email_events_provider_check check (provider in ('resend','imap'));
notify pgrst, 'reload schema';
