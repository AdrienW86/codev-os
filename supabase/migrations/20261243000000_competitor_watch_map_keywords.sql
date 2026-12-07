-- Recherches suivies sur la carte Google Maps d'un client (3 au plus), choisies à la main.
-- Vide = choix automatique (métier puis requêtes Search Console), comme avant.
alter table public.client_competitor_watch
  add column if not exists map_keywords jsonb not null default '[]'::jsonb
  check (jsonb_typeof(map_keywords) = 'array' and jsonb_array_length(map_keywords) <= 3);
