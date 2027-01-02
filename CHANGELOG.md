# Changelog

All notable changes to EcoVate are listed here, newest first.
Dates are when the change landed on `main`.

## Unreleased

- Jan 1 review partials pass (local, unpushed): Groq leg
  235 → 237/300 non-error (63 remain, provider 503s, exact
  0.835 partial); duplicate crop-hash band indexing
  (migration 0022, owner-run prod+staging, safe fallback
  before it runs); disposal clarification extracted
  (`disposal.ts` 1574→1219 lines); tests/README.md map;
  dataset overlap-excluded rescore + label-review sheet,
  staging dry-runs, live perf probe, local-build
  screenshots prepared as local artifacts. Counts stay
  1 done, 7 partial, 4 blocked of 12; gates still 4/12.

- Jan 1 2027 critical-review batch (local, unpushed): Seattle
  compostable route now requires approved/certified evidence;
  food-soiled paper compost requires food evidence (generic
  dirty/wet is check-local); centre-crop duplicate-photo hash;
  prominent disposal action + source labels on results; extra
  DIY safety warnings; disposal taxonomy extracted; local
  perf/concurrency test. Record: docs/eval/review-2027-01-01.md
  (1 done, 7 partial, 4 blocked of 12; gates still 4/12).

- Groq benchmark leg (local, unpushed): 233 → 235/300
  non-error (236 recorded incl. 1 error row, 65 remain),
  capped at 30 calls, paced 10s, stopped by repeated
  HTTP 503 after 4 calls; benchmark cap 2/1000 at last
  success (new daily window), not the blocker. Exact
  0.834 partial [non-error recorded rows matching label]
  (196/235), valid-only 0.875 [usable concrete
  predictions correct] (196/224), macro F1 0.853
  [per-class precision/recall balance]. Attempt log
  32 attempts: 16 success, 16 provider_error, head_hash
  `6db1fd09...` in the run manifest; 20/32 attributed
  (latest deployed `6cedcbc`, prompt
  `disposal-guidance-v2-item-form`). Partial and
  availability-confounded — not final Groq accuracy.

- Multi-project internet DIY recognition proxy (local,
  unpushed): 18 real internet project depictions across
  plastic bottle, steel can, glass jar, and cardboard were
  checked through feedback-only recognition on production
  `d4c0bd6`, with no points/completion claimed. Matching
  projects recognised 12/14 = 0.857 [share called match];
  deliberate mismatches rejected 4/4 = 1.000 [share called
  no_match]. Failures were magnetic spice tins vs a tall
  food can and a cardboard CD shelf vs a mini desk tray.
  Disposable guests were deleted. Sources/licence limits
  are in `docs/eval/internet-photo-proxy-2026-12-31.md`;
  this is not genuine completion, independent validation,
  household performance, or gate evidence.

- Internet-photo proxy record (local, unpushed): existing
  external household/disposal proxies and the 2026-11-23
  internet hanging-planter recognition test were inventoried
  in `docs/eval/internet-photo-proxy-2026-12-31.md`, with
  source/licence/authenticity limits. The planter was
  recognised in the old challenge flow with a digitally
  overlaid code; that is not Sumit's completion, fresh
  capture, anti-fraud calibration, or gate evidence. A
  2026-12-31 offline recheck spent no AI quota: verify
  classifier 150 checks, protocol readiness (0 real labelled
  verdict rows), synthetic self-check, disposal oracle
  117/117, and dHash duplicate checks (re-encode distance 0,
  50% resize distance 1, 90% centre crop distance 15 against
  a duplicate threshold of 5).

- Retail/specialist/compost route fix (local, unpushed):
  clean dry Seattle/King County plastic bags/wrap/film now
  route to retail drop-off (dirty film general waste,
  frozen-food bags/wrappers excluded); Seattle EPS foam
  blocks/forms route to scheduled special-item pickup
  (trays/containers/peanuts stay garbage); food scraps,
  peels and paper towels/napkins route to compost in
  Seattle/King County/Portland. Oracle label seattle-022
  corrected general_waste -> retail_drop_off with Seattle
  Housing Authority source; oracle still 117/117.
  Supplied-dataset offline rescore (provisional Seattle
  labels, no new AI calls): oracle route exact
  0.509 -> 0.626 (retail/specialist/compost 6/6, 8/8,
  26/26); Gemini-observation route exact 0.583 -> 0.626
  (retail 1/6, specialist 7/8, compost 23/26; dirty/wet
  film predicted clean remains the main retail confound).

