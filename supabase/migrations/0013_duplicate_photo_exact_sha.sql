-- Duplicate-photo guard, part 2: exact-bytes constraint +
-- band-narrowed concurrent trigger (run once in the Supabase
-- SQL editor, after 0012; safe to re-run).
--
-- Why: 0006's unique index is on the whole stored string
-- "dhash:...;src:server;sha256:...". The same photo bytes
-- resubmitted with a different stored dHash (a legacy
-- client-hash row vs a server-hash row, or a sha-only legacy
-- row) produce different strings, so that index misses the
-- exact-bytes reuse. 0012 added verify_photo_sha256 as a
-- generated column but only indexed it non-uniquely. This
-- file makes exact bytes unique per user among awarded rows,
-- and narrows 0012's trigger so its near-duplicate re-check
-- reads only band-sharing candidate rows (the 0012 indexes)
-- instead of every awarded row of the user.
--
-- If historical exact duplicates already exist, the unique
-- index is skipped with a NOTICE (same graceful shape as
-- 0006) instead of failing the file: audit them offline with
-- scripts/duplicate-photo-audit.mjs (dry-run resolution
-- plan), resolve, then re-run this file. The app check and
-- the trigger below keep guarding in the meantime.

-- 1. One awarded row per user + exact photo bytes.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.user_actions
    WHERE action_type = 'diy_completed'
      AND verify_photo_sha256 IS NOT NULL
    GROUP BY user_id, verify_photo_sha256
    HAVING COUNT(*) > 1
  ) THEN
    RAISE NOTICE 'user_actions_one_award_per_photo_sha256 skipped: historical exact-duplicate awarded photos exist. Run scripts/duplicate-photo-audit.mjs on a backup export, resolve, then re-run this file.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS user_actions_one_award_per_photo_sha256
      ON public.user_actions (user_id, verify_photo_sha256)
      WHERE action_type = 'diy_completed' AND verify_photo_sha256 IS NOT NULL;
  END IF;
END $$;

-- 2. Same trigger as 0012, but the candidate set is narrowed
-- by the band indexes first: two dHashes within 5 differing
-- bits share at least one of the 6 bands (pigeonhole, see
-- DHASH_BAND_RANGES in src/lib/verify/photo-hash.ts), and an
-- exact-bytes match shares the SHA-256, so rows sharing no
-- band and no SHA-256 cannot be duplicates and are never
-- read. The exact Hamming/SHA decision is unchanged, as are
-- the per-user advisory lock (concurrent similar submissions
-- serialize; the second sees the first committed and raises
-- unique_violation, answered 409 by the verify route) and
-- the fail-open WARNING on unexpected trigger errors.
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
          OR (candidate_dhash IS NOT NULL AND (
            prior.verify_photo_dhash_band1 = substr(candidate_dhash, 1, 3)
            OR prior.verify_photo_dhash_band2 = substr(candidate_dhash, 4, 3)
            OR prior.verify_photo_dhash_band3 = substr(candidate_dhash, 7, 3)
            OR prior.verify_photo_dhash_band4 = substr(candidate_dhash, 10, 3)
            OR prior.verify_photo_dhash_band5 = substr(candidate_dhash, 13, 2)
            OR prior.verify_photo_dhash_band6 = substr(candidate_dhash, 15, 2)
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

-- Verify after running (exact-hash constraint + trigger):
--   select indexname, indexdef from pg_indexes
--    where indexname in ('user_actions_one_award_per_photo_hash',
--                        'user_actions_one_award_per_photo_sha256');
--   select tgname from pg_trigger
--    where tgname = 'user_actions_reject_duplicate_photo';
-- Historical exact duplicates blocking the index, if any:
--   select user_id, verify_photo_sha256, count(*)
--     from public.user_actions
--    where action_type = 'diy_completed'
--      and verify_photo_sha256 is not null
--    group by 1, 2 having count(*) > 1;
-- Note: PostgREST cannot see indexes/triggers, so
-- GET /api/metrics proves the 0012 columns exist but not
-- this index/trigger — the queries above are the check.
