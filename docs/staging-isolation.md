# Staging cross-account isolation

`tests/cross-account-isolation.mjs` proves one signed-in account
(B) cannot reach another account's (A's) data on **staging**:
not through the app API (History, Dashboard, signed photo URL,
delete) and, when configured, not by querying Supabase directly
with B's own token (Row Level Security).

It is non-destructive when isolation holds. The only write it
attempts is B deleting A's seeded scan, which must be refused
(404), after which it checks A's scan still exists.

## Staging has its own Supabase project

Staging now runs on a separate Supabase project,
`ppdtwqmpnrvstnksmdkb` (`https://ppdtwqmpnrvstnksmdkb.supabase.co`),
not the production project. Live staging checks may run against
it once the setup below is confirmed — in particular that the
staging deployment's Supabase env vars point at this project and
that `supabase/migrations/` has been applied there. The staging
guard (host allowlist + `ECOVATE_STAGING_CONFIRM=staging`) stays
as a safety net against accidents: never add a production host
to the allowlist, and never reuse production tokens.

## Setup

1. **Use the staging Supabase project `ppdtwqmpnrvstnksmdkb`.**
   It already exists and is used only for staging; do not create
   another one or point staging at production. Confirm the SQL
   in `supabase/migrations/` has been run there in order
   (0001–0007, see `supabase/README.md`) in its SQL editor.
   0001 (schema) and 0004 (RLS fix) are the minimum for this
   check; running all of them keeps staging identical to
   production.
2. **Deploy a staging copy of the app against it.** Set the
   staging deployment's `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and
   `SUPABASE_SERVICE_ROLE_KEY` to the *staging* project's
   values, and configure Google sign-in redirect URLs for the
   staging host. Verify the staging deployment is not reading
   production data before seeding anything.
3. **Seed two accounts and one scan.** Sign in to staging as
   account A and account B (two separate Google accounts you
   control). As A, scan one item with a photo, recently, so it
   sits in A's first History page (the check reads the first
   50). Note that scan's id — it is `ECOVATE_SCAN_ID`.
4. **Collect tokens.** `ECOVATE_TOKEN_A` / `ECOVATE_TOKEN_B`
   are each account's Supabase session access token from the
   staging deployment. They are short-lived, so collect them
   right before a live run and expect to refresh them. Never
   commit them, paste them into chat, or reuse production
   tokens. The script never prints token values.
