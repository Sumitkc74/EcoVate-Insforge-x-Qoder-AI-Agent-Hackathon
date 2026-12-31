# Ops: uptime, cache/cost metrics, backup restore, load test

## Uptime monitoring

EcoVate has no always-on server of its own (Vercel + Supabase),
so uptime monitoring is an external check, not code in this
repo. Recommended setup (owner-run, free tier is enough):

1. Create a monitor (e.g. UptimeRobot, Better Stack, or
   Healthchecks.io) for `https://ecovate.sumitkc74.com.np/`
   expecting HTTP 200, checked every 5 minutes.
2. Add a second monitor for `/login` (also 200). Do **not**
   monitor scan/verify/AI routes: a check there would spend
   provider quota and daily caps.
3. Alert by email after 2 consecutive failures (one failure is
   usually a deploy or a transient edge error).
4. Keep the existing once-daily health check as the slow
   backstop; the external monitor is the fast signal.

What a red monitor means: the landing page itself is not
serving. Check the Vercel deployment status first, then
Supabase project status. AI-provider outages do **not** turn
the landing page red — those surface through `alert_events`
and `/api/metrics` (see `docs/ops-persistence.md`).

## Cache-hit and provider-cost metrics

`summarizeAiMetrics` (`src/lib/ai-metrics.ts`) now also reports:

- `cache: { hits, rate }` — rows flagged `cache_hit` or with
  outcome `cache_hit`, as a share of all rows. A rising rate
  means stored results are absorbing repeat work.
- `costUsd: { total, costed, uncosted, byProvider }` —
  estimated provider spend from rows that carried a
  `cost_usd`. Rows without a cost are counted as `uncosted`,
  never assumed free, so the total is a floor, not a bill.

`estimateProviderCostUsd` computes a call's cost from token
counts and caller-supplied per-1k-token rates. Rates are not
hard-coded: provider pricing changes, so whoever wires a call
site passes the rates they verified that day, and a missing
rate returns `null` instead of recording a free call.

Migration `0010` added `cache_hit`, `cost_usd`,
`input_tokens`, `output_tokens` and `cost_status` to
`ai_metrics` (verify with the 0010 query in
`docs/migration-verification.md`; `/api/metrics` probes
`ai_metrics.cache_cost_columns`). Until a given project has
run 0010, inserts fall back to base columns and cache/cost
data is log-only, so DB-sourced summaries there report
zero/uncosted rather than guessing — a zero cache rate on a
project that has not run 0010 means "not recorded", not
"no cache hits".

## Operational alerts

Sustained problems alert the owner by email (Resend) or
webhook. Email needs BOTH `ALERT_EMAIL` and
`RESEND_API_KEY` and takes precedence: with both channels
set, only email is sent. A half-set email pair silently
falls through to the webhook, and with neither channel set
alerts are counted in `alert_events` but delivered nowhere.
`node scripts/maintenance.mjs --alert-check` checks this
offline (booleans only, sends nothing, exits non-zero on a
half-set pair / no channel / invalid threshold values);
`POST /api/alerts/test` proves actual delivery. Rules and defaults live in
`src/lib/alert-rules.ts`; counting/cooldown/delivery in
`src/lib/alerts.ts`. Each signal delivers at most once per
cooldown (1 hour; migrations 24 hours), claimed across
instances through `alert_events`.

| Signal | Default trigger (rolling 10 min) | Env |
| --- | --- | --- |
| Route failures (scan/DIY/verify) | 5 failures | `ALERT_ROUTE_FAILURES` |
| Guest-limit hits | 10 hits | `ALERT_GUEST_LIMIT_HITS` |
| Provider failures (per provider) | 5 failures | `ALERT_PROVIDER_FAILURES` |
| Latency (per route) | 5 calls ≥ 20s | `ALERT_LATENCY_COUNT`, `ALERT_LATENCY_MS` |
| Estimated cost | hourly sum ≥ budget | `ALERT_COST_USD_PER_HOUR` (unset = off) |
| Missing optional migration | first warning per object | — (daily cooldown) |
| Provider circuit open (quota/rate-limit fallback) | first open per provider | — (hourly cooldown) |
| Durable rate-limit fallback | 10 fallbacks | `ALERT_RATE_LIMIT_FALLBACKS` |
| DB failure (request failed closed) | 5 failures | `ALERT_DB_FAILURES` |
| Deletion failure (account/history/guest-expiry) | 3 failures | `ALERT_DELETION_FAILURES` |

