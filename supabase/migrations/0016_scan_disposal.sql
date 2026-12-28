-- Persist material condition + disposal route with the scan.
alter table public.scans add column if not exists material_condition text
  check (material_condition is null or material_condition in ('clean','contaminated','mixed_materials','unknown'));
alter table public.scans add column if not exists disposal_recommendation text
  check (disposal_recommendation is null or disposal_recommendation in
    ('recycle','compost','general_waste','retail_drop_off','specialist_collection','check_local_rules','unknown'));
-- Targeted leaderboard opt-out lookups by id/email.
create index if not exists users_leaderboard_opt_out_idx
  on public.users (leaderboard_opt_out) where leaderboard_opt_out = true;
create index if not exists users_email_lower_idx on public.users (lower(email));
