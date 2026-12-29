-- Canonical disposal input persisted with each scan so fresh,
-- reopened and location-refined assessments recompute from the
-- same observations. Place/jurisdiction are never stored.
alter table public.scans add column if not exists disposal_input jsonb;
comment on column public.scans.disposal_input is
  'Canonical disposal input {physical_material, contamination, item, packaging_type}; no place data.';