- 2026-12-31 Groq bounded leg (local, unpushed): 231 ->
  233/300 non-error (234 recorded, 67 remain), capped at
  30 calls, paced 10s, stopped by repeated HTTP 503 after
  4 calls; benchmark cap 480/1000 at last success, not the
  blocker. Exact 0.833 partial (194/233), valid-only
  0.874 (194/222), macro F1 0.852 — availability-
  confounded, not quotable as final Groq accuracy.
  Attempt log 28 attempts (14 success, 14 provider_error),
  head_hash `7c975622...` anchored in the run manifest.

- 2026-12-31 staging photo restore prep (local, unpushed):
  owner decrypted `ecovate-photos-2026-12-27.zip.age` and
  supplied the ZIP; verified offline — manifest
  `user-uploads`, exported 2026-12-27T17:17:13.900Z, 5
  entries (2 scans, 2 verifications, 1 empty-folder
  placeholder), CRC clean, 166,816 bytes. Cross-check
  against current production row keys: 20 keys needed,
  only 1 present in the ZIP, 19 absent (older rows
  reference storage objects no longer in the bucket, as
  previously recorded), 3 photos + placeholder are
  orphans. Upload to the staging bucket and opening
  through the staging app remain unproven: no staging
  service credential is available to the agent, so the
  upload is an owner/browser step in the Supabase
  dashboard (staging ref `ppdtwqmpnrvstnksmdkb`, bucket
  `user-uploads`, exact keys, no overwrite). The
  decrypted ZIP and temp plans were deleted after
  verification; only the `.age` backup is kept.

- 2026-12-31 Groq bounded leg (local, unpushed): 229 ->
  231/300 non-error (232 recorded, 69 remain), capped at
  30 calls, paced 10s, stopped by repeated HTTP 503 after
  4 calls; benchmark cap 164/1000 at last success, not the
  blocker. Exact 0.831 partial (192/231), valid-only
  0.873 (192/220), macro F1 0.850 — availability-
  confounded, not quotable as final Groq accuracy.
  Attempt log 24 attempts (12 success, 12 provider_error),
  head_hash `ca078e79...` anchored in the run manifest.
  Release gates rechecked locally: still 4/12 met
  (1, 5, 6, 10); no other gate can close locally
  (`docs/release-notes-v1.0.0.md`).

- Complexity refactor (local, unpushed): scan progress
  stream reader moved from the scan page to
  `src/lib/scan-stream.ts` with its own test; results
  tab bar (data-driven, same markup/ARIA/keyboard) and
  Details panel moved to `src/components/ResultsTabs.tsx`.
  Results page 1,890 -> 1,762 lines, scan page
  1,493 -> 1,445. No behaviour change.

- 2026-12-31 live staging signed-in isolation: owner
  account A showed 35 points, 3 scans,
  and 2 projects finished on staging; second signed-in
  account B showed 0 points, 0 scans, and 0 projects,
  with empty History (Projects 0, Pending 0, Scans 0,
  Total Impact Score 0) and A's history not visible
  (A remained a separate leaderboard entry at 35).
  Dashboard/History isolation on restored staging data
  is now proven live. Still not proven: the scripted
  `tests/cross-account-isolation.mjs --live` run
  (direct RLS, photo proxy, B-deletes-A refused),
  other restored users' relink, staging photo-file
  restore/open, and a green run on a release commit —
  gates 7-8 remain not met, 4/12 overall
  (`docs/staging-isolation.md`).

- 2026-12-31 Groq bounded leg (local, unpushed): 227 ->
  229/300 non-error (230 recorded, 71 remain), capped at
  30 calls, paced 10s, stopped by repeated HTTP 503 after
  4 calls; benchmark cap 168/1000 at last success, not the
  blocker. Exact 0.830 partial (190/229), valid-only
  0.872 (190/218), macro F1 0.849 — availability-
  confounded, not quotable as final Groq accuracy.
  Attempt log 20 attempts (10 success, 10 provider_error),
  head_hash `062f77c6...` anchored in the run manifest.

- 2026-12-30 latency repeat probe (local, unpushed): same
  bounded protocol as the recorded baseline — 18 Gemini
  calls, held-out fixtures stratified 3/class, 7s pace,
  deployed `cdaa8e5`, 18/18 success, cap 149→166/1000.
  Nearest-rank percentiles (p95 at n=18 is the slowest
  single call): provider p50 1.29s / p95 4.50s, claim
  p50 576 ms / p95 1.23s, wall p50 2.52s / p95 5.96s.
  Not a controlled A/B vs the `125cd0e` probe (different
  time/commit, provider tail dominates p95) — no latency
  improvement claimed. Detail and artifact hashes in
  `docs/benchmark-reproducibility.md`.

