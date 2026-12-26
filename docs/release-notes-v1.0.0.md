# EcoVate 1.0.0 — release notes (DRAFT, NOT RELEASED)

> **Status: not released.** `package.json` remains `0.2.0`, no
> `v1.0.0` tag exists, and nothing in this file may be quoted as
> a 1.0.0 announcement until every gate below is met and the
> owner explicitly approves the bump, tag, and push.
> Prepared 2026-12-24 as readiness prep; gates updated
> 2026-12-25 after the Gemini held-out 300 and the partial
> Groq attempt.

## Measurable release gates

Each gate has a criterion that can be checked from evidence,
not from effort. "Met" means the evidence exists and is
cited; anything else is not met, however close it feels.
Where a numeric pass mark would be a judgement call, the
gate is *measured and reported* and the pass mark is flagged
as an owner decision — this document does not invent one.

| # | Gate | Measurable criterion | Evidence | Status 2026-12-25 |
| --- | --- | --- | --- | --- |
| 1 | Material accuracy measured on held-out images | 300/300 attempted on fixtures disjoint from any tuning set; exact + Wilson 95% CI, per-class P/R/F1, confusion, availability and latency reported separately in `eval/RESULTS.md` | Held-out run 2026-12-25: exact 0.913 (274/300, CI 0.876–0.940), macro F1 0.928, trash P/R/F1 0.836/0.920/0.876, `gemini-3.5-flash-lite` | **Met** (measurement gate; no accuracy pass mark has been set — owner decision if one is wanted) |
| 2 | Fallback provider measured | Groq completes 300/300 attempted rows on the same fixtures; provider failures counted separately from accuracy; no provider comparison quoted before then | 57/300 attempted (52 non-error), stopped on quota 2026-12-25 (`eval/RESULTS.md`) | **Not met** — resume on a quota-clear day |
| 3 | Benchmark cap restored | `BENCHMARK_DAILY_CAP` removed from Vercel Production (default 40/day) and redeployed after any benchmark run | Cap was 1000 after the 2026-12-25 runs; restore pending | **Not met** — owner action in Vercel |
| 4 | Verification error rates measured on real photos | Reporting set collected per `docs/verify-real-photo-protocol.md` (≥50 legit, ≥65 illegit verdict rows across the named scenarios, plus duplicate-check attempts); FAR / legit-not-approved / inconclusive reported with counts, Wilson CIs, scenario mix, provider/model, dataset version; `APPROVAL_CONFIDENCE` confirmed or changed with that evidence recorded | 0 real labelled rows; `eval/verify/` is a 600-case synthetic scaffold that must not be used to pick or justify the threshold | **Not met** — needs staged real attempts with consenting participants |
| 5 | Environmental claims match evidence | Either assumed weights validated (n ≥ 30 measured items per packaging type, `docs/weights-validation.md`) or every doc/UI surface keeps calling weights assumed and figures estimates with ranges (`docs/environmental-methodology.md` uncertainty budget) | Weights unvalidated (0 measured); methodology, limitations and UI labelling state assumed/estimated | **Met via the labelling route** — re-check at release; do not upgrade wording without the data |
| 6 | Regional guidance sourced and dated | Every city panel shows publisher, source link and checked date; general guidance labelled not-checked-for-your-city; sources re-checked within 90 days before release (or on guide-edition change) and dates updated | Seattle 2026-12-23, King County + Portland 2026-12-24; labelling audit in `docs/location-guidance-plan.md` (2026-12-25, incl. Portland-Maine matching fix) | **Met now**; the 90-day re-check is due again if release slips past 2027-03-24 |
| 7 | Staging isolation proven live | Green live staging-isolation run (`tests/cross-account-isolation.mjs` against the staging Supabase project `ppdtwqmpnrvstnksmdkb`) on the release commit, result and date recorded | Guard code and staging project exist; no green live run on a release commit is recorded in `docs/staging-isolation.md` | **Not met** (not evidenced) |
| 8 | Backup restore proven | A real weekly backup restored into a scratch Supabase project, dated in `docs/ops-monitoring.md`, with row/photo counts checked | Dry-run and isolated-simulation scripts exist; `docs/ops-monitoring.md` states a real restore is still needed | **Not met** |
| 9 | CI green on the release commit | Typecheck, tests, build, e2e, lint and CodeQL all green on the exact commit to be tagged; commit hash recorded here | No release commit exists yet | **Not met** (by construction until release) |
| 10 | Limitations honest at release | `docs/limitations.md` quotes no number beyond gates 1–6 evidence; README/CHANGELOG numbers match `eval/RESULTS.md` corrected figures | Limitations updated with held-out/partial status 2026-12-25 | **Met now**; re-check on the release commit |
| 11 | Owner approval | Owner explicitly approves: bump `package.json` to `1.0.0`, date the CHANGELOG section, tag `v1.0.0`, push (see `docs/release-tagging.md`) | Not requested yet | **Not met** |

Summary: gates 1, 5, 6, 10 met (6 and 10 need a re-check at
release time); gates 2, 3, 4, 7, 8, 9, 11 not met. The
blocking work is Groq completion + cap restore (quota/owner),
real verify photos (participants), and the live
staging/restore drills — none of which can be closed by
documentation.

## What changed since the first draft (2026-12-24)

- The trash/unknown prompt fix is now measured: held-out 300
  exact 0.913, trash recall 0.920 — versus the old-prompt
  development-sample 300 at exact 0.777, trash recall 0.00
  (trash was never predicted; the prompt had no trash
  option). The two numbers are not a clean before/after
  (prompt and image set both changed); see `eval/RESULTS.md`.
- Groq moved from 3/20 answered (smoke) to a partial 57/300
  attempted, stopped on quota. Still no completed run and no
  quotable provider comparison. Since Groq is the fallback
  when Gemini quota is out, 1.0.0 should not ship while the
  fallback is unmeasured.
- The benchmark cap ended the Dec 25 runs at 1000, not the
  default 40 — restore is now its own gate (gate 3) so it
  cannot be forgotten behind the benchmark results.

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
  provider failures …, date …].
- Known limits are stated in `docs/limitations.md`; read them
  before quoting any number from this release.
