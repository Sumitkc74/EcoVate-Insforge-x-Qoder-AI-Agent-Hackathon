# Backup restore and age-key recovery

Owner-run procedure for restoring an EcoVate weekly backup and
for recovering when the age key is lost. Nothing here is
automated: there is deliberately no `--apply` anywhere, and a
real restore always lands in a scratch Supabase project first,
never straight into production.

Honest status: the validation scripts below run offline and
have been exercised on samples and a real export. The
2026-12-26 staging restore chunks turned out to be insert-only
and left demo rows in place (proven by a 2026-12-27 read-back:
users 7, scans 14, demo names, `auth.users` 0); on
2026-12-27 the owner ran a replace-restore of a fresh
production backup into staging (users 4, scans 13,
user_actions 22, usage_attempts 7, diy_idea_cache 6) and the
verify chunk recomputed the leaderboard as 64/35/35, matching
production. Later the same day the owner enabled Google
sign-in on staging, fixed its Auth Site URL/redirect URLs
(was the localhost default), signed in (new empty auth
identity, as expected), and ran a guarded verified-email
relink SQL; the staging app then showed the owner's restored
35 points, 3 scans, and 3 projects (2 approved). A fresh
photos backup from 2026-12-26 was
decrypt-verified by the owner. A full scratch-project restore
with photos opened through the app is still unproven — see
`docs/disaster-recovery.md` for the recorded
state, the identity strategy, and the scratch rehearsal plan.
This document is the procedure, not proof it has happened.

## What a backup is — and is not

A weekly backup is a pair of files from the same date:

- `ecovate-backup-<date>.json` (age-encrypted at rest) — every
  row of `users`, `scans`, `user_actions`, `usage_attempts`,
  `project_checklists`, `user_supplies`, and `diy_idea_cache`
  from `GET /api/backup`, each photo row carrying its
  `storage_key` (avatars: `avatar_storage_key`). The export is
  paginated (500 rows/page, ordered by primary key) with the
  exact database count verified on every page
  (`pagination.counts_verified: true` in the file): a count
  mismatch fails the export instead of silently truncating at
  the PostgREST row cap. Newer exports also carry per-table
  and overall SHA-256 checksums over canonical JSON
  (`checksums.algorithm: sha256-canonical-json-v1`,
  `src/lib/backup/checksums.ts`) and an `export_window`
  {started_at, finished_at}; the validator recomputes the
  checksums and refuses a mismatch, and flags their absence
  on older backups as a weaker guarantee. Checksums detect
  corruption/editing after export, not forgery — authenticity
  is the age encryption. Local/unpushed at writing — verify
  against the deployed route before relying on it.

  Snapshot limit: tables export sequentially, not in one
  database transaction, so this is **not** a point-in-time
  snapshot. Mitigation (local/unpushed at writing — verify
  against the deployed route): the route exports every table
  **twice** and requires identical per-table checksums
  (`src/lib/backup/snapshot-consistency.ts`,
  `snapshot_consistency.method: second-pass-checksum-recheck-v1`
  in the file, with `attempts` and `changed_tables_on_retry`).
  A write landing mid-export changes at least one table between
  its two reads, so the export retries once and then fails
  loudly instead of handing out a backup that straddles a
  write; per-page counts also fail the export if a table
  changes size mid-pagination, `export_window` (covering all
  passes) shows the seam width, and validator relationship
  checks catch orphans at the seam. The validator refuses an
  unverified/unknown consistency marker and warns when it is
  absent (older backup). Limits: write-then-revert to identical
  bytes between reads is invisible (harmless — bytes match),
  and the photos ZIP is a separate request, so the JSON/ZIP
  pair seam remains. Live marker verified 2026-12-29:
  production export `second_pass_verified: true`, attempts 1,
  no changed tables, counts verified (users 4, scans 13,
  actions 22, usage 7); photos ZIP manifest 5 files, CRC clean.
  Still not point-in-time. For a transactional snapshot use a
  database-level backup (Supabase PITR, or `pg_dump` inside a
  REPEATABLE READ transaction) — the JSON export complements
  it (portable rows + photo keys), it does not replace it.
- `ecovate-photos-<date>.zip` (age-encrypted at rest) — every
  file in the private `user-uploads` bucket from
  `GET /api/backup/photos`. The first entry is `manifest.json`
  (`exported_at`, `bucket`, `count`, `files`); every other
  entry's name is the exact storage key. The ZIP walks the
  bucket, so it can contain orphan files no row references —
  extra keys are expected, missing keys are not.

Not in the backup, so a restore does not bring them back:
Supabase Auth identities (Google sign-in accounts) and the
operational tables (`alert_events`, `ai_metrics`,
`rate_limit_buckets` — prunable telemetry, excluded by
design). Older backups may lack `project_checklists`,
`user_supplies`, and `diy_idea_cache`; the validators accept
the older four-table shape and flag any table they do not
know, so a future export table cannot be silently dropped by
the restore plan. Restored `public.users` rows keep their
original ids; relinking them to sign-in identities after a
real production loss is covered by the strategy in
`docs/disaster-recovery.md` (preserve ids if possible, else
remap by verified email; guest tokens do not survive a
project move). That is another reason the first restore is
always into a scratch project: to see exactly what comes back
before deciding anything about production.