- 2026-12-30 staging/DR offline substitutes (local,
  unpushed): cross-account isolation dry-run + guard probe,
  isolation/multi-auth dry-run (107 assertions), synthetic
  restore rehearsal, backup validators/simulation, and
  photo-restore prep CLI on a synthetic ZIP all pass offline;
  prep now accepts the known staging host/URL as `--target`
  and blocks a decrypted ZIP without `--plan` instead of
  reporting an unchecked `missing=0` as ready. Substitute
  only — live two-account isolation and photo upload/open
  through the staging app remain unproven
  (`docs/staging-isolation.md`, `docs/disaster-recovery.md`,
  `docs/backup-restore.md`).

- 2026-12-30 gates docs sync (local, unpushed): release
  notes, limitations, and this changelog synced to HEAD
  `cdaa8e5` (CI green, but not a release commit — gate 9
  counts only the exact tagged commit, so it stays
  unmet). Gates remain 4/12 (1, 5, 6, 10 met; 2, 3, 4, 7,
  8, 9, 11, 12 not met). Recorded current state:
  `ECOVATE_SIGNING_SECRET` configured in Vercel Production
  and Preview, production redeployed 2026-12-30;
  migrations 0020 and 0021 both run in production and
  staging (2026-12-29); Groq 227/300 non-error (228
  recorded, 73 remain, exact 0.833 partial, cap still
  1000); paper item-form prompt paired-96 exact 0.906,
  paper 11/16 recycle; latency re-probe n=18 wall
  p50 2.79s / p95 6.18s (baseline, not controlled
  before/after). Partial/blocked unchanged and named in
  `docs/release-notes-v1.0.0.md`: independent disposal
  dataset (none), Groq completion, benchmark-cap restore,
  real verify photos (0), staging photo-file restore/open,
  multi-account auth, snapshot consistency, physical
  weighings (0), release commit/owner approval.

- 2026-12-30 review-16 batch (pushed `cdaa8e5`, CI green):
  jurisdiction-aware clarification answers now save without
  sending place (server validates the sequence against every
  sourced jurisdiction, stores none); size questions are
  rule-specific (Portland 2x2, Bellevue under 2 ft, scrap
  size+weight limits) and answers persist as structured
  dimensions the rules validate numerically; corrected null
  figures replace stale values instead of falling back;
  benchmark attempt-log lock heartbeats with token ownership
  (active runs cannot be taken over; crashed locks can);
  run manifests derive deployed-commit/prompt attribution
  from the attempt log and count unattributed attempts.
  `ECOVATE_SIGNING_SECRET` configured in Vercel Production
  and Preview and production redeployed (owner, 2026-12-30;
  values not recorded). Groq bounded leg 225 -> 227/300
  non-error (228 recorded, 73 remain), exact 0.833 partial,
  attempt log 16 attempts (8 success, 8 provider_error),
  first 4 attempts attributed to deployed `c661440` /
  `disposal-guidance-v2-item-form`, 12 unattributed.

- 2026-12-30 paper item form (pushed `10d8e07`, CI/live
  green): both vision
  prompts ask for the physical `item` form explicitly
  (prompt `disposal-guidance-v2-item-form`); parser treats
  "unknown" form as null. Recognised clean paper forms now
  reach the `paper-forms` rule instead of abstaining
  formless; tissue/coated/formless stay fail-safe.
  Paired-96 eval: exact 0.906 vs baseline 0.927, McNemar
  p = 0.6875 (no measurable regression), paper 11/16
  recycle with usable item form on all 16 — pre-registered
  revert criterion not triggered, prompt kept. Detail in
  `eval/RESULTS.md`.

- 2026-12-30 latency: exact head counts
  for benchmark/attempt/guest-pool/global/velocity caps
  (no cap+1 row fetches), parallel post-claim counts and
  scan pre-checks, claim_ms kept in attempt logs. Live
  probe: provider p50 ~1.5s, claim p50 603 ms, wall p50
  3.24s (n=6 split leg, pre-push); reserve p95 7.36s
  remains provider tail — no timeout/downscale
  distortion. Post-deploy re-probe 2026-12-30 (n=18,
  deployed `125cd0e`): provider p50 1.33s / p95 4.78s,
  claim p50 616 ms / p95 1.15s, wall p50 2.79s /
  p95 6.18s — recorded baseline, not a controlled
  before/after (different legs, provider tail dominates
  p95).

