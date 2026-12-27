-- 0017: normalized-email leaderboard opt-out lookup (DB level)
-- + packaging size band on scans.
--
-- Why: the opt-out re-check matched merged duplicate rows by
-- email through a PostgREST `email.ilike.<value>` or-filter.
-- That cannot trim a stored ' Foo@Example.com ', and emails
-- containing LIKE wildcards (% _) or PostgREST separators
-- (,()"\) fell back to an exact .in() match that misses
-- case/space variants — an opted-out person could stay on
-- the board via a duplicate row. Normalization now happens
-- in the database, the same NULLIF(LOWER(TRIM(email)), '')
-- the leaderboard RPCs already use as person_key:
--   * users.email_normalized, a generated stored column, so
--     every writer gets it right without app changes;
--   * leaderboard_opted_out(p_ids, p_emails), a targeted
--     lookup (board ids / normalized emails only, never a
--     full opted-out scan) the route calls first. Until this
--     migration runs, the route falls back to the previous
--     targeted queries and logs a migration warning.
-- Also: scans.packaging_size_band ('small'|'standard'|'large'),
-- the user-given size behind the material-aware weight
-- estimate (lib/emission-factors.ts); null = not given, the
-- estimate keeps the standard central with a wider range.
-- Safe to re-run. Verify: docs/migration-verification.md.

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS leaderboard_opt_out BOOLEAN NOT NULL DEFAULT false;

-- Generated column: cannot be added with IF NOT EXISTS in
-- older Postgres when it exists with a different definition,
-- so guard on the catalog. The expression must stay identical
-- to normalizeEmail() in src/lib/leaderboard.ts.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users'
      AND column_name = 'email_normalized'
  ) THEN
    ALTER TABLE public.users
      ADD COLUMN email_normalized TEXT
      GENERATED ALWAYS AS (NULLIF(LOWER(BTRIM(email)), '')) STORED;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS users_email_normalized_opt_out_idx
  ON public.users (email_normalized)
  WHERE leaderboard_opt_out = true;

CREATE OR REPLACE FUNCTION public.leaderboard_opted_out(
  p_ids uuid[],
  p_emails text[]
)
RETURNS TABLE (id uuid, email text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id, u.email
  FROM public.users u
  WHERE u.leaderboard_opt_out = true
    AND (
      u.id = ANY (COALESCE(p_ids, ARRAY[]::uuid[]))
      OR u.email_normalized = ANY (
        SELECT NULLIF(LOWER(BTRIM(e)), '')
        FROM unnest(COALESCE(p_emails, ARRAY[]::text[])) AS e
      )
    );
$$;

-- Only the service role (the API route) may call it; the
-- result carries emails of opted-out users.
REVOKE ALL ON FUNCTION public.leaderboard_opted_out(uuid[], text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.leaderboard_opted_out(uuid[], text[]) FROM anon;
REVOKE ALL ON FUNCTION public.leaderboard_opted_out(uuid[], text[]) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.leaderboard_opted_out(uuid[], text[]) TO service_role;

ALTER TABLE public.scans
  ADD COLUMN IF NOT EXISTS packaging_size_band TEXT
  CHECK (packaging_size_band IS NULL
    OR packaging_size_band IN ('small', 'standard', 'large'));