## The three secrets, kept apart

| Secret | What it does | Where it lives |
| --- | --- | --- |
| age private key (`AGE-SECRET-KEY-1…`) | Decrypts backup files | Owner only: password manager + one offline copy. Never in hosting env, git, chat, or email |
| age public recipient (`age1…`) | Encrypts new backups | Wherever the weekly job encrypts; safe to store with the job |
| `BACKUP_TOKEN` | Authorises the download endpoints (`X-Backup-Token`) | Hosting env only; rotatable there without touching backups |

Losing `BACKUP_TOKEN` is an inconvenience (set a new one in
the hosting env). Losing the age private key is final: every
backup encrypted to its public recipient is unrecoverable —
there is no reset, and no one can re-derive it. Backups taken
after a rotation to a new key are fine; older ones stay lost.
(This already happened once: the 24 Dec 2026 key was lost, a
new pair was generated, and a fresh backup was decrypt-tested
— see `docs/ops-monitoring.md`.)

### If the private key is lost (rotation)

1. On your own machine, generate a new pair and name the file
   for this project so it is recognisable later, e.g.
   `ecovate-age-key.txt`. On Windows:

   ```powershell
   winget install FiloSottile.age
   age-keygen -o C:\Users\Acer\ecovate-age-key.txt
   ```

   The file contains the private key (`AGE-SECRET-KEY-1…`) and
   a comment line with the public recipient (`age1…`).
2. Save the private key in your password manager **and** one
   offline copy before going further. Confirm you can read it
   back from the password manager — a key you cannot retrieve
   is the same as a lost key.
3. Put only the public recipient (`age1…`) where the weekly
   backup job encrypts. The private key never goes there.
4. Take a fresh backup pair (JSON + photos ZIP) immediately;
   do not wait for the weekly run.
5. Decrypt-test the fresh pair with the new private key
   (below) and run the validators. Only a backup you have
   decrypted yourself counts as a backup.
6. Record the rotation date in `docs/ops-monitoring.md`
   (date only, never key material). Old backups encrypted to
   the lost key can be deleted — they will never open.

## Decrypt and validate (offline, safe anywhere)

Work on copies, in a folder that is not committed anywhere.
Decrypted files contain user emails and photos: keep them
local, and delete the decrypted copies when done.

```powershell
Test-Path C:\Users\Acer\ecovate-age-key.txt
age -d -i C:\Users\Acer\ecovate-age-key.txt -o ecovate-backup.json ecovate-backup-<date>.json.age
age -d -i C:\Users\Acer\ecovate-age-key.txt -o ecovate-photos.zip ecovate-photos-<date>.zip.age
```

Then validate the JSON. Both scripts are dry-run only — no
network, no writes except the optional plan file:

```sh
node scripts/backup-restore-test.mjs ecovate-backup.json
node scripts/backup-restore-isolated.mjs ecovate-backup.json --out restore-plan.json
```

Check the plan before trusting it:

- `source` is your file (not `built-in sample`) and `sha256`
  is a hash, not `null` — that is how you know the file you
  meant was the file that was read.
- `would_insert` counts match the backup's declared counts.
- `quarantined` rows are ones a current unique index would
  reject (duplicate completion, reused awarded photo hash).
  They are not failures, but a real restore must decide on
  each one first — never discover them mid-insert.
- `score_cache_drift` lists users whose cached
  `sustainability_score` disagrees with the recomputed
  leaderboard. The recomputed value is the one to trust.
- `photo_storage_keys` is every key the rows need back
  (scan/action `storage_key` plus avatar keys).

Cross-check the photos ZIP against that list with the dry-run
verifier (manifest/count/CRC32/per-file SHA-256, missing-key
check, exact upload plan for the private `user-uploads` bucket;
nothing is uploaded and there is no `--apply`):

```sh
node scripts/backup-photos-restore.mjs ecovate-photos.zip \
  --plan restore-plan.json --out photo-restore-plan.json
```

Pointed at a still-encrypted `.zip.age` it only reports size +
SHA-256 and exits 2: the manifest inside cannot be verified
without decrypting, and no script here handles the private key.
The `--out` plan contains storage keys (user ids) — keep it
local, never commit it.