- 2026-12-30 Groq bounded leg (pushed `d6db624`): 223 ->
  225/300 non-error (226 recorded, 75 remain), capped at 30
  calls, paced 10s, stopped by repeated HTTP 503 after 4
  calls; attempt log 12 attempts (6 success, 6
  provider_error), exact 0.831 partial — availability
  finding stands, resume only in bounded legs.

- 2026-12-30 review-19 batch (pushed `b8ba8bc`): critical
  scan-persistence columns are declared up front and fail
  atomically (no partial dedupe update reported as 503);
  disposal clarification answers can be saved explicitly
  (temporary in-browser update labelled as such;
  /api/scan-clarification replays answers server-side,
  persists observations, recalculates dependent figures);
  points verification requires the original scan photo
  (missing = inconclusive, no attempt spent; feedback-only
  unchanged); paper-form clarification for clean paper with
  no recognised form (reserve paper abstentions were form
  evidence missing, not condition); attempt log gains an
  exclusive lock, per-attempt deployed_commit/prompt_version,
  wall_ms/image_bytes, and a committed run manifest anchor
  (verify-attempt-log --manifest); benchmark route returns
  deployed_commit + claim_ms; Groq bounded legs 219 ->
  223/300 non-error, attempt log 4/8 first-attempt success,
  exact 0.830 partial — availability finding stands, resume
  only in bounded legs. Migrations 0020 and 0021 ran in
  production and staging (owner, 2026-12-29).
  ECOVATE_SIGNING_SECRET was still owner-set in Vercel at
  that point (service-key fallback); superseded
  2026-12-30 — configured in Production and Preview and
  production redeployed (see review-16 entry above).

- 2026-12-29 fix-first review batch (pushed `9e36372`): orphan
  storage cleanup moved out of guest creation into the
  maintenance job only (the in-app sweep read unpaged, so past
  1000 rows a referenced photo could be deleted); guest pool,
  guest-expiry and account-delete reads page fully; verify and
  actions take project title/packaging from server rows, never
  the form; image ownership fallback matches percent-encoded
  stored keys; migration 0021 removes users self-update RLS
  and restricts insert (owner ran it prod+staging
  2026-12-29);
  dedicated ECOVATE_SIGNING_SECRET with service-key fallback
  until set, guest tokens now expire (7 days, sliding refresh,
  legacy tokens accepted and upgraded); fake dedupe test
  replaced with real decideScanDedupe checks; multi-agent /
  in-app-camera wording corrected (one vision call + local
  calculation; server cannot tell camera from gallery);
  LICENSE (MIT) added; supplies sync and scan tips extracted
  from the results/scan pages.

- 2026-12-29 review-18 batch (pushed `b125517`): dedupe
  preserves corrected weight/shares; one environmental
  calculation for preview/saved/reward; interactive disposal
  clarification without rescan; scan persistence drops only
  the named missing column and exposes degraded saves;
  false-recyclable both denominators; independent provenance
  checks; immutable provider attempt log; frozen reserve 150
  evaluated once (Gemini exact 0.880, proxy only, gate 12
  still unmet).

- 2026-12-29 Groq 300 resume, night leg (docs record,
  local, unpushed): 218 → 219/300 non-error (220 recorded,
  1 error row, 81 remain), exact 0.831 partial
  (182/219), valid-only 0.875, macro F1 0.851 —
  availability-confounded, not quotable as Groq accuracy.
  Paced 10s, repeated 503s despite 60–180s backoff;
  benchmark cap 120/1000 at last success, not the blocker.
  See `eval/RESULTS.md`.

- 2026-12-29 Groq 300 resume, evening leg (docs record,
  local, unpushed): 215 → 218/300 non-error (218 recorded,
  0 error rows in file, 82 remain), exact 0.830 partial
  (181/218), valid-only 0.874, macro F1 0.852 —
  availability-confounded, not quotable as Groq accuracy.
  Paced 10s, repeated 503s despite 45–60s backoff;
  benchmark cap 122/1000 at last success, not the blocker.
  See `eval/RESULTS.md`.

