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
- **2026-12-26:** staging database restore completed by the
  owner (restore chunks all run against the staging project).
  Row counts from that restore were **not** recorded/confirmed,
  and signed-in isolation against the restored staging data is
  **not yet verified** (`tests/cross-account-isolation.mjs
  --live` still needs its fixtures). Photos backup decrypt was
  verified. Do not quote staging counts until they are read
  back and written here.
- Not proven: a full scratch-project restore with photos
  uploaded and opened through the app, and any auth-identity
  relink (below). Until those run, backups are
  "decrypt-tested and validated", not "restore-proven".

## What a backup contains — and what it does not

In: `users`, `scans`, `user_actions`, `usage_attempts` rows
(with photo `storage_key`s) + the `user-uploads` bucket files.
Out: Supabase Auth identities, and `project_checklists`,
`user_supplies`, `diy_idea_cache`, `alert_events`,
`ai_metrics`, `rate_limit_buckets`. Checklists/supplies are
user data with no backup coverage today — accepted loss on a
full project loss unless the export grows; cache/metrics/
rate-limit tables regenerate or are disposable by design.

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
   account on scratch. Record which option worked — that
   record is the strategy, everything above is the hypothesis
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
