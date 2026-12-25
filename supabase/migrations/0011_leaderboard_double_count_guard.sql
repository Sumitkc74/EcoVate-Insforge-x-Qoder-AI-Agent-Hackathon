-- 0011: leaderboard double-count guard on the all-time board
-- (and completion-ranking repair on the period boards).
--
-- Bug 1 (all-time): leaderboard_top20() summed EVERY
-- user_actions row, including duplicate diy_completed rows
-- for one scan, while the week/month boards and dashboard
-- analytics count only the first completion per scan. A
-- duplicate completion therefore inflated the all-time board
-- alone. Fix: the same ranked guard as the period boards —
-- completions rank by created_at then id, only rank 1 per
-- scan earns points. Scores with no duplicate completion are
-- unchanged; only the duplicated points come off.
--
-- Bug 2 (period): leaderboard_period_top20() ranked with
-- ROW_NUMBER() PARTITION BY scan_id alone, so an earlier
-- scanned/diy_selected row for a scan took rank 1 and the
-- first real diy_completed landed at rank 2 and was dropped
-- as a "duplicate" — legitimate period points were
-- under-counted vs the TS fallback (the 0008 analytics bug,
-- in the period board). Fix: partition by
-- (scan_id, action_type) so completions rank only among
-- completions, in both functions.
--
-- docs/leaderboard.sql and 0003 carry the corrected functions
-- for fresh installs; this migration repairs a database that
-- already ran the old 0003. Safe to re-run. Until it runs,
-- the deployed RPCs keep the old behaviour (they do not
-- error, so there is no graceful-degrade signal — the app
-- only falls back when the RPC is missing or malformed), so
-- run it promptly after deploying. Return types are
-- unchanged, so CREATE OR REPLACE is enough; the opt-out
-- column is re-added first so this file also stands alone.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS leaderboard_opt_out BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.leaderboard_top20()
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
          -- Partition by action_type too: completions rank only
          -- among completions. Partitioning by scan_id alone
          -- lets an earlier scanned/diy_selected row for the
          -- same scan take rank 1, pushing the first real
          -- completion to rank 2 so it is dropped as a
          -- "duplicate" (the 0008 analytics bug). Ordering is
          -- created_at then id, matching the TS fallback.
          PARTITION BY a.scan_id, a.action_type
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

CREATE OR REPLACE FUNCTION public.leaderboard_period_top20(p_since timestamptz)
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
          -- action_type in the partition, as in
          -- leaderboard_top20() above: without it an earlier
          -- scanned/diy_selected row claims rank 1 and the
          -- first real completion is dropped, under-counting
          -- legitimate period points vs the TS fallback.
          PARTITION BY a.scan_id, a.action_type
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
