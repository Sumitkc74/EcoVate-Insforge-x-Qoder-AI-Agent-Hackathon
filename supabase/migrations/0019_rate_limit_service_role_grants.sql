-- 0019: re-assert service_role grants for durable rate limiting.
--
-- 0009 already grants these, but production maintenance answered
-- HTTP 401 on rate_limit_buckets after 0009 (run-once SQL 11) ran
-- there on 2026-12-28, while other tables counted fine. Grants
-- created outside migrations have drifted before in this project
-- (staging), so re-assert them idempotently; harmless where they
-- already exist. If maintenance still 401s after this, the
-- SUPABASE_SERVICE_ROLE_KEY secret is not a service-role key —
-- do NOT grant anon/authenticated instead; this table is
-- service-role only by design.

GRANT USAGE ON SCHEMA public TO service_role;
REVOKE ALL ON TABLE public.rate_limit_buckets FROM PUBLIC;
REVOKE ALL ON TABLE public.rate_limit_buckets FROM anon;
REVOKE ALL ON TABLE public.rate_limit_buckets FROM authenticated;
GRANT ALL ON TABLE public.rate_limit_buckets TO service_role;

REVOKE ALL ON FUNCTION public.check_rate_limit(text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.check_rate_limit(text, integer, integer) FROM anon;
REVOKE ALL ON FUNCTION public.check_rate_limit(text, integer, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.prune_rate_limit_buckets() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prune_rate_limit_buckets() FROM anon;
REVOKE ALL ON FUNCTION public.prune_rate_limit_buckets() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.prune_rate_limit_buckets() TO service_role;
