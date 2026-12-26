-- Leaderboard top 20, computed in the database (run once in the
-- Supabase SQL editor). Until this exists, GET /api/leaderboard
-- falls back to paging through every user/action row, so the app
-- can deploy before this runs — running it only makes cache
-- misses cheap.
--
-- Same rules as the fallback in src/lib/leaderboard.ts:
-- scores are summed from user_actions (never the stale
-- users.sustainability_score cache) with the per-user+scan
-- double-count guard on EVERY board — only the first
-- diy_completed per (user_id, scan_id) earns points (the
-- all-time board
-- used to sum duplicate completions too, inflating it while
-- the period boards and dashboard stayed correct; migration
-- 0011 repairs a database that already ran the old function,
-- and 0014 then makes the guard per user — partitioning by
-- scan alone let one user's completion claim a scan_id for
-- every user, dropping another user's legitimate first
-- completion of the same scan_id; the unique index
-- user_actions_one_completed is per (user_id, scan_id), so
-- the award itself is per user and the guard must match),
-- duplicate rows for one
-- email merge with the newest row's id/name/avatar kept, only
-- scores above 0 appear, unnamed guests
-- (@anon.ecovate.local with a blank/'Guest' name) stay off,
-- anyone who opted out (leaderboard_opt_out on ANY merged row)
-- stays off, ties break newest first, then id ASC (final
-- deterministic tie-breaker, same as the TS fallback), top 20.
-- Re-run this whole file after any change. The column is added
-- first so the function can reference it; the function is
-- dropped and recreated because its return table gained
-- leaderboard_opt_out (CREATE OR REPLACE cannot change that).
-- Until this file runs, the app re-checks opt-outs against the
-- users table after the RPC and warns if the column is absent.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS leaderboard_opt_out BOOLEAN NOT NULL DEFAULT false;

DROP FUNCTION IF EXISTS public.leaderboard_top20();
CREATE FUNCTION public.leaderboard_top20()
RETURNS TABLE (
  id uuid,
  email text,
  name text,
  avatar text,
  sustainability_score bigint,
  created_at timestamptz,
  leaderboard_opt_out boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ranked AS (
    SELECT
      a.*,
      CASE
        WHEN a.action_type = 'diy_completed' AND a.scan_id IS NOT NULL
        THEN ROW_NUMBER() OVER (
          -- Partition by user_id and action_type too:
          -- completions rank only among the same user's
          -- completions. Partitioning by scan_id alone lets an
          -- earlier scanned/diy_selected row for the same scan
          -- take rank 1 (the 0008 analytics bug), and without
          -- user_id one user's completion claims the scan_id
          -- for everyone. Ordering is created_at then id,
          -- matching the TS fallback.
          PARTITION BY a.user_id, a.scan_id, a.action_type
          ORDER BY a.created_at ASC, a.id ASC
        )
        ELSE 1
      END AS completion_rank
    FROM public.user_actions a
  ),
  scores AS (
    -- Counted rows only: duplicate completions earn nothing.
    -- SUM ignores NULL impact_score; negative scores subtract;
    -- a user with only NULL scores coalesces to 0 and stays
    -- off the board (points > 0 below), as in the fallback.
    SELECT user_id, COALESCE(SUM(impact_score), 0) AS points
    FROM ranked
    WHERE NOT (action_type = 'diy_completed' AND scan_id IS NOT NULL AND completion_rank > 1)
    GROUP BY user_id
  ),
  merged AS (
    SELECT
      COALESCE(NULLIF(LOWER(TRIM(u.email)), ''), 'id:' || u.id::text) AS person_key,
      SUM(COALESCE(s.points, 0)) AS points,
      MAX(u.created_at) AS newest_at,
      BOOL_OR(COALESCE(u.leaderboard_opt_out, false)) AS opted_out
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
  SELECT n.id, n.email, n.name, n.avatar, m.points, n.created_at, m.opted_out
  FROM merged m
  JOIN newest n ON n.person_key = m.person_key
  WHERE m.points > 0
    AND NOT m.opted_out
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

-- Weekly/monthly boards: same rules as leaderboard_top20(),
-- but points are summed only from user_actions in the rolling
-- window starting at p_since, with the same per-user+scan
-- double-count guard (first diy_completed per user+scan
-- claims it for that user,
-- even when that first completion predates the window).
-- Tie-break date
-- is the latest scoring action in the window, matching
-- periodPointsByUser + rankLeaderboard in src/lib/leaderboard.ts.
-- Opted-out users stay off period boards too (any merged row).
-- Until this exists, GET /api/leaderboard?period=week|month
-- falls back to paging rows and merging in JS; the app also
-- re-checks opt-outs after either RPC, so an older deployed
-- function cannot leak an opted-out user.
DROP FUNCTION IF EXISTS public.leaderboard_period_top20(timestamptz);
CREATE FUNCTION public.leaderboard_period_top20(p_since timestamptz)
RETURNS TABLE (
  id uuid,
  email text,
  name text,
  avatar text,
  sustainability_score bigint,
  created_at timestamptz,
  leaderboard_opt_out boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ranked AS (
    SELECT
      a.*,
      CASE
        WHEN a.action_type = 'diy_completed' AND a.scan_id IS NOT NULL
        THEN ROW_NUMBER() OVER (
          -- user_id + action_type in the partition, as in
          -- leaderboard_top20() above: without action_type an
          -- earlier scanned/diy_selected row claims rank 1,
          -- and without user_id another user's completion of
          -- the same scan_id claims it — either way the first
          -- real completion is dropped, under-counting
          -- legitimate period points vs the TS fallback.
          PARTITION BY a.user_id, a.scan_id, a.action_type
          ORDER BY a.created_at ASC, a.id ASC
        )
        ELSE 1
      END AS completion_rank
    FROM public.user_actions a
  ),
  scores AS (
    SELECT user_id,
           COALESCE(SUM(impact_score), 0) AS points,
           MAX(created_at) AS latest_at
    FROM ranked
    WHERE created_at >= p_since
      AND NOT (action_type = 'diy_completed' AND scan_id IS NOT NULL AND completion_rank > 1)
    GROUP BY user_id
  ),
  merged AS (
    SELECT
      COALESCE(NULLIF(LOWER(TRIM(u.email)), ''), 'id:' || u.id::text) AS person_key,
      SUM(COALESCE(s.points, 0)) AS points,
      MAX(s.latest_at) AS newest_at,
      BOOL_OR(COALESCE(u.leaderboard_opt_out, false)) AS opted_out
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
  SELECT n.id, n.email, n.name, n.avatar, m.points, COALESCE(m.newest_at, n.created_at), m.opted_out
  FROM merged m
  JOIN newest n ON n.person_key = m.person_key
  WHERE m.points > 0
    AND NOT m.opted_out
    AND NOT (
      COALESCE(n.email, '') LIKE '%@anon.ecovate.local'
      AND LOWER(TRIM(COALESCE(n.name, ''))) IN ('', 'guest')
    )
  ORDER BY m.points DESC, m.newest_at DESC, n.id ASC
  LIMIT 20;
$$;

REVOKE ALL ON FUNCTION public.leaderboard_period_top20(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.leaderboard_period_top20(timestamptz) FROM anon;
REVOKE ALL ON FUNCTION public.leaderboard_period_top20(timestamptz) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.leaderboard_period_top20(timestamptz) TO service_role;
