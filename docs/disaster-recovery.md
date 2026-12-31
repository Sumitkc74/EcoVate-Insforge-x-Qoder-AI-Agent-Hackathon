# Disaster recovery: auth identities + scratch restore

Companion to `docs/backup-restore.md` (decrypt/validate/restore
procedure) and `docs/maintenance.md`. This document covers the
part a backup does **not** contain — sign-in identities — and
records what has actually been proven, so nobody has to guess
during an incident.

## Proven so far (recorded, not assumed)

- **2026-12-25:** age key rotated after the 24 Dec private key
  was lost; a fresh backup encrypted to the new public key was
  decrypt-tested by the owner (`age -d` succeeded) and restore
  logic ran on a fresh real export (users 4, scans 13, actions
  22; leaderboard recomputed 64/35/35). See
  `docs/ops-monitoring.md`.
- **2026-12-26:** staging restore chunks were run by the owner,
  but they were insert-only (`on conflict do nothing`), so they
  could not remove pre-existing demo rows. A read-back on
  2026-12-27 proved staging still held demo data (users 7,
  scans 14, user_actions 24, usage_attempts 9, `auth.users` 0;
  demo names with cached scores 2450/1200/850), **not** the
  restored production rows. Earlier wording that quoted a
  2026-12-26 staging restore with counts/leaderboard checked
  was wrong and has been corrected wherever it appeared.
  Photos backup decrypt was verified 2026-12-26.
- **2026-12-27 (live staging replace-restore, owner-run):** a
  fresh production backup exported 2026-12-28T01:31:35Z
  (users 4, scans 13, user_actions 22, usage_attempts 7,
  project_checklists 0, user_supplies 0, diy_idea_cache 6;
  overall checksum `e16e0a48…255ed`) was restored into the
  staging project `ppdtwqmpnrvstnksmdkb`, replacing the demo
  rows: the owner pasted and ran 8 prepared SQL chunks in the
  staging SQL editor (guard: abort unless `auth.users = 0`,
  which production fails; children-first wipe; original ids
  restored; generated columns `email_normalized` and the
  verify-photo dhash/sha256/band columns excluded from inserts
  after a first attempt hit Postgres error 428C9 on them).
  The final verify chunk showed the same leaderboard scores as
  production, recomputed from `user_actions`: **64/35/35**,
  confirmed by the owner. The restore SQL files (they contained
  real email addresses) were deleted after the run. This proves
  the backup rows restore into a separate Supabase project with
  scores intact. At that point it did **not** yet prove auth
  recovery, photo restore, or app-level history/points; the
  auth/app parts were proven later the same day (next entry),
  photo files remain unproven.
