-- RLS fix (Dec 22, 2026): signed-in users could read EVERY row of
-- public.users, including other people's emails, because the schema
-- shipped a permissive policy:
--   create policy "users_read_own_or_any" on public.users
--     for select to authenticated using (true);
-- The browser client only ever reads/inserts its OWN users row
-- (ensureUserProfile in src/lib/auth/auth.ts, OAuth callback).
-- Everything else goes through API routes with the service-role
-- key, which bypasses RLS — including the leaderboard, whose
-- leaderboard_top20() function is SECURITY DEFINER and granted to
-- service_role only (docs/leaderboard.sql). So tightening these
-- policies cannot break the app; it only closes direct PostgREST
-- access with a signed-in user's JWT.
--
-- Run once in the Supabase SQL editor. Safe to re-run.

-- users: own row only.
drop policy if exists "users_read_own_or_any" on public.users;
drop policy if exists "users_read_own" on public.users;
create policy "users_read_own" on public.users
  for select to authenticated using (auth.uid() = id);

-- insert own row only (OAuth callback), matching the JWT email
-- with fresh-account defaults. NO update policy: profile edits go
-- through /api/profile (service role), so a direct PostgREST
-- update with the public key cannot change name/avatar/email
-- around the API's checks (migration 0021).
drop policy if exists "users_insert_own" on public.users;
create policy "users_insert_own" on public.users
  for insert to authenticated
  with check (
    auth.uid() = id
    and lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and coalesce(sustainability_score, 0) = 0
    and coalesce(leaderboard_opt_out, false) = false
  );

drop policy if exists "users_update_own" on public.users;
revoke update on public.users from authenticated, anon;

-- scans / user_actions: own rows only (already in schema; same
-- recreate-for-completeness). No insert/update/delete policies:
-- writes go through API routes (service role).
drop policy if exists "scans_read_own" on public.scans;
create policy "scans_read_own" on public.scans
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "actions_read_own" on public.user_actions;
create policy "actions_read_own" on public.user_actions
  for select to authenticated using (auth.uid() = user_id);

-- Server-only tables: RLS on, NO policies for anon/authenticated,
-- so direct PostgREST access returns nothing. The service role
-- bypasses RLS and keeps working. Tables that do not exist yet are
-- skipped.
do $$
declare t text;
begin
  foreach t in array array['usage_attempts','diy_idea_cache','alert_events',
                           'project_checklists','user_supplies'] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;

-- Verify after running (expect only own-row policies, none with
-- qual = true):
--   select tablename, policyname, cmd, qual
--   from pg_policies where schemaname = 'public' order by 1, 2;
-- Then check the leaderboard still loads (RPC + service role):
--   https://ecovate.sumitkc74.com.np/api/leaderboard