- 2026-12-29 Groq 300 resume, later leg (docs record,
  local, unpushed): 185 → 215/300 non-error (224 recorded,
  9 error rows, 85 remain), exact 0.799 partial (179/224),
  valid-only 0.877, macro F1 0.836 — availability-
  confounded, not quotable as Groq accuracy. 51 calls
  incl. 1-call smoke, paced 10s (brief 20s trial no
  better), 60–180s backoff, stopped after 5 consecutive
  503s; benchmark cap 145/1000 at last success, not the
  blocker. See `eval/RESULTS.md`.

- 2026-12-29 partials (local, unpushed): Groq resumed
  182 → 185/300 non-error (186 recorded, exact 0.812
  partial, 503-stopped, cap not blocker); disposal reserve
  frozen 150 images (`eval/disposal-reserve/manifest.json`,
  zero overlap, 1 near-duplicate skip, never evaluated —
  proxy only, independent gate still unmet); isolation/
  multi-auth dry-run 107/107 (synthetic substitute, live
  staging unproven); staging photo upload blocked on owner
  decrypt + staging access (prep plan blocked-on-decrypt);
  snapshot second-pass verified by tests (22 passed) +
  live backup counts, live marker fields not read.

- 2026-12-28 rate-limit verification + v1 gate wording
  (docs record): run-once SQL 11 and SQL 12 (migration
  0019) ran in production, the GitHub
  `SUPABASE_SERVICE_ROLE_KEY` secret was replaced with an
  `sb_secret…` key (value not recorded), and Maintenance
  workflow run #7 completed green at `d571411`
  (`docs/maintenance.md`). Independent disposal accuracy
  is now a mandatory v1.0.0 gate: the disposal thresholds
  in `docs/eval/acceptance-thresholds.md` are adopted
  release-gate wording (2026-12-28), no longer merely
  proposed — and unmet, with no independent dataset.
  Still partial/blocked, named: independent disposal
  dataset (none), Groq 218/300 non-error, real verify
  photos (0 labelled rows), fresh untouched dataset
  (none), staging photo-file restore/open (unproven),
  multi-account auth (owner only proven), snapshot
  consistency (sequential export, not point-in-time),
  physical weighings (0), benchmark cap 1000 → 40 (after
  Groq). Code fixes in the current local batch are
  pending push/deploy/verification, not done/live.

- 2026-12-28 Groq 300 resume (docs record): 135 →
  177 non-error (188 recorded, 11 provider 503s preserved,
  123 remain), exact 0.771 partial (145/188),
  valid-only 0.868, macro F1 0.818 — availability-
  confounded, not quotable as Groq accuracy. Stopped after
  5 consecutive 503s despite backoff; benchmark cap
  160/1000 at last success, not the blocker. See
  `eval/RESULTS.md`.

- 2026-12-28 prompt eval + revert: deployed
  `physical-observation-v1` paired-96 exact 0.844 (81/96),
  valid-only 0.880, macro F1 0.867, 0 provider failures —
  below the prior prompt's 0.927 on the same ids (McNemar
  p=0.039). Prompt reverted to prior disposal-guidance
  wording/schema (`disposal-guidance-v1-revert`); review-18
  observation parser/disposal engine kept. See
  `eval/RESULTS.md`.

- 2026-12-27 DR staging auth relink proven (docs record,
  local): staging Google provider enabled (staging callback
  added to the Google client) and staging Auth Site
  URL/redirect URLs fixed from the localhost default to the
  staging Vercel app. Owner signed in with Google on staging
  (new empty auth identity, as expected), ran a guarded
  3-section verified-email relink SQL, and the staging app
  then showed 35 points, 3 scans, 3 projects (2 approved),
  leaderboard 35. Photo files still not restored to the
  staging bucket; guest-history prompt left untouched; other
  users' relink and signed-in isolation unproven. Relink SQL
  file deleted after the run (`docs/disaster-recovery.md`).

- 2026-12-27 DR staging replace-restore (docs record, local):
  read-back proved staging still held demo rows (users 7,
  scans 14, `auth.users` 0) because the 2026-12-26 restore
  chunks were insert-only; earlier docs quoting a checked
  2026-12-26 staging restore were corrected. Owner ran an
  8-chunk replace-restore of a fresh production backup
  (users 4, scans 13, user_actions 22, usage_attempts 7,
  diy_idea_cache 6) into staging; verify leaderboard
  64/35/35 matching production. Auth relink/sign-in and
  app-level history were proven later the same day (entry
  above); photo files still unproven
  (`docs/disaster-recovery.md`). Restore SQL files deleted
  after the run.

