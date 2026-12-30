# Maintenance: retention, orphan images, drift detection

One script, dry-run by default: `scripts/maintenance.mjs`.
Nothing runs on a schedule inside the app — EcoVate has no
always-on server (Vercel + Supabase). The in-app sweeps are the
daily backstop; `.github/workflows/maintenance.yml` adds a
weekly scheduled run of the read-only modes only (`--check`,
`--alert-check`, `--report`). Deletes (`--apply`) are manual
`workflow_dispatch` only, behind a typed `apply` confirmation —
a schedule can never delete. The workflow needs repository
secrets `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`ECOVATE_MAINTENANCE_TARGET` (the URL host exactly, or the
`production` / `staging` alias for the known project host), and the
alert secrets mirroring the hosting env (`ALERT_EMAIL` +
`RESEND_API_KEY` and/or `ALERT_WEBHOOK_URL`, thresholds
optional); unset alert secrets fail `--alert-check` on purpose.
That proves config shape in the Actions environment only —
end-to-end delivery is `scripts/alert-delivery-test.mjs
--send` (dry-run by default; sends one real test alert via
the token-gated `POST /api/alerts/test`, refuses without
`BACKUP_TOKEN` + explicit confirm) against the deployed app. Workflow files cannot be pushed through
push-files (no Workflows permission); upload via the GitHub
web UI.

## Cadence

| When | What |
| --- | --- |
| Every deploy | `node scripts/maintenance.mjs --check` (offline drift) and `--alert-check` (offline alert config) |
| After changing any `ALERT_*` / `RESEND_API_KEY` env | `--alert-check`, then `POST /api/alerts/test` to prove delivery |
| Monthly | `--report`, read the counts, then `--apply` if they look sane |
| After a big delete/restore | `--report` (orphan backlog check) |

In-app, without anyone running anything: guests quiet 7+ days
are swept on guest creation, `ai_metrics` prunes past 90 days
and `alert_events` past 30 days opportunistically. Orphaned
storage is cleaned ONLY by this job (`--apply`): the old in-app
sweep on guest creation read users/scans/actions unpaged, so
past PostgREST's 1000-row cap a still-referenced photo could
look orphaned and be deleted. Every read here pages with a
stable order, referenced files and live owners are kept, and a
7-day grace period applies. The script also covers a quiet
month and `rate_limit_buckets`, which nothing in the app prunes.

## Commands

```sh
node scripts/maintenance.mjs           # plan only, no network
node scripts/maintenance.mjs --check   # offline migration drift
node scripts/maintenance.mjs --alert-check # offline alert config, booleans only
```

`--alert-check` sends nothing and never prints a value (no
email, key, or webhook URL): it reports whether the email
pair (`ALERT_EMAIL` + `RESEND_API_KEY`) and/or
`ALERT_WEBHOOK_URL` are set, which channel delivery would
actually use (email takes precedence — the webhook is not
also sent), a half-set email pair (which silently disables
email), threshold env vars whose invalid values would
silently fall back to defaults, and whether cost alerting
is on/off/invalid. It exits non-zero when alerts would not
deliver as configured. It proves config shape only, in the
environment it runs in — run it where the env is set, and
use `POST /api/alerts/test` to prove end-to-end delivery.

Live modes need the target named explicitly, so a copied
command cannot silently point at the wrong project. The
service-role key is read from the environment only and never
printed; output is counts only (no keys, ids, or file paths).

```sh
SUPABASE_URL=https://<project>.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=<service role key> \
ECOVATE_MAINTENANCE_TARGET=<project>.supabase.co \
ECOVATE_MAINTENANCE_CONFIRM=report \
  node scripts/maintenance.mjs --report
