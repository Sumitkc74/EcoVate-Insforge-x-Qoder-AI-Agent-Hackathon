-- Duplicate-photo trigger fail-closed (run after 0013; safe to re-run).
-- 0012/0013 caught unexpected errors and RAISE WARNING, letting a
-- point-awarding insert proceed unchecked. This replaces the
-- function so unexpected errors reject the transaction
-- (serialization_failure -> retryable) instead. Duplicate
-- detection itself is unchanged.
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
