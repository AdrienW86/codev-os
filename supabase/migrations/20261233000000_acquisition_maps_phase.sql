-- Prospection : nouvelle source d'enrichissement « maps » (Google Maps via DataForSEO), phase entre osm et bodacc.
-- Additif : la liste des phases autorisées s'élargit, aucune ligne existante n'est modifiée.
alter table public.acquisition_discovery_runs drop constraint if exists acquisition_discovery_runs_phase_check;
alter table public.acquisition_discovery_runs
  add constraint acquisition_discovery_runs_phase_check
  check (phase in ('sirene_zone','osm','maps','bodacc','websites','done'));
