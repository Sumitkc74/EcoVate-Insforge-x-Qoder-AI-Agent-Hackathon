# Migration verification: 0008–0014

How to prove each repair/extension migration is actually in
effect — offline (the files still contain what they must) and
live (the database really has it). The app degrades gracefully
until most of these run, which is exactly why "it works" is not
proof: a missing repair migration looks like working software
with one protection quietly off.

## Offline (no network, safe anywhere)

```sh
node scripts/verify-migrations.mjs            # numbering, copies, RLS, defined-before-use
node scripts/verify-migrations-0008-0014.mjs  # per-migration objects + leaderboard drift
node scripts/validate-db-config.mjs           # tables/RLS/function grants across the sequence
npx tsx tests/leaderboard-equivalence.test.mjs # TS fallback = SQL guard semantics
```

All four must pass before deploying. They prove the repo is
self-consistent; they cannot prove a given Supabase project ran
the files. That is the live check below.

## Live (Supabase SQL editor, read-only queries)

Run top to bottom on the project being checked. Every query is
a `SELECT`; nothing here writes. Expected results are stated
per migration — anything else means that file has not run (or
ran an older version): re-run that one file (all are written
safe to re-run), then re-check.

### 0008 — analytics rank fix

```sql
select prosrc like '%PARTITION BY a.scan_id, a.action_type%' as rank_fix
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'user_analytics';
```

Expected: one row, `rank_fix = true`. (Analytics filters to one
user first, so its partition correctly has no `user_id`.)

### 0009 — durable rate limit

```sql
select relrowsecurity as rls_on from pg_class
where oid = 'public.rate_limit_buckets'::regclass;

select proname from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and proname in ('check_rate_limit', 'prune_rate_limit_buckets')
order by proname;

select has_function_privilege('anon', 'public.check_rate_limit(text,integer,integer)', 'execute') as anon_can,
       has_function_privilege('service_role', 'public.check_rate_limit(text,integer,integer)', 'execute') as service_can;
```

Expected: `rls_on = true`; both functions listed;
`anon_can = false`, `service_can = true`. App-side, `/api/metrics`
reports the `rate_limit_buckets` probe.

### 0010 — ai_metrics cache/cost columns

```sql
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'ai_metrics'
  and column_name in ('cache_hit','cost_usd','input_tokens','output_tokens','cost_status')
order by column_name;
```

Expected: all five columns. App-side, `/api/metrics` reports
the `ai_metrics.cache_cost_columns` probe; until it passes,
metrics inserts fall back to base columns and cache/cost data
is log-only.

### 0011 + 0014 — leaderboard double-count guard, per user

0011 put the guard on every board; 0014 made it per user.
Verify the final state (0014), which implies 0011's guard:

```sql
select proname,
       prosrc like '%PARTITION BY a.user_id, a.scan_id, a.action_type%' as per_user_guard,
       prosrc like '%PARTITION BY a.scan_id%' as old_global_guard
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and proname in ('leaderboard_top20', 'leaderboard_period_top20')
order by proname;

select has_function_privilege('anon', 'public.leaderboard_top20()', 'execute') as anon_can,
       has_function_privilege('service_role', 'public.leaderboard_top20()', 'execute') as service_can,
       has_function_privilege('anon', 'public.leaderboard_period_top20(timestamptz)', 'execute') as anon_can_period,
       has_function_privilege('service_role', 'public.leaderboard_period_top20(timestamptz)', 'execute') as service_can_period;
```

Expected: both functions `per_user_guard = true`,
`old_global_guard = false`; anon false / service_role true on
both. There is no app-side probe for function bodies
(PostgREST cannot read them), and the RPCs do not error while
stale — this query is the only proof, so run it after
deploying 0014. Until it passes, the deployed boards still
drop a second user's first completion of a shared `scan_id`.

### 0012 — duplicate-photo bands + trigger

```sql
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'user_actions'
  and column_name like 'verify_photo_%'
order by column_name;

select indexname from pg_indexes
where schemaname = 'public' and indexname like 'user_actions_photo_%'
order by indexname;

select tgname from pg_trigger
where tgname = 'user_actions_reject_duplicate_photo' and not tgisinternal;
```

Expected: `verify_photo_hash`, `verify_photo_dhash`,
`verify_photo_sha256`, bands 1–6; seven
`user_actions_photo_*_idx` indexes; the trigger row.
App-side, `/api/metrics` reports
`user_actions.verify_photo_hash_bands`.

### 0013 — exact-SHA unique index

```sql
select indexname from pg_indexes
where schemaname = 'public'
  and indexname = 'user_actions_one_award_per_photo_sha256';
```

Expected: one row. Zero rows is a known state, not a mystery:
0013 skips the index with a NOTICE when historical
exact-duplicate awarded photos exist. Resolve them (see the
0013 header), re-run 0013, and re-check; the app check and the
0012/0013 trigger keep guarding meanwhile.

## Order and replay

- Fresh project: run `supabase/migrations/` in numeric order,
  0001 → 0014, then the live queries above.
- Existing project: run only the files not yet run, in order.
  0014 must come after 0011 (it replaces the same functions);
  0013 after 0012.
- Re-running any of 0008–0014 is safe by design
  (`CREATE OR REPLACE` / `IF NOT EXISTS` throughout).
- After any edit to `docs/leaderboard.sql`, the same bodies
  must land in 0003 and a new repair migration;
  `verify-migrations-0008-0014.mjs` fails on drift between
  docs and 0014 until then.

## What "verified" does not cover

- Function-body checks are substring checks on `prosrc`: they
  prove the partition key, not full semantic equivalence. The
  semantics are pinned offline by
  `tests/leaderboard-equivalence.test.mjs`.
- Grants are checked for `anon` vs `service_role`; the
  `authenticated` role is revoked in the same statements and
  covered offline by `validate-db-config.mjs`.
