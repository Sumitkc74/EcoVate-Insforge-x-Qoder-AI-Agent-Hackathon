-- Duplicate-photo guard: indexed lookup + concurrent backstop
-- (run once in the Supabase SQL editor; safe to re-run). The
-- app degrades gracefully until this runs: the verify route
-- falls back to paging through the user's awarded rows and
-- comparing hashes in JS, and logs a [migration-missing]
-- warning. Nothing here changes what counts as a duplicate
-- (exact SHA-256, or dHash Hamming distance <= 5); it only
-- stops the check from reading every awarded row, and closes
-- the race where two concurrent submissions of a re-encoded
-- copy of the same photo both passed the app check.

-- 1. The hash column itself (0006 adds it too; repeated so
-- this file stands alone on a fresh project).
ALTER TABLE public.user_actions
  ADD COLUMN IF NOT EXISTS verify_photo_hash TEXT;

-- 2. Generated lookup columns derived from the stored string
-- "dhash:<16 hex>;src:server;sha256:<64 hex>" (legacy rows
-- omit src:server; sha-only rows start with sha256:). Plain
-- substr/position only, so the expressions are immutable.
-- A malformed stored value yields junk bands that simply
-- never match a validated candidate band, and the app still
-- re-checks every candidate row exactly before refusing.
ALTER TABLE public.user_actions
  ADD COLUMN IF NOT EXISTS verify_photo_dhash TEXT
    GENERATED ALWAYS AS (
      CASE WHEN verify_photo_hash LIKE 'dhash:%'
        THEN substr(verify_photo_hash, 7, 16) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_sha256 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN position('sha256:' in verify_photo_hash) > 0
        THEN substr(verify_photo_hash, position('sha256:' in verify_photo_hash) + 7, 64) END
    ) STORED;

-- 3. Six dHash bands (hex slices 3/3/3/3/2/2 of the dHash,
-- matching DHASH_BAND_RANGES in src/lib/verify/photo-hash.ts;
-- derived from verify_photo_hash directly because a generated
-- column cannot reference another generated column). Two
-- hashes within 5 differing bits touch at most 5 of 6 bands,
-- so at least one band is identical: rows sharing any band
-- (or the exact SHA-256) are the only possible duplicates.
ALTER TABLE public.user_actions
  ADD COLUMN IF NOT EXISTS verify_photo_dhash_band1 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN verify_photo_hash LIKE 'dhash:%'
        THEN substr(verify_photo_hash, 7, 3) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_dhash_band2 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN verify_photo_hash LIKE 'dhash:%'
        THEN substr(verify_photo_hash, 10, 3) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_dhash_band3 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN verify_photo_hash LIKE 'dhash:%'
        THEN substr(verify_photo_hash, 13, 3) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_dhash_band4 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN verify_photo_hash LIKE 'dhash:%'
        THEN substr(verify_photo_hash, 16, 3) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_dhash_band5 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN verify_photo_hash LIKE 'dhash:%'
        THEN substr(verify_photo_hash, 19, 2) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_dhash_band6 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN verify_photo_hash LIKE 'dhash:%'
        THEN substr(verify_photo_hash, 21, 2) END
    ) STORED;

-- 4. One partial index per lookup column, awarded rows only.
CREATE INDEX IF NOT EXISTS user_actions_photo_sha256_idx
  ON public.user_actions (user_id, verify_photo_sha256)
  WHERE action_type = 'diy_completed' AND verify_photo_sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_band1_idx
  ON public.user_actions (user_id, verify_photo_dhash_band1)
  WHERE action_type = 'diy_completed' AND verify_photo_dhash_band1 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_band2_idx
  ON public.user_actions (user_id, verify_photo_dhash_band2)
  WHERE action_type = 'diy_completed' AND verify_photo_dhash_band2 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_band3_idx
  ON public.user_actions (user_id, verify_photo_dhash_band3)
  WHERE action_type = 'diy_completed' AND verify_photo_dhash_band3 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_band4_idx
  ON public.user_actions (user_id, verify_photo_dhash_band4)
  WHERE action_type = 'diy_completed' AND verify_photo_dhash_band4 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_band5_idx
  ON public.user_actions (user_id, verify_photo_dhash_band5)
  WHERE action_type = 'diy_completed' AND verify_photo_dhash_band5 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_band6_idx
  ON public.user_actions (user_id, verify_photo_dhash_band6)
  WHERE action_type = 'diy_completed' AND verify_photo_dhash_band6 IS NOT NULL;

