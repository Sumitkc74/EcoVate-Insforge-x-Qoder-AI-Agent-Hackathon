# Benchmark reproducibility

How an EcoVate benchmark number is recorded so someone
else — or EcoVate in six months — can tell exactly what
was run, re-score it, and judge how much to trust it.
Applies to the TrashNet runs in `eval/RESULTS.md`, future
household-dataset runs
(`docs/household-waste-dataset-plan.md`), and verification
runs (`docs/verify-real-photo-protocol.md`).

## The run record

Every published number gets a record with:

- **Date and timezone** the calls were made.
- **Model and provider** exactly as returned per row
  (`provider`/`model` fields in the predictions file), not
  as intended. The 2026-12-24/25 Gemini 300 run is the
  cautionary example: 296 of 300 rows carry the model tag
  and 4 untagged rows were scored as empty — that belongs
  in the record, and it is in `eval/RESULTS.md`.
- **Code commit**: `git rev-parse HEAD` of the deployed
  app for deployed runs (`POST /api/benchmark/material`),
  or of the local tree for `scripts/provider-compare.mjs`
  runs. A model name without a commit does not identify
  the prompt, and the prompt is half the system.
- **Fixtures**: file, row count, sample seed and per-class
  count, plus the manifest (`eval/trashnet-manifest.json`)
  that regenerates them. Fixtures and images are
  gitignored; the manifest is the committed provenance.
- **Predictions**: file name, row count, and a SHA-256 of
  the file recorded in the results doc. Predictions are
  gitignored (`/eval/predictions*.jsonl`), so without the
  hash a later reader cannot confirm the file they hold is
  the file that produced the published score. Failed calls
  stay in the file as empty predictions with their error —
  a provider failure is a result, not a row to delete.
- **Scoring command** verbatim, e.g.
  `node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-gemini-300.jsonl`.
- **Conditions**: benchmark cap in force (default 40/day;
  any temporary raise and its restoration), pacing, and
  anything that interrupted the run.

## Confusion matrix

`eval/score.mjs` already emits a `confusion` map
(`"gold -> predicted"` counts) per provider bucket.
Publish it, or at least its largest off-diagonal cells,
with every headline number: the Gemini 300 result
(trash recall 0.12, plastic over-predicted 83 vs 50) is
only interpretable from the confusion structure, and
per-class precision/recall alone hides where the errors
go. Quote counts, not just rates, so the matrix can be
rebuilt.

## Uncertainty (confidence intervals)

Not yet computed by the scorer — until it is, add them by
hand in the results doc and say how:

- **Exact-match / recall / FAR-style proportions**: Wilson
  score interval at 95%. It behaves at small n and near
  0/1, where the normal approximation does not. Example of
  why it matters: 18/20 (0.90) has a Wilson interval of
  roughly 0.70–0.97, which is why the n=20 smoke numbers
  were superseded rather than quoted.
- **Macro F1 and other compound metrics**: bootstrap over
  fixture rows (resample rows with replacement, re-score,
  report the 2.5–97.5 percentile band), seeded so the
  interval itself is reproducible.
- Never compare two providers or two thresholds on point
  estimates whose intervals overlap heavily and call one
  better. State n beside every number, always.

Adding Wilson intervals and the bootstrap to
`eval/score.mjs` output is the natural follow-up; it is a
code change and is not claimed as done here.

## Resumable runs — current state and required behaviour

**Current state (checked 2026-12-25): runs are not
resumable.** `scripts/run-deployed-benchmark.mjs` and
`scripts/provider-compare.mjs` hold rows in memory and
write the predictions file at the end of each provider's
loop, overwriting any previous file. A crash, a 429 cap
stop, or a quota outage mid-run means re-running from the
first fixture and re-spending quota on rows already
answered — or, worse, quietly scoring a partial file as
if it were the planned sample. `--limit` selects a
stratified prefix; there is no offset, so chunked runs
cannot tile the fixture set either.

Required behaviour before the next large run (spec for the
code change, not yet implemented):

1. Append each prediction row to the output JSONL as soon
   as it returns (flush per row), so an interruption loses
   at most the in-flight call.
2. On start, if the output file exists, load completed
   fixture ids and skip them; refuse to mix rows from a
   different provider/model/fixtures file into one output
   (check the recorded fields, fail loudly on mismatch).
3. A `--fresh` flag to deliberately start over, which
   archives the old file rather than deleting it.
