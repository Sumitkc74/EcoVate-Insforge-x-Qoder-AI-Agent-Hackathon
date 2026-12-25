# DB config validation

Staging Supabase ref `ppdtwqmpnrvstnksmdkb` (separate project,
created 2026-12-24); production ref `bbjyzqowxnanwpplxogl`.
Never point staging env vars at production.

Run offline (no writes, no network):

```bash
node scripts/validate-db-config.mjs
node scripts/verify-migrations.mjs
node scripts/backup-concurrency-sim.mjs
```

Checks: refs distinct, migration sequence covers RLS,
service_role grants, leaderboard/period/analytics/rate-limit
functions, opt-out column, completion double-count guard.
Live probe is read-only GET and refuses production unless
`DB_VALIDATE_ALLOW_PROD_READ=1` is set explicitly.

Owner steps after push: run migration 0011 in production and
staging SQL editors, then re-run validation + leaderboard check.
