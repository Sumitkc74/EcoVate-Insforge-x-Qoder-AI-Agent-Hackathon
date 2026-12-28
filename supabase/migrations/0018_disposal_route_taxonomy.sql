-- Disposal route taxonomy split (review18 item 5): compost,
-- general_waste and retail_drop_off are distinct routes. This
-- repairs a database that ran the original 0016, whose check
-- constraint allowed the retired combined compost/general
-- value and would reject the new compost/retail_drop_off
-- values (scan inserts then fall back to not persisting
-- disposal). Fresh installs already get the new set from 0016;
-- running this afterwards is a no-op apart from re-asserting
-- the constraint. Stored combined-route rows were assessed
-- without a jurisdiction, so compost vs general waste was
-- never decided for them: they become check_local_rules, not
-- a guessed compost/general route. Idempotent.
alter table public.scans
  drop constraint if exists scans_disposal_recommendation_check;
update public.scans
  set disposal_recommendation = 'check_local_rules'
  where disposal_recommendation = 'compost_or_general_waste';
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'scans_disposal_recommendation_check'
      and conrelid = 'public.scans'::regclass
  ) then
    alter table public.scans
      add constraint scans_disposal_recommendation_check
      check (disposal_recommendation is null or disposal_recommendation in
        ('recycle','compost','general_waste','retail_drop_off','specialist_collection','check_local_rules','unknown'));
  end if;
end $$;