Provider-circuit alerts fire from `openCircuit`
(`src/lib/vision/provider-circuit.ts`) on the closed→open
edge — the moment calls start falling back to the other
provider. Rate-limit-fallback alerts fire from
`checkDurableRateLimit` when the DB limiter cannot decide
(emission throttled to once a minute per instance; scope is
the key namespace only, never a client IP). DB-failure
alerts currently cover the verify duplicate-photo check
failing closed; deletion alerts cover account, history, and
guest-expiry deletion errors.

Honest limits: repeated provider-failure alerts only fire
where the caller knows the provider (benchmark today;
scan/DIY/verify failures still alert by route, and a quota
outage alerts via the circuit signal above). Cost sums costed
`ai_metrics` rows only — uncosted rows are excluded, never
treated as free, so the sum is a floor; until token counts
reach callers, provider rows are uncosted and cost alerting
is dormant even with a budget set. Alert text carries
route/provider/migration labels and counts only — no user
data, photos, or codes.

## Backup restore test

Weekly backups are the age-encrypted `/api/backup` JSON plus
the `/api/backup/photos` ZIP. To test a backup without
touching anything:

```sh
# decrypt locally with your age key first, then:
node scripts/backup-restore-test.mjs path/to/ecovate-backup.json
```

Dry run only: it validates shape, counts, row ids, and
user/scan references, and prints the insert order
(`users → scans → user_actions → usage_attempts`). There is no
`--apply`. A real restore is manual: create a scratch Supabase
project, run `supabase/migrations/` in order, insert the rows
in the printed order, restore photos from the ZIP, point a
local build at the scratch project, and only then consider
production.

For the fuller simulation — restore into a throwaway
in-memory database, rows the current unique indexes would
quarantine (duplicate completions, reused awarded photo
hashes), guarded leaderboard recompute vs the score cache,
photo `storage_key` count, file SHA-256:

```sh
node scripts/backup-restore-isolated.mjs path/to/ecovate-backup.json --out restore-plan.json
node scripts/backup-restore-isolated.mjs   # built-in sample
```

The plan's `source`/`sha256` prove which file was read, and
its `photo_storage_keys` must all appear in the photos ZIP
manifest. Full procedure — decrypting, cross-checking the
ZIP, restoring into a scratch project, and age-key loss /
rotation recovery — is `docs/backup-restore.md`.

Also dry-run only, no apply mode, no network. Real parallel
concurrency against staging (scan dedupe, DIY refresh, verify
award race) is `scripts/concurrency-staging.mjs` — dry-run
plan by default, `--live` staging-guarded; see
`docs/db-config-validation.md`.

## Load test

```sh
node scripts/load-test.mjs   # dry run: prints the plan
LOAD_TEST_CONFIRM=yes LOAD_TEST_URL=http://localhost:3000 \
  node scripts/load-test.mjs --run
```

Public read-only pages only, small fixed rate, production
target refused. AI routes are excluded on purpose: they spend
real quota and caps.

## Recorded runs — 2026-12-24

