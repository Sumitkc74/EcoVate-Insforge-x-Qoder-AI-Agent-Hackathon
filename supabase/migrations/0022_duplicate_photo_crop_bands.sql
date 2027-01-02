-- Duplicate-photo guard, part 3: crop-hash indexing + cross
-- comparison (run once in the Supabase SQL editor, after 0015;
-- safe to re-run). OWNER ACTION: run on BOTH production and
-- staging.
--
-- Why: stored hashes are now
-- "dhash:<16 hex>;src:server;crop:<16 hex>;sha256:<64 hex>"
-- (crop = server dHash of the centre 80% crop, so a cropped
-- resubmission's full-frame hash matches the original's crop
-- hash). The app check (isDuplicatePhoto) already
-- cross-compares candidate full/crop against prior full/crop,
-- but 0012's generated bands derive only from the full dHash,
-- so the indexed candidate lookup could only find
-- candidate-vs-prior-full matches; a candidate-full vs
-- prior-crop duplicate was invisible to the indexed query
-- (and to the trigger), i.e. cropped reuse could earn points
-- again once the indexed path replaced the full scan.
--
-- Graceful until this runs: duplicateLookupFilter now names
-- the crop band columns, so PostgREST returns a
-- missing-column error, the verify route logs a
-- [migration-missing] warning and falls back to paging every
-- awarded row and cross-comparing in JS (correct, just
-- slower). Nothing breaks before this runs; the trigger
-- below only replaces the 0015 function when it does.
-- Duplicate definition unchanged: exact SHA-256, or any
-- full/crop pair within Hamming distance <= 5.

-- 1. Generated crop hash + its six bands (hex slices
-- 3/3/3/3/2/2, matching DHASH_BAND_RANGES in
-- src/lib/verify/photo-hash.ts; derived from
-- verify_photo_hash directly because a generated column
-- cannot reference another generated column). 'crop:' is
-- 5 chars, so the crop hash starts at position + 5. Rows
-- without a crop segment (legacy) get NULLs and simply
-- never match a crop band.
ALTER TABLE public.user_actions
  ADD COLUMN IF NOT EXISTS verify_photo_crop_dhash TEXT
    GENERATED ALWAYS AS (
      CASE WHEN position('crop:' in verify_photo_hash) > 0
        THEN substr(verify_photo_hash, position('crop:' in verify_photo_hash) + 5, 16) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_crop_dhash_band1 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN position('crop:' in verify_photo_hash) > 0
        THEN substr(verify_photo_hash, position('crop:' in verify_photo_hash) + 5, 3) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_crop_dhash_band2 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN position('crop:' in verify_photo_hash) > 0
        THEN substr(verify_photo_hash, position('crop:' in verify_photo_hash) + 8, 3) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_crop_dhash_band3 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN position('crop:' in verify_photo_hash) > 0
        THEN substr(verify_photo_hash, position('crop:' in verify_photo_hash) + 11, 3) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_crop_dhash_band4 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN position('crop:' in verify_photo_hash) > 0
        THEN substr(verify_photo_hash, position('crop:' in verify_photo_hash) + 14, 3) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_crop_dhash_band5 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN position('crop:' in verify_photo_hash) > 0
        THEN substr(verify_photo_hash, position('crop:' in verify_photo_hash) + 17, 2) END
    ) STORED,
  ADD COLUMN IF NOT EXISTS verify_photo_crop_dhash_band6 TEXT
    GENERATED ALWAYS AS (
      CASE WHEN position('crop:' in verify_photo_hash) > 0
        THEN substr(verify_photo_hash, position('crop:' in verify_photo_hash) + 19, 2) END
    ) STORED;

