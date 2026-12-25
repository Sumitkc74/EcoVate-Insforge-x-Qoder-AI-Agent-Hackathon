-- 0009: durable, cross-instance rate limiting.
--
-- The in-memory limiter (src/lib/rate-limit.ts) is per server
-- instance: N instances multiply the effective limit by N and a
-- restart resets it. This adds a fixed-window counter in the
-- database so every instance shares one bucket per key.
-- src/lib/durable-rate-limit.ts calls check_rate_limit() with
-- the service-role client; until this file runs (or on any DB
-- error) it falls back to the in-memory limiter and logs a
-- [migration-missing] warning — never to unlimited.
--
-- Privacy: callers pass an HMAC/SHA-256 hash of the key (e.g. of
-- the client IP), never the raw IP, so this table stores no IP
-- addresses. Rows are one per hashed key; prune_rate_limit_
-- buckets() removes rows idle for over a day (run it from any
-- periodic job, or by hand — correctness does not depend on it,
-- an expired window resets in place on the next hit).
--
-- Fixed window, not sliding: a burst can straddle a window
-- boundary (up to 2x limit across two adjacent windows). That
-- is acceptable for the unauthenticated soft-brake use (barcode
-- proxy); per-account AI caps stay in usage_attempts.

CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  bucket_key text PRIMARY KEY CHECK (char_length(bucket_key) BETWEEN 1 AND 200),
  window_start timestamptz NOT NULL DEFAULT now(),
  hit_count integer NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_updated_idx
  ON public.rate_limit_buckets (updated_at);

-- Service-role only: RLS on with no policies denies anon and
-- authenticated clients everything.
ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rate_limit_buckets FROM PUBLIC;
REVOKE ALL ON TABLE public.rate_limit_buckets FROM anon;
REVOKE ALL ON TABLE public.rate_limit_buckets FROM authenticated;
GRANT ALL ON TABLE public.rate_limit_buckets TO service_role;

-- Atomically claim one hit. The INSERT ... ON CONFLICT DO
-- UPDATE takes the row lock, so concurrent instances serialize
-- on the bucket and cannot both claim the last slot. The
-- counter saturates at limit + 1: that sentinel is how a denied
-- hit (counter already at the limit) is told apart from the
-- hit that claimed the last slot, and further denied hits do
-- not move it, so the window still expires on schedule and
-- retry_after stays honest.
CREATE OR REPLACE FUNCTION public.check_rate_limit(
  p_bucket_key text,
  p_limit integer,
  p_window_seconds integer
)
RETURNS TABLE (
  allowed boolean,
  retry_after_seconds integer,
  remaining integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := now();
  v_window_start timestamptz;
  v_hit_count integer;
BEGIN
  IF p_bucket_key IS NULL OR char_length(p_bucket_key) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'invalid rate limit bucket key';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100000 THEN
    RAISE EXCEPTION 'invalid rate limit';
  END IF;
  IF p_window_seconds IS NULL OR p_window_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'invalid rate limit window';
  END IF;

  INSERT INTO public.rate_limit_buckets AS b (bucket_key, window_start, hit_count, updated_at)
  VALUES (p_bucket_key, v_now, 1, v_now)
  ON CONFLICT (bucket_key) DO UPDATE SET
    window_start = CASE
      WHEN b.window_start + make_interval(secs => p_window_seconds) <= v_now
      THEN v_now ELSE b.window_start END,
    hit_count = CASE
      WHEN b.window_start + make_interval(secs => p_window_seconds) <= v_now
      THEN 1
      WHEN b.hit_count <= p_limit THEN b.hit_count + 1
      ELSE b.hit_count END,
    updated_at = v_now
  RETURNING b.window_start, b.hit_count INTO v_window_start, v_hit_count;

  IF v_hit_count <= p_limit THEN
    RETURN QUERY SELECT true, 0, GREATEST(p_limit - v_hit_count, 0);
  ELSE
    RETURN QUERY SELECT
      false,
      GREATEST(1, CEIL(EXTRACT(EPOCH FROM
        (v_window_start + make_interval(secs => p_window_seconds) - v_now)))::integer),
      0;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.check_rate_limit(text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.check_rate_limit(text, integer, integer) FROM anon;
REVOKE ALL ON FUNCTION public.check_rate_limit(text, integer, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO service_role;

-- Retention: drop buckets idle for over a day. Returns rows
-- deleted. Service-role only, like the check itself.
CREATE OR REPLACE FUNCTION public.prune_rate_limit_buckets()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.rate_limit_buckets
  WHERE updated_at < now() - interval '1 day';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_rate_limit_buckets() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prune_rate_limit_buckets() FROM anon;
REVOKE ALL ON FUNCTION public.prune_rate_limit_buckets() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.prune_rate_limit_buckets() TO service_role;
