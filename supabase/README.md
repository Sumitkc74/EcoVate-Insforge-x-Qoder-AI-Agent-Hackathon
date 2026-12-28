# Supabase migrations

All SQL that sets up EcoVate's database, in run order. Run each
file once in the Supabase dashboard SQL editor, top to bottom,
on a new project. On the existing production project every file
has already been run (each is written to be safe to re-run, but
re-running is not needed).

| Order | File | What it does | Original location |
| --- | --- | --- | --- |
| 0001 | `migrations/0001_initial_schema.sql` | Tables, columns, base RLS policies | `supabase-schema.sql` |
| 0002 | `migrations/0002_concurrency_constraints.sql` | Unique/index guarantees across instances, alert events | `docs/concurrency-constraints.sql` |
| 0003 | `migrations/0003_leaderboard_top20.sql` | `leaderboard_top20()` RPC | `docs/leaderboard.sql` |
| 0004 | `migrations/0004_rls_fix.sql` | Closes the permissive `users` read policy | `docs/rls-fix.sql` |
| 0005 | `migrations/0005_ops_persistence.sql` | Verify outcome columns, provider circuit, `ai_metrics` | `docs/ops-persistence.sql` |
| 0006 | `migrations/0006_security_privacy.sql` | Security/privacy schema additions | `docs/security-privacy.sql` |
| 0007 | `migrations/0007_analytics.sql` | Analytics schema additions | `docs/analytics.sql` |
| 0008 | `migrations/0008_analytics_rank_fix.sql` | Corrected `user_analytics()` completion ranking (repairs a DB that ran the old 0007; fresh installs already get the fix from 0007) | — |
| 0009 | `migrations/0009_durable_rate_limit.sql` | `rate_limit_buckets` + `check_rate_limit()` durable cross-instance rate limiting | — |
| 0010 | `migrations/0010_ai_metrics_cache_cost.sql` | ai_metrics cache/cost/token columns | — |
| 0011 | `migrations/0011_leaderboard_double_count_guard.sql` | Corrected `leaderboard_top20()` / `leaderboard_period_top20()` completion guard (repairs a DB that ran the old 0003; fresh installs already get the fix from 0003) | — |
| 0012 | `migrations/0012_duplicate_photo_bands.sql` | Generated dHash-band + SHA-256 columns and indexes for the duplicate-photo lookup, plus a trigger backstop against concurrent near-duplicate awards | — |
| 0013 | `migrations/0013_duplicate_photo_exact_sha.sql` | Exact-bytes unique index for awarded photos + band-narrowed duplicate trigger | — |
| 0014 | `migrations/0014_leaderboard_per_user_dedupe.sql` | Leaderboard double-count guard partitioned by (user_id, scan_id, action_type) on both boards (repairs a DB that ran 0003/0011; fresh installs already get the fix from 0003) | — |
| 0015 | `migrations/0015_duplicate_trigger_fail_closed.sql` | Duplicate-photo trigger fails closed: unexpected errors reject as retryable `serialization_failure` instead of warn-and-allow (must run after 0013; re-running 0013 afterwards restores warn-and-allow) | — |
| 0016 | `migrations/0016_scan_disposal.sql` | `scans.material_condition` + `scans.disposal_recommendation` (checked value sets) and leaderboard opt-out / lower-email indexes on `users` | — |
| 0017 | `migrations/0017_normalized_email_opt_out.sql` | `users.email_normalized` generated column + `leaderboard_opted_out()` service-role-only lookup, and `scans.packaging_size_band` | — |
| 0018 | `migrations/0018_disposal_route_taxonomy.sql` | Disposal route taxonomy split: `compost` / `general_waste` / `retail_drop_off` replace the retired combined route in the `scans.disposal_recommendation` check constraint (repairs a DB that ran the old 0016; fresh installs already get the new set from 0016). Stored combined-route rows become `check_local_rules` — they were jurisdiction-blind, so compost vs general waste was never decided | — |

The migration files are byte-identical copies of the originals
above. The originals stay where existing docs link to them;
`node scripts/verify-migrations.mjs` fails if a copy and its
original ever drift apart, so edit both or neither.
`node scripts/verify-migrations-0008-0014.mjs` checks the
repair migrations still contain their objects and that the
final leaderboard bodies match `docs/leaderboard.sql`;
verifying a live database is `docs/migration-verification.md`. New SQL
goes in as the next numbered migration first, then wherever
else it needs to be referenced.

The app tolerates 0002–0017 not having run yet (fallbacks are
noted in each file), so code can deploy before the SQL. 0001 is
required for a new project.