- 2026-12-27 review18 items 1/3/4/5/12/15 (local, unpushed
  at writing): disposal routes split into `recycle` / `compost`
  / `general_waste` / `retail_drop_off` /
  `specialist_collection` / `check_local_rules` / `unknown`
  (retired combined compost/general value removed from code,
  labels, predictions, scorer, docs and tests; only migration
  0018 still names it, to migrate stored rows to
  `check_local_rules`). Labels/predictions migrated: compost
  13, retail_drop_off 2 (King County film), specialist 17;
  oracle still 117/117 route + recyclable, 0 false-recyclable.
  `src/lib/disposal.ts` refactored to an ordered rule registry
  with per-assessment `rule_id`, `uncertainties`,
  `preparation_required`, and separate
  `material_recyclability` (inherent, place-independent) vs
  `local_eligibility` vs route; results page shows material /
  local eligibility / route / recycling benefit separately and
  the material CO2e potential no longer appears/disappears
  when the place changes (countable only on a recycling
  route). Condition/uncertainty validation across branches
  (aerosol negation/pressurised, lid size numeric/missing/
  contradictory, pizza food-left/unknown condition, lid-on
  glass/carton preparation, scrap/rigid size missing, wrong
  material, uncertain specialist) and negation/ambiguous-name
  handling ("not a battery", "glass-look", "not compostable").
  Disposal reliability thresholds + checker
  (`eval/check-disposal-thresholds.mjs`, oracle regression bar
  met; independent human-labelled set does not exist yet, so
  no reliability claim — thresholds adopted 2026-12-28 as a
  mandatory v1 gate, unmet; see entry above). Migration 0018 must run for stored
  disposal to persist under the new taxonomy on a DB that ran
  the original 0016 (inserts fall back safely until then).

- 2026-12-27 review18 items 2/6/9/10/11/16 (local, unpushed
  at writing): vision prompt `physical-observation-v1` asks
  only for physical facts (primary/secondary materials, item,
  construction, condition, separability) — no "trash"/
  "recyclable" answer, laminated items named physically;
  disposal derived by the engine, benchmark "trash" via the
  explicit `benchmarkMaterialForObservation` mapping. New
  prompt not yet measured; all recorded numbers predate it.
  E2e disposal photo harness (`eval/disposal-photo-e2e.mjs`)
  run on online sets against coarse-label proxy gold
  (TrashNet held-out route exact 0.640, false-recyclable 0;
  not independent disposal accuracy, not household) with
  protocol in `docs/eval/disposal-photo-protocol.md`.
  Partial scorers report completed + all-expected accuracy
  (missing counted). Disposal output schema-validated (route
  enum, recyclable boolean/null) in app and scorers.
  Threshold checker recomputes metrics/hashes from prediction
  files; `--release-cert` requires a deployed commit and a
  prompt version matching the shipped prompt. Benchmark docs
  synced (RealWaste 0.833, paired-96 0.927, Garbage v2 0.767
  in summary; Groq still partial, last reconciled 137
  recorded / 135 non-error, exact 0.803).

- 2026-12-27 review18 items 8/13/14/17/18 feasible parts
  (local, unpushed at writing): backup export carries per-table
  + overall SHA-256 checksums (canonical JSON) and an
  export_window; validator recomputes checksums, checks
  extra-table orphans and cross-user action/checklist
  mismatches, warns (not blocks) on duplicate normalized
  emails; sequential-export snapshot limit documented with
  PITR/pg_dump guidance. Synthetic offline restore + auth
  relink rehearsal (`scripts/restore-rehearsal-synthetic.mjs`)
  — live scratch restore/sign-in/RLS still unproven. Verify
  classifier: approval requires visible+matched code and
  finite confidences (synthetic fraud verdicts only; real
  photos pending). Online weights CSV/doc/code sync verified
  by test (still not measured; physical weighings blocked).
  Benchmark cap restore steps prepared in
  `docs/benchmark-cap-restore.md`, gated on Groq 300
  completion; production env untouched.

- 2026-12-27 eval/backup hardening (local, unpushed at
  writing): benchmark scorers (`eval/score.mjs`,
  `eval/disposal-eval.mjs`) reject missing/duplicate/unknown
  prediction rows by default (`--allow-partial` only for a run
  in progress, flagged partial); threshold checker validates
  artifact consistency and full provenance (prompt version,
  file SHA-256s, completeness) before evaluating proposed
  gates; paired prompt-version comparison
  (`eval/compare-prompt-versions.mjs`, exact McNemar —
  pre-disposal vs disposal prompt 0.913 → 0.887, discordant
  15 vs 7, p = 0.134, not significant); run records require
  `--prompt-version <version|null>`; backup export paginated
  with exact count verified per page across all 7 user tables
  (no silent PostgREST truncation), validators cover the extra
  tables and flag unknown ones. Benchmark numbers synced:
  Groq 142 recorded / 135 non-error exact 0.803 partial,
  Gemini disposal 0.887, Garbage v2 indoor 0.767, disposal
  route 0.581 → 1.000 oracle-material (consistency check).

