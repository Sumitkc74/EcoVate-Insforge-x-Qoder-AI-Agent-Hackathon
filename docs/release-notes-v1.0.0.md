# EcoVate 1.0.0 — release notes (DRAFT, NOT RELEASED)

> **Status: not released.** `package.json` remains `0.2.0`, no
> `v1.0.0` tag exists, and nothing in this file may be quoted as
> a 1.0.0 announcement until every gate below is met and the
> owner explicitly approves the bump, tag, and push.
> Prepared 2026-12-24 as readiness prep; gates updated
> 2026-12-28 (rate-limit SQL 11+12 run in production,
> GitHub secret replaced with an `sb_secret…` key,
> Maintenance run #7 green at `d571411`; independent
> disposal accuracy adopted as a mandatory v1 gate and
> unmet; Groq 227/300 non-error, benchmark cap still 1000;
> staging photo-file restore/open and multi-account auth
> still unproven). Code fixes in the current local batch
> are pending push/deploy/verification and are not counted
> as done or live in this file.

## Measurable release gates

Each gate has a criterion that can be checked from evidence,
not from effort. "Met" means the evidence exists and is
cited; anything else is not met, however close it feels.
Where a numeric pass mark would be a judgement call, the
gate is *measured and reported* and the pass mark is flagged
as an owner decision — this document does not invent one.

