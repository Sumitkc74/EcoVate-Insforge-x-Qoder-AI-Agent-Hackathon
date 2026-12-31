# Migration verification: 0008–0017

How to prove each repair/extension migration is actually in
effect — offline (the files still contain what they must) and
live (the database really has it). The app degrades gracefully
until most of these run, which is exactly why "it works" is not
proof: a missing repair migration looks like working software
with one protection quietly off.

## Offline (no network, safe anywhere)

```sh
node scripts/verify-migrations.mjs            # numbering, copies, RLS, defined-before-use
node scripts/verify-migrations-0008-0014.mjs  # per-migration objects 0008-0017 + leaderboard drift (filename predates 0015)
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
trigger (0015 final form) keep guarding meanwhile.

### 0015 — duplicate-photo trigger fails closed

0012/0013 caught unexpected trigger errors, raised a
warning, and let the point-awarding insert proceed
unchecked. 0015 replaces the function so an unexpected
error rejects the transaction as `serialization_failure`
(retryable); a real duplicate still raises
`unique_violation`. Detection itself is unchanged.

```sql
select p.proname,
       p.prosrc like '%duplicate-photo check unavailable, retry%' as fail_closed_msg,
       p.prosrc like '%serialization_failure%' as retryable_errcode,
       p.prosrc ilike '%raise warning%' as warn_and_allow
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname = 'reject_duplicate_awarded_photo';

select t.tgname, p.proname as trigger_function
from pg_trigger t
join pg_proc p on p.oid = t.tgfoid
where t.tgname = 'user_actions_reject_duplicate_photo'
  and not t.tgisinternal;
```

Expected: one function row with `fail_closed_msg = true`,
`retryable_errcode = true`, `warn_and_allow = false`; one
trigger row pointing at `reject_duplicate_awarded_photo`.
There is no app-side probe for this (PostgREST cannot read
function bodies, and the stale warn-and-allow form does not
error on the happy path), so this query is the only proof
0015 landed. Until it passes, an unexpected trigger error
can still award points unchecked — the app-side duplicate
check and 0013's exact-SHA index still guard, but the
database backstop is the weaker 0013 form. Re-running 0015
is safe (`CREATE OR REPLACE` + drop/recreate trigger) and
does not touch existing rows.

### 0016 — scan disposal columns + opt-out/email indexes

```sql
select column_name, data_type from information_schema.columns
where table_schema = 'public' and table_name = 'scans'
  and column_name in ('material_condition','disposal_recommendation')
order by column_name;

select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.scans'::regclass
  and (pg_get_constraintdef(oid) like '%material_condition%'
    or pg_get_constraintdef(oid) like '%disposal_recommendation%');

select indexname from pg_indexes
where schemaname = 'public'
  and indexname in ('users_leaderboard_opt_out_idx','users_email_lower_idx')
order by indexname;
```

Expected: both columns (`text`); check constraints naming
only `clean/contaminated/mixed_materials/unknown` and
`recycle/compost/general_waste/retail_drop_off/
specialist_collection/check_local_rules/unknown` (plus null); both
indexes. Live anon probe: `scripts/validate-db-config.mjs
--live` selects `scans.material_condition` with the staging
anon key, so a missing 0016 fails there (404 / column error)
instead of looking like an empty table — it still cannot see
the check constraints or indexes, which is what the SQL above
is for. Until 0016 runs, scan inserts fall back to the
pre-0016 column set and disposal/condition are not persisted.

### 0017 — normalized-email opt-out + packaging size band

```sql
select column_name, is_generated, generation_expression
from information_schema.columns
where table_schema = 'public' and table_name = 'users'
  and column_name = 'email_normalized';

select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'scans'
  and column_name = 'packaging_size_band';

select indexname from pg_indexes
where schemaname = 'public'
  and indexname = 'users_email_normalized_opt_out_idx';

select has_function_privilege('anon', 'public.leaderboard_opted_out(uuid[],text[])', 'execute') as anon_can,
       has_function_privilege('service_role', 'public.leaderboard_opted_out(uuid[],text[])', 'execute') as service_can;
```

Expected: `email_normalized` present as a generated column
whose expression is `NULLIF(LOWER(BTRIM(email)), '')`
(spelling may vary by Postgres version — the semantics are
trim + lower + empty-to-null, matching `normalizeEmail()`);
`packaging_size_band` present; the partial opt-out index
present; `anon_can = false`, `service_can = true` (the
function returns opted-out users' emails). Live anon probe:
`scripts/validate-db-config.mjs --live` selects
`users.email_normalized`, so a missing 0017 fails there. The
function itself is not RPC-probed (array arguments); its
grants are pinned offline by `validate-db-config.mjs` and
proven live only by the `has_function_privilege` query above.
Until 0017 runs, the leaderboard route falls back to the
previous targeted opt-out queries.

## Order and replay

- Fresh project: run `supabase/migrations/` in numeric order,
  0001 → 0017, then the live queries above.
- Existing project: run only the files not yet run, in order.
  0014 must come after 0011 (it replaces the same functions);
  0013 after 0012; 0015 after 0013 (it replaces the same
  trigger function — running 0013 after 0015 would restore
  the warn-and-allow form).
- Re-running any of 0008–0017 is safe by design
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
- The 0015 check is likewise substring-level: it proves the
  fail-closed message/errcode are present and no
  `RAISE WARNING` remains, not that every error path raises.
  Behaviour is pinned offline by the 0015 assertions in
  `tests/items-6-7-11.test.mjs` and
  `tests/review17-ops.test.mjs`.
- Grants are checked for `anon` vs `service_role`; the
  `authenticated` role is revoked in the same statements and
  covered offline by `validate-db-config.mjs`.

## 0020 / 0021 — run status (2026-12-29)

Owner ran both migrations in **production and staging** on
2026-12-29: 0020 (`scans.disposal_input`, canonical disposal
input) and 0021 (users RLS: no self-update, restricted
insert). Recorded from the owner's report; the live SELECT
checks above remain the way to re-prove either project.
`ECOVATE_SIGNING_SECRET` is separate from migrations: the
owner set it in Vercel Production and Preview on
2026-12-30 and production was redeployed, so signing no
longer falls back to the service key there. Values are not
recorded here; losing one means generating a replacement
(guest sessions re-mint once), not recovery.