- 2026-12-27 review-24 fixes (local, unpushed at writing):
  stale recyclability score after condition correction fixed
  (recomputed research score); failed correction persistence
  returns 503 `correctionSaved:false`; order-independent
  primary material + dominant-share composition assumption
  (85/15 etc., not measured); points price unverified
  corrected weight at most at the assumed range high;
  threshold checker requires a complete metrics artifact
  (no hardcoded results, all gates incl. per-class/latency/
  provenance); leaderboard privacy fails closed without
  migration 0017 RPC; backup includes project_checklists,
  user_supplies, diy_idea_cache (auth identities still not
  exportable); DB validator accepts an explicit scratch
  host for DR drills; `/api/version` exposes deployed commit
  for eval provenance; disposal-eval scorer plus 117-case rule-derived gold set
  recorded (`eval/disposal/`, oracle-material route exact
  0.581, not photo accuracy); Groq reconciled
  142 recorded / 135 non-error, exact 0.803 partial.
  Gemini disposal-prompt 300 complete: exact 0.887 (266/300).
  Still blocked: Groq finish (503s), cap restore after Groq,
  real verify photos, physical weighings, household photos,
  live staging saved-scan/concurrency, maintenance first run
  (0 runs at check), webhook alert (email proven).

- 2026-12-26/27: migrations through 0017 run in production;
  staging restore completed (counts/leaderboard 64/35/35,
  anonymous RLS 2/2, guest A/B isolation passed, saved-scan
  live check pending) and a fresh photos backup
  decrypt-verified; maintenance workflow uploaded
  (`f0521e5`, 5 GitHub secrets added by the owner) and alert
  delivery re-proven after the Resend key rotation;
  Garbage Dataset v2 indoor-filtered Gemini benchmark exact
  0.767 (184/240); online-sourced weights check plus
  material-aware weights (`469485d`, still assumed, not
  measured); benchmark sidecar run records
  (`scripts/eval-run-record.mjs`). Groq 300 still in
  progress (142 recorded / 135 non-error, exact 0.803
  partial) and the benchmark cap is still
  1000 pending its completion, then restore to 40/day.

- Leaderboard privacy: opt-out, rename, avatar change, and
  account deletion now invalidate the cached board and every
  cache hit is revalidated against the users table, so a
  privacy change shows on the next board read instead of at
  cache TTL; the shared-cache (`s-maxage`) header is gone.
  Duplicate-photo check is an indexed lookup (migration
  0012: generated dHash-band/SHA-256 columns + indexes, with
  a trigger backstop so concurrent near-duplicate awards
  answer 409; full-scan fallback until it runs).
  Operational alerts extended beyond route failures:
  per-provider failures, slow-call latency, hourly estimated
  cost vs an owner-set budget, and missing-migration alerts
  (thresholds in `src/lib/alert-rules.ts`, env-tunable).
  WebP verification stays fail-closed for points (no WebP
  decoder in declared dependencies; documented in
  `docs/limitations.md`).
- Benchmark scoring correction: empty/unknown answers are no
  longer scored as trash, and provider failures, uncertain,
  missing-material, and missing rows are counted separately
  (duplicate id+provider rows keep last; macro F1 includes
  zero classes; exact match carries a Wilson 95% interval;
  material confusion matrix added). Corrected Gemini 300
  TrashNet result: exact match 0.777 (233/300; valid-only
  0.823), macro F1 0.737, trash recall 0.00 — superseding the
  first scoring (0.797 / 0.767). The temporary 340/day
  benchmark cap was restored to the default 40/day after the
  run. Vision prompts now offer "trash" as a positive
  non-recyclable answer distinct from "unknown", with
  contaminated/mixed-material detection (shared prompt in
  `src/lib/vision/material-prompt.ts`); that prompt change is
  unmeasured until a held-out run. See `eval/RESULTS.md`.

### 1.0.0 — DRAFT, NOT RELEASED