| # | Gate | Measurable criterion | Evidence | Status 2026-12-28 |
| --- | --- | --- | --- | --- |
| 1 | Material accuracy measured on held-out images | 300/300 attempted on fixtures disjoint from any tuning set; exact + Wilson 95% CI, per-class P/R/F1, confusion, availability and latency reported separately in `eval/RESULTS.md` | Held-out run 2026-12-25: exact 0.913 (274/300, CI 0.876–0.940), macro F1 0.928, trash P/R/F1 0.836/0.920/0.876, `gemini-3.5-flash-lite`; second dataset 2026-12-26: Garbage Dataset v2 indoor-filtered exact 0.767 (184/240); disposal-prompt re-run on the same held-out fixtures exact 0.887 (266/300, paired McNemar p = 0.134 vs 0.913 — not a proven regression, and not a fresh held-out verdict); disposal routes 117 oracle-material cases route exact 0.581 before / 1.000 after jurisdiction-aware routing (consistency check, not photo accuracy) | **Met** (measurement gate; no accuracy pass mark has been set — owner decision if one is wanted) |
| 2 | Fallback provider measured | Groq completes 300/300 attempted rows on the same fixtures; provider failures counted separately from accuracy; no provider comparison quoted before then | Reconciled 2026-12-30: 227/300 non-error (228 rows recorded, 73 remain), exact 0.833 partial (189/227) (availability-confounded) — no completed run, nothing quotable yet | **Not met** — finish the 300, then score |
| 3 | Benchmark cap restored | `BENCHMARK_DAILY_CAP` removed from Vercel Production (default 40/day) and redeployed after any benchmark run | Still raised to 1000 on 2026-12-27 while the Groq and Gemini disposal runs finish; restore to 40 only after completion | **Not met** |
| 4 | Verification error rates measured on real photos | Reporting set collected per `docs/verify-real-photo-protocol.md` (≥50 legit, ≥65 illegit verdict rows across the named scenarios, plus duplicate-check attempts); FAR / legit-not-approved / inconclusive reported with counts, Wilson CIs, scenario mix, provider/model, dataset version; `APPROVAL_CONFIDENCE` confirmed or changed with that evidence recorded | 0 real labelled rows; `eval/verify/` is a 600-case synthetic scaffold that must not be used to pick or justify the threshold | **Not met** — needs staged real attempts with consenting participants |
| 5 | Environmental claims match evidence | Either assumed weights validated (n ≥ 30 measured items per packaging type, `docs/weights-validation.md`) or every doc/UI surface keeps calling weights assumed and figures estimates with ranges (`docs/environmental-methodology.md` uncertainty budget) | Weights still unvalidated (0 physical weighings — blocked); online-sourced weights check (`docs/weights-online-sourced-check.md`, not measured data) and material-aware weights shipped in `469485d`; methodology, limitations and UI labelling state assumed/estimated | **Met via the labelling route** — re-check at release; do not upgrade wording without the data |
| 6 | Regional guidance sourced and dated | Every city panel shows publisher, source link and checked date; general guidance labelled not-checked-for-your-city; sources re-checked within 90 days before release (or on guide-edition change) and dates updated | Seattle 2026-12-23, King County + Portland 2026-12-24; labelling audit in `docs/location-guidance-plan.md` (2026-12-25, incl. Portland-Maine matching fix) | **Met now**; the 90-day re-check is due again if release slips past 2027-03-24 |
| 7 | Staging isolation proven live | Green live staging-isolation run (`tests/cross-account-isolation.mjs` against the staging Supabase project `ppdtwqmpnrvstnksmdkb`) on the release commit, result and date recorded | Anonymous RLS 2/2 and guest A/B isolation passed against staging (2026-12-26, but against demo data — the insert-only restore chunks had left demo rows in place, proven 2026-12-27); staging now holds a verified replace-restore of production rows (2026-12-27, leaderboard 64/35/35) and the owner signed in on staging after a guarded auth relink (35 points, 3 scans, 3 projects shown in-app), but multi-account auth is unproven (isolation has not been re-run against restored data, other users have not been relinked/signed in), the saved-scan photo-open live check is still pending, and there is no green run on a release commit | **Not met** (partial evidence; pending items named) |
| 8 | Backup restore proven | A real weekly backup restored into a scratch Supabase project, dated in `docs/ops-monitoring.md`, with row/photo counts checked | Staging replace-restore of a fresh production backup done by the owner 2026-12-27 (users 4, scans 13, user_actions 22, usage_attempts 7, diy_idea_cache 6; verify chunk leaderboard 64/35/35 matching production; demo rows wiped — the 2026-12-26 insert-only chunks had not removed them); owner auth relink/sign-in proven later 2026-12-27 (staging Google provider enabled, Auth Site URL/redirect fixed from localhost default, fresh sign-in created an empty identity, guarded verified-email relink SQL run by owner, app then showed 35 points, 3 scans, 3 projects (2 approved), leaderboard 35); photo-file restore/open still unproven (no files in staging bucket, no restored photo opened through the app), so the row/photo-count criterion is not fully met; the JSON export is sequential across tables, not a point-in-time snapshot, so snapshot consistency is not guaranteed by it (`docs/backup-restore.md`); fresh photos backup 2026-12-26 decrypt-verified by the owner; saved-scan photo-open live check, multi-account auth (other users' relink and signed-in isolation), and snapshot-consistent backup proof still pending. Paginated count-verified backup export (all 7 user tables, exact count per page) is built locally 2026-12-27, unpushed/undeployed — it is not live evidence until pushed, deployed, and a fresh backup taken with it | **Not met** (partial evidence; pending items named) |
| 9 | CI green on the release commit | Typecheck, tests, build, e2e, lint and CodeQL all green on the exact commit to be tagged; commit hash recorded here | No release commit exists yet | **Not met** (by construction until release) |
| 10 | Limitations honest at release | `docs/limitations.md` quotes no number beyond gates 1–6 evidence; README/CHANGELOG numbers match `eval/RESULTS.md` corrected figures | Limitations updated through 2026-12-28 (held-out 0.913, disposal-prompt 0.887, Garbage v2 indoor 0.767, disposal route 0.581 → 1.000 oracle-material consistency, Groq 228 recorded / 227 non-error exact 0.833 partial, RealWaste external 60 exact 0.833) | **Met now**; re-check on the release commit |
| 11 | Owner approval | Owner explicitly approves: bump `package.json` to `1.0.0`, date the CHANGELOG section, tag `v1.0.0`, push (see `docs/release-tagging.md`) | Not requested yet | **Not met** |
| 12 | Independent disposal accuracy (mandatory) | Adopted 2026-12-28 thresholds in `docs/eval/acceptance-thresholds.md` met on an independent human-labelled disposal dataset (≥200 items, ≥20 support per definitive route, ≥3 jurisdictions; route exact ≥ 0.90, Wilson lower ≥ 0.85, recyclable exact ≥ 0.95, false-recyclable = 0, specialist recall ≥ 0.95, per-route recall ≥ 0.85, abstention ≤ 0.15). Oracle/proxy results do not count | No independent dataset exists; oracle 117/117 is a consistency check and the photo e2e route exact 0.640 is a coarse-label proxy — neither is independent disposal accuracy. No fresh untouched dataset for the shipped prompt either | **Not met** — mandatory gate; adoption is the wording, not evidence |

Summary: gates 1, 5, 6, 10 met (6 and 10 need a re-check at
release time); gates 2, 3, 4, 7, 8, 9, 11, 12 not met.

Partial / blocked, named (2026-12-28):

- **Independent disposal dataset** — does not exist; the
  adopted mandatory gate 12 is unmet (oracle/proxy only).
- **Groq** — 227/300 non-error (228 recorded, 73 remain);
  no completed run, no quotable comparison.
- **Real verify photos** — 0 real labelled rows; error
  rates unknown, threshold uncalibrated on real data.
- **Fresh dataset** — none collected; held-out fixtures
  have been reused for prompt re-runs, so no fresh
  untouched verdict for the shipped prompt.
- **Staging photo files** — restore into the staging
  bucket and opening a restored photo through the app are
  both unproven.
- **Multi-account auth** — only the owner relink/sign-in
  on staging is proven; other users' relink and signed-in
  cross-account isolation on restored data are unproven.
- **Snapshot consistency** — the JSON backup export is
  sequential, not point-in-time; no snapshot-consistent
  backup/restore proof yet.
- **Physical weighings** — 0; weights remain assumed
  (gate 5 met only via labelling).
- **Benchmark cap** — still 1000; restore 1000 → 40 after
  the Groq run finishes, then redeploy and verify.

None of these can be closed by documentation. Code fixes
in the current local batch are pending and are not counted
above as done or live.

## What changed since the first draft (2026-12-24)

- The trash/unknown prompt fix is now measured: held-out 300
  exact 0.913, trash recall 0.920 — versus the old-prompt
  development-sample 300 at exact 0.777, trash recall 0.00
  (trash was never predicted; the prompt had no trash
  option). The two numbers are not a clean before/after
  (prompt and image set both changed); see `eval/RESULTS.md`.
- Groq moved from 3/20 answered (smoke) through a 57/300
  quota stop 2026-12-25 to 220 recorded / 219 non-error,
  exact 0.831 partial, still in progress 2026-12-29. Still no
  completed run and no quotable provider comparison. Since
  Groq is the fallback when Gemini quota is out, 1.0.0
  should not ship while the fallback is unmeasured.
- The benchmark cap was restored to the default 40/day on
  2026-12-25 (env var deleted, redeployed), then raised to
  1000 again for the 2026-12-26/27 Groq/Gemini runs; it is
  still 1000 and must be restored to 40 after they finish.

## What changed 2026-12-26/27

- Migrations through `0017` are run in production (owner ran
  SQL 9); see `docs/migration-verification.md`.
- Staging restore corrected and completed 2026-12-27: the
  2026-12-26 chunks were insert-only and left demo rows in
  place (read-back: users 7, scans 14, demo names,
  `auth.users` 0). The owner then ran an 8-chunk
  replace-restore of a fresh production backup into staging;
  verify chunk leaderboard 64/35/35, matching production.
  Anonymous RLS 2/2 and guest A/B isolation passed earlier
  against staging demo data, not restored data. Later
  2026-12-27 the owner enabled staging Google sign-in, fixed
  the staging Auth Site URL/redirect URLs (localhost
  default), signed in to a new empty identity, and ran a
  guarded verified-email relink; the staging app then showed
  35 points, 3 scans, 3 projects (2 approved). Saved-scan
  photo-open live check, photo-file restore, other users'
  relink, and signed-in isolation still pending. Fresh photos backup 2026-12-26
  decrypt-verified by the owner.
- Maintenance workflow uploaded (`f0521e5`) with 5 GitHub
  secrets added by the owner; alert delivery re-proven
  2026-12-27 after the Resend key rotation (one token-gated
  test POST: HTTP 200, `sent:true`, email configured, no
  webhook configured).
- Second benchmark dataset: Garbage Dataset v2
  indoor-filtered 240, Gemini exact 0.767 (184/240) —
  weaker than TrashNet held-out, as expected on different
  images/labels (`eval/RESULTS.md`).
- Weights: online-sourced check recorded (not measured
  data) and material-aware weights shipped in `469485d`;
  physical weighings still blocked, weights remain assumed.
- Sidecar run records: `scripts/eval-run-record.mjs` now
  writes `<predictions>.run.json` (deployed commit 40-hex
  or explicit null, fixtures/predictions SHA-256, cap,
  date); retroactive null-commit sidecars exist for the
  three completed Gemini runs
  (`docs/benchmark-reproducibility.md`).

## What changed 2026-12-28

- Rate-limit verification evidence (production): run-once
  SQL 11 and SQL 12 (migration 0019 service-role grants)
  were run in production, the GitHub
  `SUPABASE_SERVICE_ROLE_KEY` secret was replaced with an
  `sb_secret…` key (value not recorded), and Maintenance
  workflow run #7 completed green at `d571411`
  (`docs/maintenance.md`). This closes the production
  rate-limit verification item; it is not a v1 gate by
  itself and does not prove the manual `--apply` path.
- Independent disposal accuracy became a mandatory v1.0.0
  gate (gate 12): the disposal thresholds in
  `docs/eval/acceptance-thresholds.md` are adopted release
  gate wording as of 2026-12-28, no longer merely proposed
  — and unmet, because no independent dataset exists.
- Groq reconciled at 227/300 non-error (2026-12-30 leg);
  benchmark cap
  still 1000 pending completion, then restore to 40.
- Other code fixes in the current local batch are pending
  push/deploy/verification; nothing in this section claims
  them as done or live.

## Draft release notes (fill in bracketed numbers at release)

EcoVate 1.0.0 — first stable release.

- Scan a packaging photo for material identification,
  recyclability score, and carbon-saving estimate with ranges
  and a published methodology (`docs/environmental-methodology.md`).
  Coarse-material accuracy on held-out TrashNet images:
  n=300, exact 0.913 (274/300, Wilson 95% CI 0.876–0.940;
  valid-only 0.942), macro F1 0.928, trash P/R/F1
  0.836/0.920/0.876, `gemini-3.5-flash-lite`, 2026-12-25
  (`eval/RESULTS.md`) — coarse material only, no
  packaging-type or weight claim.
- DIY reuse ideas with safety warnings, and photo verification
  with an inconclusive band that earns no points rather than
  guessing. Verification error rates on real labelled photos:
  [false-accept …, legit-not-approved …, n=…, dataset
  version …].
- Recycle guidance: Seattle, King County, and Portland panels
  curated from official guides with source and checked date;
  general guidance elsewhere, labelled as not checked against
  the user's city.
- Dashboard with activity, badges, allowances, CSV/JSON
  export, and server-side leaderboard opt-out; leaderboard
  top 20 computed in the database.
- Guest and Google sign-in, daily AI caps, Gemini with Groq
  fallback [Groq benchmark: n=300 attempted, exact …,
  provider failures …, date …]. Independent disposal
  accuracy on a human-labelled set: [route exact …,
  false-recyclable …, n=…, jurisdictions …, date …] —
  mandatory gate 12, currently unmet (no dataset).
- Known limits are stated in `docs/limitations.md`; read them
  before quoting any number from this release.