```

Always `--report` first and take a backup before `--apply`
(weekly age-encrypted backup, `docs/ops-monitoring.md`).
`--apply` is the same command with `CONFIRM=apply` and
`--apply`; orphan deletes are capped per run (`--limit=N`,
default 100, max 1000) so a surprise backlog drains in
reviewable batches.

## What gets deleted, and why the bound is safe

| Target | Bound | Why safe |
| --- | --- | --- |
| `rate_limit_buckets` | idle > 1 day, via `prune_rate_limit_buckets()` (0009) | An expired window resets in place; pruning cannot change a limit decision |
| `ai_metrics` | > 90 days | Same retention the app already applies |
| `alert_events` | > 30 days | Same retention the app already applies |
| `usage_attempts` | > 30 days | Caps read 1 day back; guest-expiry sweep reads 7 days |
| `diy_idea_cache` | untouched > 180 days | Cache only; a miss regenerates |
| `provider_circuit` | `open_until` > 7 days past | Breaker long closed |
| Orphan images | unreferenced + owner row gone + older than 7 days | See below |

If migration 0009 has not run on the target project,
`rate_limit_buckets` / `prune_rate_limit_buckets()` answer
404 (PGRST205/PGRST202): the run prints a WARNING that
durable rate limiting is inactive (the app's in-memory
fallback is deciding, and `/api/metrics` migration status
shows it missing), skips only that prune, and continues —
an absent optional table has nothing to clean and must not
fail the whole report. A bare 404 without the
missing-object body, and every other error, still aborts.
Fix the root cause by running
`supabase/migrations/0009_durable_rate_limit.sql` (idempotent)
in that project's SQL editor.

If 0009 has run but the count answers HTTP 401 (seen in
production 2026-12-28 after run-once SQL 11, other tables
counting fine), the `service_role` grants are missing or
PostgREST has not reloaded: run
`supabase/migrations/0019_rate_limit_service_role_grants.sql`
(run-once SQL 12, includes `NOTIFY pgrst, 'reload schema'`
and privilege verify queries). 0009 already contains these
grants; 0019 re-asserts them. If it still 401s with the
verify row showing `service_table=true`, the
`SUPABASE_SERVICE_ROLE_KEY` secret is not a service-role
key — replace the secret, never grant `anon`/
`authenticated` on this table.

**Verified 2026-12-28 (production):** run-once SQL 11 and
SQL 12 (migration 0019, above) were run in production, the
GitHub `SUPABASE_SERVICE_ROLE_KEY` secret was replaced with
an `sb_secret…` key (value not recorded here), and
Maintenance workflow run #7 completed green at `d571411`.
That is the rate-limit verification evidence for production.
It does not by itself prove the manual `--apply` delete
path, which remains manual-only as described above.

User content — `users`, `scans`, `user_actions`, checklists,
supplies — has **no** age retention here. Deleting it is the
user's decision (History/account delete) or the guest-expiry
sweep's, never a maintenance script's.

### Orphan images

A storage file under `scans/`, `verifications/`, or
`avatars/` is deleted only when **all three** hold: no row
(`scans.image_url`, `user_actions.image_url`,
`users.avatar`) references it, its owner folder is not a live
`users.id`, and it is older than the 7-day grace period.
Referenced files are kept even under a deleted guest's folder
(guest migration moves rows, not files); a live owner's
unreferenced file is kept (in-flight upload); a file with
unknown age is kept. Any read failure aborts the run before
deleting. The script paginates storage listings and row reads
fully, unlike the in-app sweep's single 100-entry page.

## Migration drift detection

Three layers, cheapest first:

1. **Offline, every deploy** — `maintenance.mjs --check` runs
   `verify-migrations.mjs` (numbering, byte-identical copies,
   RLS coverage, defined-before-use),
   `verify-migrations-0008-0014.mjs` (repair migrations
   0008–0017 still contain their objects, incl. 0015's
   fail-closed trigger with no `RAISE WARNING`; filename
   predates 0015; 0016 disposal columns/indexes present; final leaderboard bodies match
   `docs/leaderboard.sql`), and `validate-db-config.mjs`
   (tables/RLS/grants across the sequence).
2. **Live probes, continuous** — owner-only `GET /api/metrics`
   reports `migrationStatus()` probes (opt-out column, photo
   hash + bands, ops tables, rate-limit buckets, ai_metrics
   cache/cost columns, …); a missing object also alerts the
   owner daily. Function bodies cannot be probed this way.
3. **Live SQL, after running a migration** — the read-only
   queries in `docs/migration-verification.md`, including the
   `prosrc` checks for 0008/0014 (partition keys) and 0015
   (fail-closed, no warn-and-allow) that no probe can see.
   A stale leaderboard function does not error, and neither
   does the pre-0015 trigger on the happy path, so this is
   the only proof either landed.

Drift found by layer 1 is fixed in the repo (edit both copies
or neither). Drift found by layers 2–3 is fixed by running
the named migration file in the Supabase SQL editor — all of
0008–0017 are safe to re-run (0015 after 0013; re-running
0013 afterwards would restore the warn-and-allow trigger).