-- 2. One partial index per crop band, awarded rows only
-- (same shape as the 0012 full-band indexes).
CREATE INDEX IF NOT EXISTS user_actions_photo_crop_band1_idx
  ON public.user_actions (user_id, verify_photo_crop_dhash_band1)
  WHERE action_type = 'diy_completed' AND verify_photo_crop_dhash_band1 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_crop_band2_idx
  ON public.user_actions (user_id, verify_photo_crop_dhash_band2)
  WHERE action_type = 'diy_completed' AND verify_photo_crop_dhash_band2 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_crop_band3_idx
  ON public.user_actions (user_id, verify_photo_crop_dhash_band3)
  WHERE action_type = 'diy_completed' AND verify_photo_crop_dhash_band3 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_crop_band4_idx
  ON public.user_actions (user_id, verify_photo_crop_dhash_band4)
  WHERE action_type = 'diy_completed' AND verify_photo_crop_dhash_band4 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_crop_band5_idx
  ON public.user_actions (user_id, verify_photo_crop_dhash_band5)
  WHERE action_type = 'diy_completed' AND verify_photo_crop_dhash_band5 IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_actions_photo_crop_band6_idx
  ON public.user_actions (user_id, verify_photo_crop_dhash_band6)
  WHERE action_type = 'diy_completed' AND verify_photo_crop_dhash_band6 IS NOT NULL;

-- 3. Trigger: same fail-closed shape as 0015 (advisory lock,
-- unique_violation on a duplicate, serialization_failure on
-- unexpected errors), widened to cross-compare candidate
-- full/crop against prior full/crop. The candidate set is
-- narrowed by sharing any band in either family for either
-- candidate hash (pigeonhole, as in 0013) or the exact
-- SHA-256; the exact Hamming/SHA decision then runs on the
-- narrowed rows only.
CREATE OR REPLACE FUNCTION public.reject_duplicate_awarded_photo()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  candidate_dhash TEXT;
  candidate_crop_dhash TEXT;
  candidate_sha256 TEXT;
