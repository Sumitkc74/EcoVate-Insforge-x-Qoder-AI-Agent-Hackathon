# DB config validation

Staging Supabase ref `ppdtwqmpnrvstnksmdkb` (separate project,
created 2026-12-24); production ref `bbjyzqowxnanwpplxogl`.
Never point staging env vars at production.

Run offline (no writes, no network):

```bash
node scripts/validate-db-config.mjs
node scripts/verify-migrations.mjs        # [--json] inventory
node scripts/backup-concurrency-sim.mjs   # in-memory model [--json]
node scripts/load-test.mjs                # public pages, dry-run plan [--json]
node scripts/concurrency-staging.mjs      # real races, dry-run plan
node scripts/backup-restore-isolated.mjs  # isolated restore, dry run
```

Offline checks parse `supabase/migrations/` and require: every
created table has RLS enabled at/after its creation (directly
or via the 0004 loop for tables created before it), no
duplicate migration prefix/slug or non-SQL file,
every RPC function (`leaderboard_top20`,
`leaderboard_period_top20`, `user_analytics`,
`check_rate_limit`, `prune_rate_limit_buckets`) has EXECUTE
revoked from PUBLIC/anon/authenticated and granted to
service_role, the permissive `users_read_own_or_any` policy is
dropped, and the one-completed-verification index, opt-out
column, double-count guard and verify photo hash exist.

## Live staging probe (read-only)

```bash
ECOVATE_STAGING_SUPABASE_URL=https://ppdtwqmpnrvstnksmdkb.supabase.co \
ECOVATE_STAGING_SUPABASE_ANON_KEY=<staging anon key> \
ECOVATE_STAGING_HOSTS=ppdtwqmpnrvstnksmdkb.supabase.co \
ECOVATE_STAGING_CONFIRM=staging \
  node scripts/validate-db-config.mjs --live
# optional signed-in RLS checks: ECOVATE_TOKEN_B (+ ECOVATE_SCAN_ID)
```

Each probe has an exact expected outcome — "HTTP < 500" no
longer passes:

- no apikey → 401; invalid apikey → 401; staging anon key →
  200 with an OpenAPI document at `/rest/v1/`.
- every table as anon → 200 with `[]` (RLS hides rows) or
  401/403 (no anon grant). 200 with rows is a leak and fails;
  404 is a missing table and fails (`rate_limit_buckets` is
  revoked from anon in 0009, so PostgREST may hide it with a
  404 — rows would still fail).
- read RPCs (`leaderboard_top20`, `leaderboard_period_top20`,
  `user_analytics`) as anon → 401/403: the function exists but
  anon cannot execute it. 200 fails (anon-executable
  SECURITY DEFINER), 404 fails (missing).
  `check_rate_limit` / `prune_rate_limit_buckets` are never
  called live — they write; their grants are checked offline.
- with `ECOVATE_TOKEN_B`: B reads at most its own `users` row,
  only its own scans, and never A's `ECOVATE_SCAN_ID` scan.

Production is refused outright in live mode; the old
`DB_VALIDATE_ALLOW_PROD_READ` override is removed. Caveat: on
an empty staging table, 200 `[]` cannot distinguish RLS-on
from RLS-off — seed rows (and run the token-B checks) for RLS
proof. Key/token values and row contents are never printed.

## Real concurrency + isolated restore (dry-run default)

`scripts/concurrency-staging.mjs` fires genuinely parallel
requests at staging (scan dedupe race, DIY refresh race, and
with `--verify` the verify award race: exactly one awarding
200, the rest 409, score rises once). Dry run prints the plan
and sends nothing; `--live` needs the staging allowlist +
`ECOVATE_STAGING_CONFIRM=staging`, a guest `ECOVATE_TOKEN_A`
and `ECOVATE_SCAN_PAYLOAD_JSON` (same fixtures as
`tests/staging-regression.mjs`); the production host is
refused even if allowlisted.

`scripts/backup-restore-isolated.mjs [backup.json]` restores a
decrypted backup into a throwaway in-memory database and
reports inserted counts, rows the current unique indexes
would quarantine (duplicate completions, reused awarded photo
hashes), the guarded leaderboard recompute vs the score cache,
the photo `storage_key` count and the file SHA-256. It has no
apply mode and no network; `--out plan.json` writes the plan.

Owner steps after push: run any new migration in production
and staging SQL editors, then re-run offline validation and
the live staging probe.