Honest scope: these were local dry/local runs, not production
proof. Update 2026-12-25: age key rotated (24 Dec private
key lost); fresh backup encrypted to the new public key was
decrypt-tested by the owner on Windows (`age -d` succeeded),
and restore logic ran on a fresh real export (users 4, scans
13, actions 22; leaderboard recomputed 64/35/35). A true
restore into an isolated Supabase project was still pending
at that point. Update 2026-12-26/27 (corrected): the
2026-12-26 staging restore chunks were insert-only and left
demo rows in place — a 2026-12-27 read-back showed users 7,
scans 14, user_actions 24, usage_attempts 9, `auth.users` 0
with demo names, so no restored-data counts/leaderboard were
actually checked on 2026-12-26 (anonymous RLS 2/2 and guest
A/B isolation did pass against staging, but not against
restored production data). A fresh photos backup from
2026-12-26 was decrypt-verified by the owner. Update
2026-12-27 evening: the owner ran a replace-restore of a
fresh production backup (exported 2026-12-28T01:31:35Z;
users 4, scans 13, user_actions 22, usage_attempts 7,
diy_idea_cache 6) into staging, wiping the demo rows; the
verify chunk recomputed the leaderboard from `user_actions`
as 64/35/35, matching production. Update 2026-12-27 later:
staging Google provider enabled, staging callback added to
the Google client, and staging Auth Site URL/redirect URLs
fixed from the localhost default to the staging Vercel app;
the owner signed in with Google (new empty auth identity, as
expected), ran a guarded 3-section verified-email relink SQL
(preflight/relink/post-verify), and the staging app then
showed 35 points, 3 scans, 3 projects (2 approved),
leaderboard 35. Photo files in the staging bucket, other
users' relink, guest-history migration (prompt left
untouched), signed-in isolation, and a saved-scan photo-open
live check remain unproven — see
`docs/disaster-recovery.md`. Update 2026-12-31: signed-in
Dashboard/History isolation proven live on staging (owner
A 35 points / 3 scans / 2 projects finished; second account
B 0 / 0 / 0, empty History, A's history not visible);
scripted RLS/photo/delete live run, photo files, other
users' relink, and guest migration remain unproven. Update 2026-12-27: alert
delivery re-proven after the owner's 2026-12-26 Resend key
rotation — one token-gated `POST /api/alerts/test` returned
HTTP 200 with `sent:true`, `emailConfigured:true`,
`webhookConfigured:false` (email channel only; no webhook
is configured). No real backup file was
available locally, and the load target was a local build, not
the deployed site.

- **Backup-restore dry run:** `node scripts/backup-restore-test.mjs`
  (built-in sample, no file argument) — OK. It validated the
  sample shape (users 1, scans 1, user_actions 1,
  usage_attempts 0), printed the insert order, and wrote
  nothing. This proves the validator runs; it does **not**
  prove a real weekly backup restores. That still needs the
  decrypted real export validated the same way, then a scratch
  project restore (see above).
- **Load test, dry:** `node scripts/load-test.mjs` — printed the
  plan (20 requests: 5 rounds × `/`, `/login`, `/privacy`,
  `/terms`, concurrency 4), sent nothing.
- **Load test, local run:** against a local `next start` build
  on `http://localhost:3217` (existing `.next` build, warmed
  with one request first):
  `LOAD_TEST_CONFIRM=yes LOAD_TEST_URL=http://localhost:3217 node scripts/load-test.mjs --run`
  — 20 requests, 0 failures, p50 59ms, p95 95ms. Small,
  read-only, public pages only, local machine: a smoke result,
  not a capacity claim for the deployed site. AI routes were
  excluded as designed.
- **DB integration, mock:** `npm run test:db` — 9 assertions
  passed, no network. Live staging mode was not run (no staging
  credentials in this environment); it is read-only and refused
  for any host but the staging project
  `ppdtwqmpnrvstnksmdkb.supabase.co`.

## Duplicate awarded photos: audit and resolution

Migration `0012` added indexed dHash-band lookup plus the
concurrent-submission trigger; `0013` adds the exact-SHA
unique index (0006's whole-string index misses the same
bytes stored with a different dHash) and narrows the trigger
to band-sharing candidates. If historical duplicates block
0013's index, it is skipped with a NOTICE — audit a decrypted
backup export offline (dry run, no network):

```sh
node scripts/duplicate-photo-audit.mjs backup.json
node scripts/duplicate-photo-audit.mjs backup.json --out plan.json --emit-sql
```

The plan keeps the earliest awarded row per duplicate
cluster and lists later rows with their points; `--emit-sql`
only prints a review-first transaction. After resolving,
re-run 0013. PostgREST cannot see indexes/triggers, so
`/api/metrics` proves the 0012 columns exist but not the
0013 index/trigger — use the `pg_indexes`/`pg_trigger`
queries in `docs/migration-verification.md` (0012/0013
sections) to verify those. Migration `0015` then made the
trigger fail closed: unexpected trigger errors reject the
award as retryable `serialization_failure` instead of
warning and allowing it unchecked — verify with the 0015
`prosrc` query in the same doc (no app-side probe can see
it, and the stale form does not error on the happy path).

WebP points verification: there is still no server-side WebP
decoder (no declared pure-JS decoder; lossy VP8 is a full
video codec). Points-mode photos are normalized to JPEG in
the browser before upload (`normalizeVerifyPhotoFile`), so
in-app WebP photos earn points and the server hashes the
JPEG bytes it received. A raw WebP sent straight to the API
still fails closed with a plain JPEG/PNG request; the server
parses only the WebP container header for refusal logs.