4. On a 429/cap stop, print exactly how many rows are
   complete, how many remain, and the command to resume.
5. The final score is computed over the union file, and
   the run record notes every interruption and resume —
   a benchmark assembled across two days may span a model
   or deployment change, and that must be visible, with
   per-row dates available to check.

Until that lands, keep runs within one day's cap, or raise
the cap deliberately for one sitting (as the 300 run did)
and record it — do not hand-merge partial prediction files
without recording that that is what happened.


## Deployed commit and sidecar run records (2026-12-27)

Implemented: `scripts/eval-run-record.mjs` writes a sidecar
`<predictions>.run.json` beside the predictions file (e.g.
`eval/predictions-gemini-heldout.jsonl.run.json`) with the
deployed commit (40-hex, operator-supplied, never guessed —
or the explicit word `null`), prompt version (a version string
or explicit `null` for a past run — never invented), fixtures
and predictions SHA-256/byte size/row counts, provider/model, cap
limit/used (null when not supplied), and run date. It
refuses to overwrite an existing record without `--force`,
and the record contains no prediction/fixture rows, so it
is safe to commit while the `.jsonl` files stay gitignored.
Tests: `tests/eval-run-record.test.mjs` (in `npm test`).

```sh
node scripts/eval-run-record.mjs \
  --predictions eval/predictions-<run>.jsonl \
  --fixtures eval/fixtures-<set>.jsonl \
  --provider <provider> --model <model> \
  --deployed-commit <40-hex | null> \
  --prompt-version <version | null> \
  --date YYYY-MM-DD --cap-limit <n> --cap-used <n>
```

Retroactive sidecars were generated 2026-12-27 for the
three completed Gemini runs whose fixtures pairing is
unambiguous in `eval/RESULTS.md`: held-out 300 (exact
0.913), Garbage Dataset v2 indoor-filtered 240 (exact
0.767), and the development-sample 300 (exact 0.777,
corrected). Their deployed commit and cap were not
recorded at run time and are `null` in the sidecars — not
backfilled by inference. The Gemini disposal-prompt re-run
(exact 0.887, 266/300) has a sidecar
(`eval/predictions-gemini-disposal-20261226.run.json`, deployed
commit null — not verifiable at run time). No sidecar yet for
the Groq 300: still in progress on 2026-12-31 (234 recorded /
233 non-error, exact 0.833 partial); its sidecar is written
when it finishes, with deployed commit and prompt version
recorded then. Benchmark cap is still raised to
1000/day for those runs; restore the default 40/day only
after they complete (release gate 3,
`docs/release-notes-v1.0.0.md`).

## Strict scoring and prompt-version comparison (2026-12-27)

`eval/score.mjs` and `eval/disposal-eval.mjs` reject missing,
duplicate, and unknown prediction rows by default (exit 2, no
score); `--allow-partial` is the explicit escape hatch for a
run in progress and flags the output partial.
`eval/check-thresholds.mjs` likewise rejects partial or
internally inconsistent metrics artifacts and requires full
provenance (including prompt version and file SHA-256s)
before evaluating any proposed gate.

`eval/compare-prompt-versions.mjs` is the paired regression
check for a prompt change: both files complete on the same
fixtures (no partial mode), exact + Wilson CI per version,
2x2 paired table, exact McNemar p-value, per-class exact
recall, regression/improvement ids, and sidecar provenance
warnings (`--require-provenance` to enforce). First use,
pre-disposal vs disposal prompt on the held-out 300: exact
0.913 → 0.887, discordant pairs 15 vs 7, McNemar p = 0.134
(not significant); trash exact recall 0.920 → 0.780 is the
movement to watch. Neither run recorded a prompt version, so
the comparison identifies the prompts by file/label only —
record `--prompt-version` on future runs. The benchmark
endpoint now returns `prompt_version`
(`physical-observation-v1` 2026-12-27, paired-96 exact
0.844 measured 2026-12-28, then reverted same day to
`disposal-guidance-v1-revert`, the prior prompt wording)
and the observation fields; prediction
rows should keep both. `eval/check-thresholds.mjs` recomputes
metrics and SHA-256s from `provenance.fixturesPath` /
`predictionsPath` when present, and `--release-cert`
additionally requires a non-null deployed commit and a
prompt version matching the shipped prompt. Partial scores
report completed and all-expected accuracy; disposal rows
are schema-validated (route enum, recyclable boolean/null).

