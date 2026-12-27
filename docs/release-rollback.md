# Release and rollback checks

Before widening a rollout, run in order:

1. `node tests/release-db-check.mjs` — unique completed-verification
   index exists; no duplicate completed records block it.
2. `node tests/staging-regression.mjs --live` against staging
   (never production; the script refuses the live host and
   requires `ECOVATE_STAGING_CONFIRM=staging`. Bare
   `npm run test:staging` is dry-run only and proves nothing
   live; a live run deletes the seeded scan fixture, so
   re-seed afterwards).
3. Rollback drill: deploy the update to staging, create a scan and
   start a project, roll the app back to the previous build, then
   `node tests/rollback-check.mjs` — previous build must read the
   new records, resume the checklist, and display the photo.

## Forward fix when rollback is blocked

If a database migration prevents rollback (new columns/tables the
previous build cannot read, or a constraint old code violates),
do not deploy until the forward fix is written here: the exact SQL
or code change that restores service on the new schema, who runs
it, and how it is verified. Current schema additions
(`scans.scan_source`, `scans.image_hash`, `diy_idea_cache`,
`user_actions_one_completed` index) are additive and ignored by
older builds, so app rollback remains possible; no forward fix is
currently required.
