-- Security/privacy migrations (run once in the Supabase SQL
-- editor; safe to re-run). The app degrades gracefully until
-- this runs — and says so: fallback points log
-- [migration-missing] warnings, and GET /api/metrics (owner
-- token) lists which of these objects are still missing.
-- docs/leaderboard.sql also adds the opt-out column and the
-- updated leaderboard_top20(); run both files.

-- 1. Leaderboard opt-out: users who set this (PATCH
-- /api/profile) never appear on GET /api/leaderboard.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS leaderboard_opt_out BOOLEAN NOT NULL DEFAULT false;

-- 2. Verification photo hashes (duplicate-photo guard). Until
-- this column exists the guard finds no hashes and warns.
ALTER TABLE public.user_actions
  ADD COLUMN IF NOT EXISTS verify_photo_hash TEXT;

-- 3. Feedback-only verify attempts get their own usage kind so
-- they are capped (30/day signed in, 10/day guests) without
-- spending points-verification attempts. Until the CHECK is
-- widened, the app enforces that cap in memory per instance
-- and warns. The constraint name is the Postgres default for
-- the inline CHECK in supabase-schema.sql; if yours differs,
-- check pg_constraint and adjust the DROP.
ALTER TABLE public.usage_attempts
  DROP CONSTRAINT IF EXISTS usage_attempts_kind_check;
ALTER TABLE public.usage_attempts
  ADD CONSTRAINT usage_attempts_kind_check
  CHECK (kind IN ('scan', 'verify', 'verify_feedback', 'material_guess', 'diy_refresh'));

-- 4. One awarded row per user + exact photo-hash string: the
-- database backstop for the duplicate-photo guard (the app
-- also compares near-duplicate dHashes, which no index can).
-- Graceful: if historical duplicates already exist, index
-- creation would fail the whole file, so they are detected
-- first and the index is skipped with a NOTICE — resolve the
-- duplicates (query below), then re-run this file.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.user_actions
    WHERE action_type = 'diy_completed'
      AND verify_photo_hash IS NOT NULL
    GROUP BY user_id, verify_photo_hash
    HAVING COUNT(*) > 1
  ) THEN
    RAISE NOTICE 'user_actions_one_award_per_photo_hash skipped: duplicate awarded photo hashes exist. Find them with the query at the end of docs/security-privacy.sql, resolve, then re-run.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS user_actions_one_award_per_photo_hash
      ON public.user_actions (user_id, verify_photo_hash)
      WHERE action_type = 'diy_completed' AND verify_photo_hash IS NOT NULL;
  END IF;
END $$;

-- Verify after running:
--   select column_name from information_schema.columns
--    where (table_name = 'users' and column_name = 'leaderboard_opt_out')
--       or (table_name = 'user_actions' and column_name = 'verify_photo_hash');
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conname = 'usage_attempts_kind_check';
--   select indexname from pg_indexes
--    where indexname = 'user_actions_one_award_per_photo_hash';
-- Duplicates blocking the index, if any:
--   select user_id, verify_photo_hash, count(*)
--     from public.user_actions
--    where action_type = 'diy_completed' and verify_photo_hash is not null
--    group by 1, 2 having count(*) > 1;
-- Then check GET /api/metrics: migrations should read ok and
-- migrationWarning should be gone.