- **2026-12-27 (live staging auth relink + sign-in, owner-run):**
  the Google provider was enabled in staging Supabase (same
  Google client as production, staging Supabase callback added
  to that client's authorized redirect URIs), and staging Auth
  URL configuration was fixed from the default
  `http://localhost:3000` Site URL with no redirect URLs —
  which sent Google sign-in to an unreachable localhost page —
  to the staging Vercel app origin as Site URL plus its
  wildcard redirect URL. The owner then signed in with Google
  on the staging app: as expected it created a **new** auth
  identity, so the dashboard/history were empty (0 points,
  0 scans, 0 projects) while the leaderboard still showed the
  restored row at 35. The owner ran a guarded 3-section relink
  SQL (preflight / atomic relink / post-verify; verified-email
  match, exactly-one guards, empty-new-profile guard, aborts
  with zero changes on any mismatch, self-aborts as
  already-relinked on a second run or in production): child
  rows in `scans`, `user_actions`, `usage_attempts`,
  `project_checklists`, and `user_supplies` moved to the new
  auth id and the old restored profile row was deleted.
  Post-verify showed the leaderboard, and the staging app then
  showed the owner signed in with **35 points, 3 scans, and
  3 projects (2 approved)** on dashboard/history, leaderboard
  35. The relink SQL file was deleted after the run. This
  proves owner auth recovery end to end on staging: fresh
  Google sign-in plus verified-email relink restores the
  owner's points/history in the app. It does **not** prove
  photo-file restore (no files uploaded to the staging
  bucket; storage keys only) or relink for the other
  restored users (only the owner signed in then).
  Signed-in Dashboard/History isolation against the
  restored data was proven later, 2026-12-31 (A 35
  points / 3 scans / 2 projects finished; B 0 / 0 / 0,
  empty History; `docs/staging-isolation.md`). The
  guest-history migration
  prompt shown at sign-in was left untouched, so guest-row
  migration remains unproven in this rehearsal.
- **2026-12-27 (synthetic, offline):**
  `node scripts/restore-rehearsal-synthetic.mjs` walks the
  whole chain in memory on invented rows — checksummed backup
  validation, tamper/cross-user/orphan refusal, isolated
  restore plan, auth relink plan (verified mapped;
  guest/unverified/duplicate untouched), in-memory relink
  application and re-validation. This proves the offline
  logic composes; it is not a live restore.
- Prepared, still not proven: `scripts/staging-photo-restore-prep.mjs`
  turns the encrypted photos backup (+ decrypted ZIP, row plan,
  existing-bucket listing) into a batched staging upload plan
  with conflict blocking and post-verify steps (no upload/secrets);
  `scripts/isolation-multi-auth-dry-run.mjs` exercises multi-user
  relink + per-account isolation predicates on synthetic rows.
  Both are offline substitutes/prep — neither is a live restore.
- **2026-12-30 (offline substitutes re-run, HEAD `cdaa8e5`,
  local/unpushed):** cross-account dry-run (plan + missing
  fixtures, guard warnings on a synthetic production-host /
  identical-token / half-RLS probe), isolation + multi-auth
  dry-run (107 assertions, 0 failures), synthetic restore
  rehearsal (13 checks), backup validators on their samples,
  backup/concurrency simulation, and the photo-restore prep
  CLI end to end on a synthetic 3-file ZIP (encrypted-only
  blocked exit 2; decrypted + row plan + one identical
  existing object → `ready-to-upload`, 2 to upload / 1 skip;
  conflicting existing object and production target refused).
  Two prep gaps found and fixed in the same batch: the known
  staging host/URL (`<ref>.supabase.co`) is now an accepted
  `--target`, and a decrypted ZIP without `--plan` is blocked
  instead of `ready-to-upload` with an unchecked `missing=0`.
  Tests: staging-dr-prep 23, backup-photos-restore 17,
  auth-relink-plan 28, all passing. This proves the offline
  logic, guards, and plans compose — it does **not** prove
  photo files uploaded to the staging bucket and opened
  through the app or relink for the other restored users;
  those remain owed exactly as listed next. (Two-account
  signed-in Dashboard/History isolation was proven live
  2026-12-31: A 35, B 0 — see `docs/staging-isolation.md`;
  the scripted RLS/photo/delete live run is still owed.)
- Not proven: a full scratch-project restore with photos
  uploaded and opened through the app, relink/sign-in for the
  other restored users, guest-history migration, and the
  scripted cross-account live run (direct RLS, photo
  proxy, delete-refused) on a release commit.
  Until those run, backups are "decrypt-tested, validated,
  row-restore-proven into staging, with owner auth
  relink/sign-in proven", not fully "restore-proven".

## What a backup contains — and what it does not

In: `users`, `scans`, `user_actions`, `usage_attempts`,
`project_checklists`, `user_supplies`, and `diy_idea_cache`
rows (with photo `storage_key`s) + the `user-uploads` bucket
files. The JSON export is paginated with the exact row count
verified per page, so a truncated export fails instead of
looking complete (local/unpushed at writing; older backups
may lack the last three tables). Out: Supabase Auth
identities and the operational tables `alert_events`,
`ai_metrics`, `rate_limit_buckets` — telemetry that
regenerates or is disposable by design.

## How identity works today (why relink is a real step)

- Google users: `public.users.id` **equals** their
  `auth.users.id` by convention (set at profile creation). It
  is not an FK — guest rows are plain UUIDs with no Auth user
  (`supabase/migrations/0001_initial_schema.sql` header).
- Guests: rows with `@anon.ecovate.local` emails; their token
  is HMAC-SHA256 keyed by the **service-role key**
  (`src/lib/auth/server-auth.ts`). A new Supabase project has a
  new service-role key, so every existing guest token stops
  validating after a project move. Guest history is then
  unreachable by its owner even though the rows restored —
  there is no email to relink by. Treat guest data as
  best-effort across a project loss; signed-in (Google) data
  is the recoverable set.
- RLS policies key on `auth.uid() = id`, so a restored
  `public.users` row whose id matches no Auth user is readable
  only through service-role API routes, not the browser client.

## Auth identity recovery strategy (in preference order)

1. **Same project, data loss only** (tables wiped, project and
   Auth intact): restore rows with original ids into the same
   project. Auth identities still exist, ids already match,
   guest tokens still validate (same service-role key). No
   relink needed. This is the only zero-identity-work case.
2. **New project, preserve ids**: recreate Auth users with
   their original UUIDs (Supabase Auth admin API / dashboard
   user import, owner-run with the new project's service-role
   key) *before* pointing the app at it, using the restored
   `public.users` id+email list as the source. Google sign-in
   then lands on the same id by email match in the provider
   identity. Verify with one owner sign-in first: history,
   points and photo proxy must show the restored data before
   announcing recovery. If the platform will not let an Auth
   user be created with a chosen UUID at incident time, fall
   through to option 3 — do not improvise SQL against the
   `auth` schema without a scratch rehearsal.
3. **New project, remap ids**: users sign in fresh (new Auth
   ids), then an owner-run, review-first transaction remaps
   old → new by **verified email only**:
   - Build the map from restored `public.users` (old id, email)
     joined to new `auth.users` on lower(email). Rows with no
     match, duplicate emails, or guest `@anon…` emails are
     listed and left unmapped — never guessed.
   - In one transaction: insert/update `public.users` to the
     new id, then update `user_id` in `scans`, `user_actions`,
     `usage_attempts`, `project_checklists`, `user_supplies`.
     (No FK from `public.users` to `auth.users`, and child FKs
     cascade on delete — so update children *before* deleting
     any old-id user row, or the cascade deletes the history.)
   - Storage keys are **not** renamed: rows keep pointing at
     the exact restored keys. Referenced files are kept by the
     orphan sweep even under a folder that is no longer a live
     user id (`docs/maintenance.md`), so old-id folders are
     safe; do not run maintenance `--apply` until the remap is
     verified anyway.
   - Leaderboard score is recomputed from `user_actions`, not
     trusted from the cached `sustainability_score`.
   - Tooling for this option exists (local, unpushed at writing):
     `scripts/auth-relink-plan.mjs`, tested by
     `tests/auth-relink-plan.test.mjs` (synthetic data only;
     standalone until wired into the `npm test` chain). It is
     offline — no network, env, or secrets — and never executes
     SQL. Exact usage:
     1. Export restored `public.users` (`id`, `email`; optional
        `name`, `avatar`, `sustainability_score`,
        `leaderboard_opt_out`, `created_at`) and the new project's
        `auth.users` (`id`, `email`, `email_confirmed_at`) as JSON
        (array, `{users|data|rows:[...]}`, or backup
        `{tables:{users:[...]}}`) or header-row CSV. Never put a
        service-role key in either file — the tool refuses input
        mentioning one.
     2. Dry run (default; prints plan + SQL, writes nothing):
        `node scripts/auth-relink-plan.mjs --old restored-users.json --new new-auth-users.csv --target <scratch label>`
        Mapping is verified normalized email only (trim +
        lowercase; no dot/plus-tag folding). Guest `@anon…`,
        duplicate, unverified, invalid, and unmatched rows are
        listed (`guests`/`duplicates`/`unmapped`/`extra_new_auth`)
        and left untouched — resolve them by hand or accept the
        loss; never edit the plan to guess a match.
     3. After confirming the target project ref out loud, write
        the review files:
        `node scripts/auth-relink-plan.mjs --old restored-users.json --new new-auth-users.csv --confirm-scratch --out plan.json --sql-out relink.sql`
        `--confirm-scratch` is required to write files, and also
        to proceed at all if a filename/`--target`/export header
        looks production-related (`prod`/`production`).
     4. Review `relink.sql`, then run it yourself in the
        new/scratch project's SQL editor. It is one transaction:
        guards abort everything if a restored row or verified new
        Auth row does not match the plan, or if `user_supplies` /
        a checklist exists under both ids (merge manually first);
        then new-id `public.users` rows are inserted/updated,
        children (`scans`, `user_actions`, `usage_attempts`,
        `project_checklists`, `user_supplies`) are moved, and
        only then old-id user rows are deleted. Storage keys are
        not touched. Read-only post-checks after `commit;` expect
        `old_rows = 0` and cached = recomputed score. The SQL is
        not idempotent: re-running after a successful commit
        trips the guards by design.
     - Still unproven: this tool has only synthetic tests. A real
       scratch rehearsal (restore → fresh Google sign-in → dry
       run → owner-run SQL → history/points/photo check through
       the app) and an owner Google sign-in against the relinked
       account have **not** happened. Until they do, option 3 is
       a reviewed plan, not a proven recovery path.
4. **No relink possible** (emails unavailable/duplicated):
   restored data stays owner-only readable via service-role
   export; users start fresh. Say so plainly rather than
   merging accounts on name/avatar similarity.

Whichever option: Google OAuth client/redirect URLs must be
reconfigured for the new project ref, and hosting env
(`SUPABASE_URL`, anon + service-role keys, `BACKUP_TOKEN`,
alert env) rotated to the new project before traffic returns.
Old keys/tokens are treated as compromised if the loss was a
security incident, merely stale if it was not.

## Scratch restore plan (the rehearsal that proves this)

Run quarterly, and after any backup-format change. Scratch =
a throwaway Supabase project that is neither production nor
staging; confirm the ref out loud before running anything.

1. Decrypt the latest backup pair locally; run
   `scripts/backup-restore-test.mjs`,
   `scripts/backup-restore-isolated.mjs --out restore-plan.json`,
   `scripts/backup-photos-restore.mjs` cross-check
   (`docs/backup-restore.md`). Record counts + plan `sha256`.
2. Create scratch project; run `supabase/migrations/`
   0001 → 0017 in order; verify with the live queries in
   `docs/migration-verification.md` (incl. 0015 `prosrc` and
   0016 columns/indexes) and
   `scripts/validate-db-config.mjs --live` pointed at scratch
   via the staging-guard env (allowlist = scratch host only).
3. Create private `user-uploads` bucket; insert rows in plan
   order (`users → scans → user_actions → usage_attempts`),
   original ids, quarantined rows decided first; upload photo
   ZIP entries under their exact keys.
4. Point a local build at scratch. Verify: row counts equal
   `would_insert`; leaderboard equals `leaderboard_recomputed`;
   one scan photo, one verification photo, one avatar open
   through the app; `tests/cross-account-isolation.mjs --live`
   passes with two scratch accounts; alert test
   (`scripts/alert-delivery-test.mjs --send`) delivers once.
5. Rehearse identity option 2 or 3 with one owner Google
   account on scratch (option 3 via
   `scripts/auth-relink-plan.mjs`, usage above). Record which
   option worked — that record is the strategy, everything
   above is the hypothesis
   until then.
6. Delete the scratch project and decrypted files. Record
   date, backup date, counts, and pass/fail per step in
   `docs/ops-monitoring.md` (no emails, ids, or key material).

## Incident order of operations

1. Stop writes if possible (maintenance page / pause deploys);
   a half-restored database receiving live writes is worse
   than downtime.
2. Preserve evidence: latest backup pair + hosting env names
   (not values) + what failed. Never overwrite the only `.age`
   copy while experimenting.
3. Restore into scratch first (plan above), verify, then
   decide production rebuild as a separate, explicit decision.
4. Relink identities (strategy above), verify owner sign-in,
   then reopen. Announce guest-history loss honestly if the
   project changed.
5. Rotate `BACKUP_TOKEN` and any key that touched the lost
   project; take a fresh backup pair and decrypt-test it the
   same day.