-- 5. Concurrent-submission backstop. The app check runs
-- before the AI work, so two submissions of a re-encoded
-- copy of one photo (different bytes, near-identical dHash)
-- on different scans could both pass it and both earn
-- points; the exact-hash unique index in 0006 only catches
-- identical hash strings. This trigger serializes awarded
-- inserts per user with a transaction advisory lock, then
-- re-checks near-duplicates against committed rows and
-- raises unique_violation (23505), which the verify route
-- already answers with 409. It is a backstop, never a gate:
-- any unexpected error inside it is logged as a WARNING and
-- the insert proceeds, so a trigger bug cannot block a
-- legitimate award. (bit_count needs Postgres 14+; Supabase
-- is well past that.) Note for restores: re-inserting awarded
-- rows whose photos near-duplicate an existing awarded row
-- of the same user will be refused; restore into an empty
-- table, or drop this trigger for the restore and re-run
-- this file after.
CREATE OR REPLACE FUNCTION public.reject_duplicate_awarded_photo()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  candidate_dhash TEXT;
  candidate_sha256 TEXT;
BEGIN
  IF NEW.action_type <> 'diy_completed' OR NEW.verify_photo_hash IS NULL THEN
    RETURN NEW;
  END IF;
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 0));
    candidate_dhash := CASE WHEN NEW.verify_photo_hash LIKE 'dhash:%'
      THEN substr(NEW.verify_photo_hash, 7, 16) END;
    candidate_sha256 := CASE WHEN position('sha256:' in NEW.verify_photo_hash) > 0
      THEN substr(NEW.verify_photo_hash, position('sha256:' in NEW.verify_photo_hash) + 7, 64) END;
    IF candidate_dhash !~ '^[0-9a-f]{16}$' THEN
      candidate_dhash := NULL;
    END IF;
    IF candidate_sha256 !~ '^[0-9a-f]{64}$' THEN
      candidate_sha256 := NULL;
    END IF;
    IF candidate_dhash IS NULL AND candidate_sha256 IS NULL THEN
      RETURN NEW;
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.user_actions AS prior
      WHERE prior.user_id = NEW.user_id
        AND prior.action_type = 'diy_completed'
        AND prior.verify_photo_hash IS NOT NULL
        AND (
          (candidate_sha256 IS NOT NULL
            AND prior.verify_photo_sha256 = candidate_sha256)
          OR (candidate_dhash IS NOT NULL
            AND prior.verify_photo_dhash ~ '^[0-9a-f]{16}$'
            AND bit_count(
                  (('x' || candidate_dhash)::bit(64))
                  # (('x' || prior.verify_photo_dhash)::bit(64))
                ) <= 5)
        )
    ) THEN
      RAISE EXCEPTION 'duplicate awarded photo for user'
        USING ERRCODE = 'unique_violation';
    END IF;
  EXCEPTION
    WHEN unique_violation THEN
      RAISE;
    WHEN OTHERS THEN
      RAISE WARNING 'duplicate-photo trigger check skipped: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS user_actions_reject_duplicate_photo ON public.user_actions;
CREATE TRIGGER user_actions_reject_duplicate_photo
  BEFORE INSERT ON public.user_actions
  FOR EACH ROW
  EXECUTE FUNCTION public.reject_duplicate_awarded_photo();

-- Verify after running:
--   select column_name from information_schema.columns
--    where table_name = 'user_actions'
--      and column_name like 'verify_photo_%';
--   select indexname from pg_indexes
--    where indexname like 'user_actions_photo_%';
--   select tgname from pg_trigger
--    where tgname = 'user_actions_reject_duplicate_photo';
-- Then check GET /api/metrics: migrations should read ok and
-- migrationWarning should be gone.
