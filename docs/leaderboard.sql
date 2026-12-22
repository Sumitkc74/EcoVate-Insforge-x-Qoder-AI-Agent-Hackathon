-- Leaderboard top 20, computed in the database (run once in the
-- Supabase SQL editor). Until this exists, GET /api/leaderboard
-- falls back to paging through every user/action row, so the app
-- can deploy before this runs — running it only makes cache
-- misses cheap.
--
-- Same rules as the fallback in src/lib/leaderboard.ts:
-- scores are summed from user_actions (never the stale
-- users.sustainability_score cache), duplicate rows for one
-- email merge with the newest row's id/name/avatar kept, only
-- scores above 0 appear, unnamed guests
-- (@anon.ecovate.local with a blank/'Guest' name) stay off,
-- ties break newest first, then id ASC (final deterministic
-- tie-breaker, same as the TS fallback), top 20.
-- Re-run this whole file (CREATE OR REPLACE) after any change.
CREATE OR REPLACE FUNCTION public.leaderboard_top20()
RETURNS TABLE (
  id uuid,
  email text,
  name text,
  avatar text,
  sustainability_score bigint,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH scores AS (
    SELECT user_id, COALESCE(SUM(impact_score), 0) AS points
    FROM public.user_actions
    GROUP BY user_id
  ),
  merged AS (
    SELECT
      COALESCE(NULLIF(LOWER(TRIM(u.email)), ''), 'id:' || u.id::text) AS person_key,
      SUM(COALESCE(s.points, 0)) AS points,
      MAX(u.created_at) AS newest_at
    FROM public.users u
    LEFT JOIN scores s ON s.user_id = u.id
    GROUP BY person_key
  ),
  newest AS (
    SELECT DISTINCT ON (person_key)
      person_key, id, email, name, avatar, created_at
    FROM (
      SELECT
        COALESCE(NULLIF(LOWER(TRIM(email)), ''), 'id:' || id::text) AS person_key,
        id, email, name, avatar, created_at
      FROM public.users
    ) u
    ORDER BY person_key, created_at DESC, id ASC
  )
  SELECT n.id, n.email, n.name, n.avatar, m.points, n.created_at
  FROM merged m
  JOIN newest n ON n.person_key = m.person_key
  WHERE m.points > 0
    AND NOT (
      COALESCE(n.email, '') LIKE '%@anon.ecovate.local'
      AND LOWER(TRIM(COALESCE(n.name, ''))) IN ('', 'guest')
    )
  ORDER BY m.points DESC, m.newest_at DESC, n.id ASC
  LIMIT 20;
$$;

-- Only the service role (the API route) may call it; emails are
-- in the result for the unnamed-guest check and must not be
-- readable by anon/authenticated clients directly.
REVOKE ALL ON FUNCTION public.leaderboard_top20() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.leaderboard_top20() FROM anon;
REVOKE ALL ON FUNCTION public.leaderboard_top20() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.leaderboard_top20() TO service_role;