Prepared 2026-12-24. `package.json` stays `0.2.0` and no
`v1.0.0` tag exists until the blockers in
`docs/release-notes-v1.0.0.md` are cleared: the 300-fixture
TrashNet Gemini run is done and corrected (exact 0.777, macro
F1 0.737, trash recall 0.00), the fixed prompt measured
held-out at exact 0.913 and Garbage v2 indoor at 0.767, Groq
300 is still in progress (218/300 non-error, 218 recorded,
exact 0.830 partial, no completed run
or quotable comparison), independent disposal accuracy is a
mandatory gate with adopted thresholds and no independent
dataset (unmet), and verification thresholds are still
calibrated on synthetic cases only, with no real labelled
completed-project photos. Draft notes and the full blockers
checklist: `docs/release-notes-v1.0.0.md`. When released, this
section becomes `## 1.0.0 — <date>` with the measured numbers
filled in; do not date or quote it before then.

## 0.2.0 — 2026-12-24

Minor release (pre-1.0): a large feature and hardening batch
since 0.1.0 with no breaking API or data changes — new
capabilities, not a patch, and not yet 1.0 while staging
isolation, labelled evaluation, and a real restore drill are
still being proven. See `docs/release-tagging.md`.

- Landing: sample text no longer shows literal `\u2014` escapes,
  the sample recyclability score uses the same 0–100% scale as
  results/history, and the guest/Google buttons open the matching
  login mode (`/login?mode=guest` / `?mode=google`).
- Keyboard/accessibility: arrow/Home/End keys on landing and
  results tabs (roving tabindex), visible focus ring, reduced
  motion honoured, recyclability bar exposed as a meter.
- DIY safety warnings (text) on the results selection and the
  project page, matched to the idea's actual hazards.
- Recycle tab: contamination and mixed-material guidance, plus
  King County and Portland rule panels curated from the official
  guides (source + checked date shown, name match only).
- Tests/ops: e2e for mocked results, barcode failure, login
  modes, keyboard tabs, and a11y basics; lint added to CI;
  coverage snapshot published to `docs/coverage.md`;
  `supabase/migrations/` consolidates all SQL with a drift-check
  script; cache-hit and provider-cost fields in AI metrics;
  uptime, backup-restore (dry), load-test (dry), and limitations
  docs (`docs/ops-monitoring.md`, `docs/limitations.md`).

- Landing page: the example scan is now three switchable samples
  (bottle, cardboard box, aluminium can). Still static examples —
  no AI is run.
- Dashboard: weekly and monthly activity, badges, what is left of
  today's allowances, CSV/JSON export of your history, and a
  leaderboard opt-out toggle, stored server-side
  (`users.leaderboard_opt_out` via `PATCH /api/profile`) and
  honoured by every leaderboard path, not just this browser.
- Results: correct the estimated weight and material split on the
  Impact tab and see the saving recomputed. Preview only — the
  saved scan and its points do not change.
- Verify: add up to three extra photos for feedback-only checks,
  run one at a time. They never earn points and do not change the
  main photo flow.
- CodeQL scanning and Dependabot updates on GitHub, plus a local
  coverage report (`node scripts/coverage.mjs`).
- Staging now has its own Supabase project
  (`ppdtwqmpnrvstnksmdkb`), separate from production; staging
  checks are guarded to that project (see
  `docs/staging-isolation.md`).
- DB integration checks (`npm run test:db`,
  `tests/db-integration.mjs`): mock mode by default, live mode
  read-only and refused for any host but the staging project.
- Demo video recorded following `docs/demo-video-script.md`
  (the README GIF remains a screenshot slideshow, not the video).
- Backup-restore dry run and a local load run recorded in
  `docs/ops-monitoring.md` (2026-12-24).

## 2026-12-23

- CI workflow on GitHub (typecheck, tests, build, e2e), tests run
  through `tsx` so they work on Node 20.
- Demo GIF added to the README.
- Factor-based DIY points from published emission factors,
  barcode scanning, local recycling guidance, e2e tests, and an
  evaluation scaffold.
- Emission-factor ranges with a methodology note, signed-out
  landing page with a labelled sample, inconclusive verification
  outcomes, row-level-security fixes, and prompt-injection guards
  on AI inputs.
- Leaderboard top 20 computed in the database with a fallback,
  with deterministic tie-breaking.

## Earlier

- Dashboard score, history thumbnails, and preserved chosen
  projects fixed; missing photos skipped in History and Dashboard.
- Custom domain: the app is served at
  [ecovate.sumitkc74.com.np](https://ecovate.sumitkc74.com.np/).
- Accessibility: main landmark and heading order.