For the **staging** photo restore specifically, prep the whole
owner run first with `scripts/staging-photo-restore-prep.mjs`
(no upload, no network, no secrets, no `--apply`): pointed at
the encrypted backup alone it records size + SHA-256 and emits
a `blocked-on-owner-decrypt` plan with the exact decrypt +
re-run steps (exit 2); after decrypting locally, re-run with
`--decrypted`, `--plan restore-plan.json`, `--target staging`
(production-looking targets are refused), and optionally
`--existing staging-bucket-listing.json` (a local JSON listing
of objects already in the staging bucket). It cross-checks
missing keys and backup-pair dates, classifies existing objects
as skip-identical vs conflict (present-but-different or
unverifiable blocks the plan — never overwrite silently), and
emits deterministic upload batches with per-batch SHA-256 so a
resumed run re-preps from a fresh listing instead of
re-uploading blind. Only a `ready-to-upload` plan may be
uploaded from, batch by batch, under exact keys with no
upsert; the plan's post-verify list (bucket count, owner opens
scan/verification/avatar, second-account/anon 404, leaderboard,
delete decrypted copies) closes the run. A decrypted ZIP
without `--plan` is blocked, never `ready-to-upload`: the
row-key cross-check has not run, so `missing=0` would be
unchecked. `--target` accepts `staging`/`scratch`, the known
staging ref, its `<ref>.supabase.co` host, or that host's
`https://` URL; production forms stay refused. Verified
offline 2026-12-30 on a synthetic 3-file ZIP (encrypted-only
blocked; decrypted + plan + identical existing object ready
with 2 to upload / 1 skip; conflict and production target
refused) — that proves the prep logic only. This prep is not
proof: photo files restored into staging and opened through
the app (scan, verification, avatar; second account/anon
404) remain unproven until the owner uploads and checks
them live. Manual equivalent:

```powershell
Expand-Archive ecovate-photos.zip -DestinationPath ecovate-photos
```

- `ecovate-photos\manifest.json` — its `count` must equal the
  number of files in the folder minus `manifest.json` itself.
  A mismatch means a truncated ZIP: do not restore from it.
- Every entry in the plan's `photo_storage_keys` must appear
  in the manifest's `files`. A missing key means that photo
  is gone; stop and try the next backup date. Extra manifest
  files (orphans) are fine.
- The JSON and ZIP `exported_at` values should be from the
  same backup run. A mismatched pair can still restore, but
  expect missing/extra photos at the seam. If the newest JSON
  has no same-date photos ZIP (or the ZIP predates a key
  rotation the JSON postdates), the pair is incomplete: take a
  fresh photos backup under the current public recipient
  before relying on it — rows restored without their photos
  point at files that do not exist.

## Restore into a scratch project

1. Create a new, empty Supabase project (scratch only — not
   production, not staging). Note its ref and confirm it is
   neither of those before running anything.
2. Run `supabase/migrations/` there in order (see
   `supabase/README.md`).
3. Create the private storage bucket `user-uploads` if the
   migrations did not.
4. Insert rows in the plan's `restore_order`:
   `users → scans → user_actions → usage_attempts →
   project_checklists → user_supplies → diy_idea_cache`
   (tables absent from an older backup are skipped), skipping
   (or explicitly resolving) the quarantined rows. Keep the
   original ids — photo keys and cross-references depend on
   them.
5. Upload the photos: every ZIP entry except `manifest.json`
   goes into `user-uploads` under its exact entry name (that
   name is the storage key the rows point at), with the
   content type matching its extension.
6. Point a local build at the scratch project and verify:
   row counts equal `would_insert`, the leaderboard matches
   `leaderboard_recomputed`, one scan photo, one verification
   photo, and one avatar each open through the app, and
   `tests/cross-account-isolation.mjs` passes against it
   (see `docs/staging-isolation.md`).
7. Only after all of that, decide — manually, as a separate
   decision — whether and how production is rebuilt from the
   scratch project. There is no script for that step on
   purpose.

## When something fails

| Symptom | Meaning | Do |
| --- | --- | --- |
| `age -d` fails | Wrong key for this file, or a corrupt/truncated download | Try the other key copy / another backup date. Never overwrite the only `.age` copy while experimenting |
| Validator says counts mismatch / duplicate ids / orphan references | The JSON is damaged or was edited | Do not restore from it; use another date |
| Quarantined rows listed | Old data the current unique indexes reject | Decide per row (usually: keep the earliest) before inserting |
| Photo key missing from ZIP manifest | That photo was not in the bucket at backup time, or the pair is mismatched | Try the matching date's ZIP; if still missing, that photo is lost — record which rows are affected |
| Manifest count ≠ files in ZIP | Truncated photos download | Re-download or use another date; never restore a partial ZIP silently |
| Score drift listed | Cached scores disagreed with actions | Trust the recomputed leaderboard; note the drift, do not hand-edit rows to match the cache |

## Drill cadence

- Every key rotation: fresh backup + decrypt-test, same day.
- Quarterly: decrypt the latest pair, run both validators and
  the ZIP cross-check, record the date and result in
  `docs/ops-monitoring.md`. No key material, no user data in
  the record.
- The open proof is still one full scratch-project restore
  (above, with the identity rehearsal in
  `docs/disaster-recovery.md`). The 2026-12-27 staging
  replace-restore proves the rows land in a separate project
  with scores intact (leaderboard 64/35/35), and the same-day
  owner Google sign-in + guarded relink proves auth recovery
  for the owner (app showed 35 points, 3 scans, 3 projects);
  it does not close the scratch proof: no photo files
  restored/opened, other users' relink and signed-in
  isolation unverified. Until the scratch
  run is done and recorded, describe backups as
  "decrypt-tested, validated, row-restore-proven into
  staging, with owner auth relink/sign-in proven", not fully
  "restore-proven".