5. **Optional cookies.** The image proxy proves photo ownership
   by session cookie, not bearer token. Set `ECOVATE_COOKIE_A`
   (A's session cookie header for the staging host) to also
   assert the photo opens for its owner; without it that one
   assertion is skipped and the B/anon-blocked assertions still
   run. `ECOVATE_COOKIE_B` is optional the same way.

## Environment variables

| Variable | Required for live | Purpose |
| --- | --- | --- |
| `ECOVATE_STAGING_URL` | yes | Staging app base URL |
| `ECOVATE_TOKEN_A` | yes | Bearer token, account A (scan owner) |
| `ECOVATE_TOKEN_B` | yes | Bearer token, account B |
| `ECOVATE_SCAN_ID` | yes | A's seeded scan id (with photo, recent) |
| `ECOVATE_STAGING_HOSTS` | yes | Comma-separated host allowlist (see below) |
| `ECOVATE_STAGING_CONFIRM` | yes | Must be exactly `staging` |
| `ECOVATE_STAGING_SUPABASE_URL` | no | Staging Supabase project URL, e.g. `https://<ref>.supabase.co` (no path); enables direct RLS checks with the anon key |
| `ECOVATE_STAGING_SUPABASE_ANON_KEY` | no | Staging project's anon key |
| `ECOVATE_PHOTO_URL` | no | A's signed photo URL; defaults to the `image_url` A gets from `/api/history` |
| `ECOVATE_COOKIE_A` | no | A's session cookie; enables the owner-opens-photo assertion |
| `ECOVATE_COOKIE_B` | no | B's session cookie |
| `ECOVATE_STAGING_REQUIRED` | no | `1` forces a live run and fails on missing fixtures |

`ECOVATE_STAGING_HOSTS` lists hostnames only (no scheme, no
port), comma-separated, for **every** host the script contacts:
the staging app host, the photo URL host if it differs, and the
staging Supabase host (`<ref>.supabase.co`). Tokens are only
ever sent to allowlisted hosts; any other host aborts the run
before a request is made.

## Dry-run vs live

Dry-run is the default. It prints the plan, which env vars
are present/missing (never their values), and offline
configuration warnings, makes no network calls, and exits 0 —
safe anywhere, including with no fixtures set at all. Fix
every warning before a live run: live mode refuses on any of
them before the first request. Warnings cover a production
app/Supabase host (refused even if allowlisted), a non-https
target (localhost excepted), a host missing from the
allowlist, a Supabase URL that is not origin-only, identical
A/B tokens, and half-configured RLS variables:

```bash
node tests/cross-account-isolation.mjs
```

A live run needs an explicit opt-in, either flag or env:

```bash
node tests/cross-account-isolation.mjs --live
# or
ECOVATE_STAGING_REQUIRED=1 node tests/cross-account-isolation.mjs
```

In live mode, missing required fixtures **fail** (exit 1)
instead of skipping. `CI=true` alone no longer forces a live
run — CI jobs that should enforce this set
`ECOVATE_STAGING_REQUIRED=1` explicitly (the workflow below
does).

On Windows PowerShell, set env vars for the session first, then
run the same node command:

```powershell
$env:ECOVATE_STAGING_URL = "https://<staging-host>"
$env:ECOVATE_STAGING_HOSTS = "<staging-host>,<ref>.supabase.co"
$env:ECOVATE_STAGING_CONFIRM = "staging"
# ... tokens, scan id, Supabase URL/anon key ...
node tests/cross-account-isolation.mjs        # dry-run first
node tests/cross-account-isolation.mjs --live
```

## What a live run checks

1. **History** — A sees the seeded scan; B's scans and actions
   never reference it.
2. **Dashboard** — A and B resolve to different profiles; B's
   recent scans/actions exclude A's scan.
3. **Direct Supabase RLS** (only when both
   `ECOVATE_STAGING_SUPABASE_URL` and
   `ECOVATE_STAGING_SUPABASE_ANON_KEY` are set; setting exactly
   one is a misconfiguration and fails). These bypass the app
   API, whose service-role key ignores RLS, and query PostgREST
   directly:
   - As B (`apikey` = anon key, `Authorization: Bearer
     <ECOVATE_TOKEN_B>`): `GET /rest/v1/users?select=id,email`
     returns at most B's own row — no other users' emails.
   - As B: `GET /rest/v1/scans?select=id,user_id` does not
     contain A's scan id (and every row belongs to B).
   - As B, targeted lookups `users?id=eq.<A>`,
     `scans?id=eq.<scan>`, and
     `user_actions?scan_id=eq.<scan>` return empty — the list
     queries are subject to PostgREST row limits, so A's exact
     rows are asked for by id as well.
   - Anon (anon key only, no user token): `users`, `scans`,
     and `user_actions` return an empty list or 401/403, and
     `rate_limit_buckets` is empty, 401/403, or hidden (404 —
     0009 revokes anon, so PostgREST may not expose it at all).
     Any anon-readable bucket row fails.
   The Supabase host must be in `ECOVATE_STAGING_HOSTS`, same as
   the app host. Row contents and emails are never printed.
4. **Photo** — A's signed photo URL returns 404 for B and for
   an anonymous request (and 200 for A when
   `ECOVATE_COOKIE_A` is set). Without the cookie, a blocked
   404 could also be an expired signature; the run says so.
5. **Write isolation** — B deleting A's scan is refused (404)
   and A's scan survives. The attempt only runs once A is
   confirmed to own the scan and B is confirmed not to; with
   mixed-up fixtures the script fails instead of deleting
   what might be B's own scan.

All live requests time out after 30s and never follow
redirects, so credentials only ever go to the allowlisted
host itself.

## Live dashboard/history isolation recorded 2026-12-31

Checked live on the deployed staging app (owner present for
both Google sign-ins; no tokens recorded):

- Account A (owner, restored/relinked): Dashboard showed
  **35 points, 3 scans, 2 projects finished**; History
  showed 3 scans and 3 projects (2 approved), Total
  Impact Score 35.
- Account B (second Google account): Dashboard showed
  **0 points, 0 scans, 0 projects finished**; History was
  empty — Projects (0), Pending (0), Scans (0), Total
  Impact Score 0, "No projects yet". A's scans/projects
  were not visible under B, although A still appeared as
  a separate leaderboard entry at 35 points (leaderboard
  is public-by-design, not private history).
- Tabs in one Chrome window share whichever account is
  currently signed in (cookies are per-browser, not
  per-tab), so the two accounts were checked in separate
  browser contexts, not two tabs of one window.

What this proves: signed-in Dashboard/History isolation
between two real accounts on the restored staging data,
through the deployed app. What it does **not** prove:
the scripted live run above (direct PostgREST/RLS with
B's token, signed-photo owner-200 / B-and-anon-404,
B-deletes-A's-scan refused), relink/sign-in for the
other restored users, guest-history migration, or
isolation on a release commit (the staging deployment
is not the release commit). Gate 7 therefore remains
not met; this is partial live evidence, recorded as such
in `docs/release-notes-v1.0.0.md`.

## Offline substitute (not a live proof)

`node scripts/isolation-multi-auth-dry-run.mjs` is a synthetic,
offline stand-in for the two live proofs still owed — signed-in
isolation against restored data and relink for more than the
owner. On invented rows it runs the real relink planner for
several users at once (verified mapped; guest, duplicate-email,
unverified, and never-returned left untouched), applies the
remap in memory, and evaluates isolation predicates per account
before and after (history/actions/users visibility, by-id
lookups, photo-proxy owner-200/other-404, delete-other-404,
storage keys unchanged, no orphaned children). No network, env,
or secrets; there is no `--live` flag. It proves the logic
composes — it does **not** prove staging RLS, the deployed
photo proxy, or Google sign-in, and must be quoted that way.
The live check above remains the proof.

### Offline run recorded 2026-12-30 (HEAD `cdaa8e5`, local)

Re-run locally, no network, no staging fixtures, nothing
uploaded or signed into:

- `node tests/cross-account-isolation.mjs` (dry-run, no env):
  plan printed, every live fixture listed missing, exit 0.
  A synthetic guard probe (production app host, identical A/B
  tokens, half-set RLS variables, Supabase host missing from
  the allowlist) produced all four warnings — each is a
  live-mode refusal before any request.
- `node scripts/isolation-multi-auth-dry-run.mjs`: 107
  assertions, 0 failures; relink mapped 3, guest 1,
  duplicates 2, unmapped 2 left untouched.
- `node scripts/concurrency-staging.mjs` (dry-run): plan
  only, no fixtures present, nothing sent.

What this proves: the dry-run/guard logic and the synthetic
relink + isolation predicates compose offline. Google
sign-in for A and B and History/Dashboard isolation on the
deployed app were later proven live (2026-12-31, above).
Still owed live: direct PostgREST/RLS answers, the
deployed photo proxy (owner 200, B/anon 404), and
B-deletes-A's-scan refused with A's scan surviving — i.e.
the scripted `--live` run. Quote the offline run only as
a substitute, never as isolation proven.

## Concurrency races on staging

`scripts/concurrency-staging.mjs` is the companion live check:
genuinely parallel scan-dedupe, DIY-refresh, and (opt-in
`--verify`) verify-award races against the same staging
deployment. Same rules: dry-run by default (plan plus offline
fixture warnings, nothing sent, fixture values never printed),
`--live` refuses on any warning, production host, non-https or
non-allowlisted target before the first request, and
`--parallel` must be an integer 2–50 (no silent fallback).
Before mutating anything, live mode proves guest usage — and,
when configured, the AI stub counter and dashboard score —
are readable, so a race verdict is never silently unproven;
every racer must return the expected status (a lone 200 among
429s is not a dedupe proof), and the disposable scan is
deleted afterwards even when a race fails partway. Token A
must be a staging guest with scan quota headroom. Full
fixture list is in the script header.

```bash
node scripts/concurrency-staging.mjs            # dry-run plan
node scripts/concurrency-staging.mjs --live --parallel 10
```

## CI (manual workflow)

`.github/workflows/staging-isolation.yml` runs the live check
on `workflow_dispatch` only — never on push or pull request, so
it cannot fire with stale tokens. It sets
`ECOVATE_STAGING_REQUIRED=1` and
`ECOVATE_STAGING_CONFIRM=staging`, reads everything else from
repository secrets, and runs
`node tests/cross-account-isolation.mjs --live`.

Create these repository secrets (Settings → Secrets and
variables → Actions), all staging-only values:

- `ECOVATE_STAGING_URL`
- `ECOVATE_STAGING_HOSTS`
- `ECOVATE_TOKEN_A`
- `ECOVATE_TOKEN_B`
- `ECOVATE_SCAN_ID`
- `ECOVATE_PHOTO_URL` (optional)
- `ECOVATE_COOKIE_A` (optional)
- `ECOVATE_COOKIE_B` (optional)
- `ECOVATE_STAGING_SUPABASE_URL`
- `ECOVATE_STAGING_SUPABASE_ANON_KEY`

Unset optional secrets arrive as empty strings and are treated
as missing, so the photo-owner assertion and — if both Supabase
secrets are unset — the direct RLS checks are skipped with a
visible `skip` line in the log. Set both Supabase secrets for
full coverage. Tokens expire, so refresh `ECOVATE_TOKEN_A/B`
(and cookies, if used) shortly before dispatching a run.

Note: workflow files cannot be pushed through the push-files
route (it lacks the Workflows permission), so
`staging-isolation.yml` has to be added through the GitHub web
UI. The script and this doc push normally.

## Troubleshooting

- **Refusing staging target / Supabase URL / photo URL** — the
  host is not in `ECOVATE_STAGING_HOSTS`, or
  `ECOVATE_STAGING_CONFIRM` is not `staging`. Fix the allowlist;
  never add a production host to make it pass.
- **Dry-run warnings** — each one is a live-mode refusal
  (production host, non-https, host not allowlisted, identical
  A/B tokens, half-set RLS variables). Fix the configuration;
  do not work around the check.
- **Delete attempt skipped** — A ownership of the seeded scan
  was not established (scan missing from A's history, present
  in B's, or same profile). The fixtures are mixed up; re-seed
  and re-check ids before re-running.
- **A history loads but seeded scan missing** — the scan fell
  out of A's first 50 History rows, or `ECOVATE_SCAN_ID` is
  stale. Seed a fresh scan as A and update the id.
- **401s everywhere** — tokens expired. Collect fresh session
  tokens for both accounts and re-run.
- **RLS checks skipped** — one or both Supabase env vars are
  unset. Set both (and allowlist the Supabase host) to enable.
- **Owner photo assertion skipped** — set `ECOVATE_COOKIE_A`.