BEGIN
  IF NEW.action_type <> 'diy_completed' OR NEW.verify_photo_hash IS NULL THEN
    RETURN NEW;
  END IF;
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 0));
    candidate_dhash := CASE WHEN NEW.verify_photo_hash LIKE 'dhash:%'
      THEN substr(NEW.verify_photo_hash, 7, 16) END;
    candidate_crop_dhash := CASE WHEN position('crop:' in NEW.verify_photo_hash) > 0
      THEN substr(NEW.verify_photo_hash, position('crop:' in NEW.verify_photo_hash) + 5, 16) END;
    candidate_sha256 := CASE WHEN position('sha256:' in NEW.verify_photo_hash) > 0
      THEN substr(NEW.verify_photo_hash, position('sha256:' in NEW.verify_photo_hash) + 7, 64) END;
    IF candidate_dhash !~ '^[0-9a-f]{16}$' THEN
      candidate_dhash := NULL;
    END IF;
    IF candidate_crop_dhash !~ '^[0-9a-f]{16}$' THEN
      candidate_crop_dhash := NULL;
    END IF;
    IF candidate_sha256 !~ '^[0-9a-f]{64}$' THEN
      candidate_sha256 := NULL;
    END IF;
    IF candidate_dhash IS NULL AND candidate_crop_dhash IS NULL AND candidate_sha256 IS NULL THEN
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
          OR (candidate_dhash IS NOT NULL AND (
            prior.verify_photo_dhash_band1 = substr(candidate_dhash, 1, 3)
            OR prior.verify_photo_dhash_band2 = substr(candidate_dhash, 4, 3)
            OR prior.verify_photo_dhash_band3 = substr(candidate_dhash, 7, 3)
            OR prior.verify_photo_dhash_band4 = substr(candidate_dhash, 10, 3)
            OR prior.verify_photo_dhash_band5 = substr(candidate_dhash, 13, 2)
            OR prior.verify_photo_dhash_band6 = substr(candidate_dhash, 15, 2)
            OR prior.verify_photo_crop_dhash_band1 = substr(candidate_dhash, 1, 3)
            OR prior.verify_photo_crop_dhash_band2 = substr(candidate_dhash, 4, 3)
            OR prior.verify_photo_crop_dhash_band3 = substr(candidate_dhash, 7, 3)
            OR prior.verify_photo_crop_dhash_band4 = substr(candidate_dhash, 10, 3)
            OR prior.verify_photo_crop_dhash_band5 = substr(candidate_dhash, 13, 2)
            OR prior.verify_photo_crop_dhash_band6 = substr(candidate_dhash, 15, 2)
          ))
          OR (candidate_crop_dhash IS NOT NULL AND (
            prior.verify_photo_dhash_band1 = substr(candidate_crop_dhash, 1, 3)
            OR prior.verify_photo_dhash_band2 = substr(candidate_crop_dhash, 4, 3)
            OR prior.verify_photo_dhash_band3 = substr(candidate_crop_dhash, 7, 3)
            OR prior.verify_photo_dhash_band4 = substr(candidate_crop_dhash, 10, 3)
            OR prior.verify_photo_dhash_band5 = substr(candidate_crop_dhash, 13, 2)
            OR prior.verify_photo_dhash_band6 = substr(candidate_crop_dhash, 15, 2)
            OR prior.verify_photo_crop_dhash_band1 = substr(candidate_crop_dhash, 1, 3)
            OR prior.verify_photo_crop_dhash_band2 = substr(candidate_crop_dhash, 4, 3)
            OR prior.verify_photo_crop_dhash_band3 = substr(candidate_crop_dhash, 7, 3)
            OR prior.verify_photo_crop_dhash_band4 = substr(candidate_crop_dhash, 10, 3)
            OR prior.verify_photo_crop_dhash_band5 = substr(candidate_crop_dhash, 13, 2)
            OR prior.verify_photo_crop_dhash_band6 = substr(candidate_crop_dhash, 15, 2)
          ))
        )
        AND (
          (candidate_sha256 IS NOT NULL
            AND prior.verify_photo_sha256 = candidate_sha256)
          OR (candidate_dhash IS NOT NULL
            AND prior.verify_photo_dhash ~ '^[0-9a-f]{16}$'
            AND bit_count(
                  (('x' || candidate_dhash)::bit(64))
                  # (('x' || prior.verify_photo_dhash)::bit(64))
                ) <= 5)
          OR (candidate_dhash IS NOT NULL
            AND prior.verify_photo_crop_dhash ~ '^[0-9a-f]{16}$'
            AND bit_count(
                  (('x' || candidate_dhash)::bit(64))
                  # (('x' || prior.verify_photo_crop_dhash)::bit(64))
                ) <= 5)
          OR (candidate_crop_dhash IS NOT NULL
            AND prior.verify_photo_dhash ~ '^[0-9a-f]{16}$'
            AND bit_count(
                  (('x' || candidate_crop_dhash)::bit(64))
                  # (('x' || prior.verify_photo_dhash)::bit(64))
                ) <= 5)
          OR (candidate_crop_dhash IS NOT NULL
            AND prior.verify_photo_crop_dhash ~ '^[0-9a-f]{16}$'
            AND bit_count(
                  (('x' || candidate_crop_dhash)::bit(64))
                  # (('x' || prior.verify_photo_crop_dhash)::bit(64))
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
      -- Fail closed (0015): an unchecked award is worse than a
      -- temporary rejection the user can retry.
      RAISE EXCEPTION 'duplicate-photo check unavailable, retry'
        USING ERRCODE = 'serialization_failure';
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
--      and column_name like 'verify_photo_crop%';
--   select indexname from pg_indexes
--    where indexname like 'user_actions_photo_crop_%';
--   select tgname from pg_trigger
--    where tgname = 'user_actions_reject_duplicate_photo';
-- Then check GET /api/metrics: migrations should read ok and
-- the verify_photo_crop_hash_bands warning should be gone.
-- Note: PostgREST cannot see indexes/triggers, so the
-- metrics probe proves the crop columns exist, not this
-- trigger — the queries above are the check.
