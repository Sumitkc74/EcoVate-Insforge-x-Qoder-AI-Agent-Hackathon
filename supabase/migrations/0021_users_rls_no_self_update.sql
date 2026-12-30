-- RLS hardening (Dec 29, 2026): signed-in users could edit their
-- own public.users row directly through PostgREST with the public
-- key (users_update_own), changing name, avatar and email while
-- skipping the API's checks (/api/profile validates name/avatar,
-- email is the identity the leaderboard merge and opt-out key on).
-- The browser client never updates users directly: profile edits
-- go through /api/profile with the service-role key, which
-- bypasses RLS. So the update policy is removed outright, and the
-- insert policy (the OAuth callback creating its own row) is
-- restricted to a row that matches the caller's JWT email with a
-- zero score and no opt-out pre-set.
--
-- Run once in the Supabase SQL editor (production AND staging).
-- Safe to re-run. Until it runs, the old policies remain live.

-- No direct updates: /api/profile (service role) is the only writer.
drop policy if exists "users_update_own" on public.users;
revoke update on public.users from authenticated, anon;

-- Insert own row only, matching the JWT: same id, same email,
-- fresh-account defaults. ensureUserProfile inserts exactly
-- (id, email, name, avatar, sustainability_score = 0).
drop policy if exists "users_insert_own" on public.users;
create policy "users_insert_own" on public.users
  for insert to authenticated
  with check (
    auth.uid() = id
    and lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and coalesce(sustainability_score, 0) = 0
    and coalesce(leaderboard_opt_out, false) = false
  );

-- Verify after running (expect users_read_own + users_insert_own,
-- NO users_update_own):
--   select tablename, policyname, cmd, qual, with_check
--   from pg_policies where schemaname = 'public' order by 1, 2;