## Attempt log and run manifest (2026-12-29/30)

Prediction files are resumable working files; the immutable
provider attempt log (`<out>.attempts.jsonl`, hash-chained,
`scripts/attempt-log.mjs`) records every attempt including
503 retries, cap/auth stops and latency. Opening a log takes
an exclusive lockfile so concurrent runners cannot interleave
and corrupt the chain. The holder heartbeats the lock every
60s and append/release verify token ownership, so a run
longer than the 30-minute stale window (300 images at 7s
pace already exceeds it) is never taken over; only a lock
whose heartbeat stopped and whose pid is gone is. Both the
Node runners and the Python connector runner implement
this. Manifests derive deployed-commit/prompt attribution
from the log entries and count unattributed attempts, so
historical legs are never pooled under a later deployment. Each attempt carries
`deployed_commit` and `prompt_version` as returned by the
benchmark route, plus provider `latency_ms`, runner
`wall_ms` and `image_bytes`, so attempts are never pooled
across versions unattributed and latency can be split
(provider vs claim/network). At exit runners write
`<out>.manifest.json` linking predictions/fixtures hashes,
the attempt log's `head_hash` + count (the external
truncation anchor — commit the manifest), and any result
artifact. Verify with
`node scripts/verify-attempt-log.mjs <out>.attempts.jsonl --manifest <out>.manifest.json`.
Latency note: the reserve p95 7.36s is one Gemini call's
provider tail at n=150 (p50 1.43s), not payload or pacing;
the 6s figure is a proposed held-out-300 gate, not a
reserve gate. No timeout cut or downscale was applied —
both would distort the measurement. Bounded live probe
2026-12-30 (18 Gemini calls, held-out fixtures, 7s pace,
deployed d6db624): provider p50 ~1.5s with 2/18 over 6.5s
(provider tail again); the 6-call split leg measured claim
(cap DB) p50 603 ms and wall p50 3.24s, so claim + network
adds ~1.4s around the provider call. Fixes applied locally
(not yet deployed): exact head counts instead of fetching
cap+1 claim/attempt rows, parallel post-claim counts, and
claim_ms preserved in both attempt-log runners (the Python
connector runner previously dropped claim/wall/image_bytes).
Re-probe after deploy before claiming any p95 improvement;
provider tail remains the dominant term and is not
controllable without timeout/downscale distortion.
Post-deploy re-probe 2026-12-30 (18 Gemini calls, 7s pace,
deployed `125cd0e`): provider p50 1.33s / p95 4.78s, claim
p50 616 ms / p95 1.15s, wall p50 2.79s / p95 6.18s, vs
pre-push wall p50 3.24s (n=6 split leg). This is the
recorded baseline, not a controlled before/after: n=18,
different legs, provider tail dominates p95, and claim
still costs 2 DB round trips for cap integrity. Future
latency claims compare against these figures with the same
split (claim/provider/wall) and a stated n.

Repeat probe 2026-12-30 ~23:04 PST, same protocol (18
Gemini calls, held-out fixtures stratified 3/class, 7s
pace, `--max-calls 18`, deployed
`cdaa8e573a9a55d8434d49f74c7169c527e2211d`, prompt
`disposal-guidance-v2-item-form`, model
`gemini-3.5-flash-lite`, cap 149→166/1000): 18/18 success,
0 errors, 0 provider calls over 6.5s. Percentiles use the
repo nearest-rank convention (`eval/score.mjs`), so at
n=18 p95 is the single slowest call: provider p50 1.29s /
p95 4.50s, claim p50 576 ms / p95 1.23s, wall p50 2.52s /
p95 5.96s. Against the `125cd0e` probe above every p50 and
the provider/wall p95 are lower and claim p95 is higher,
but this is not a controlled A/B and no improvement is
claimed: different time of day, a later deployed commit,
provider tail dominates p95, and n=18 makes p95 one call.
Artifacts (predictions and attempt log gitignored, local):
`eval/predictions-gemini-latency-probe-20261230.jsonl`
(SHA-256
`6b1a3a345da97b0c72b269ce20af1c809b87d89a6a8db4ed90b860ed06eb1c97`),
attempt log 18 attempts, head_hash
`311320685d80b6112227d237cfd3e39061966efa52df9bc2ce81757d02b60f01`
(verified, chain ok), manifest
`eval/predictions-gemini-latency-probe-20261230.jsonl.manifest.json`.
