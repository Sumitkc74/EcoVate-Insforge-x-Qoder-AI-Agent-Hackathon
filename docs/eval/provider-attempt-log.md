# Immutable provider attempt log — design and use

Status: implemented 2026-12-29 for all three benchmark
runners. Runs before this date have no attempt log; their
provider-failure counts are reconstructed from prediction
files and runner notes only, and must keep saying so. No log
may be backfilled for a past run — a reconstructed log would
be fabricated provenance.

## Problem

Prediction files are resumable working files, by design:

- error rows are dropped and retried on resume
  (`scripts/run-groq-300.mjs`, connector `benchmark.py`);
- 401 (token) and 429 (daily cap) stops record no row;
- a 503-then-success is indistinguishable from a clean
  first-try success in the final file.

So provider failure rate [share of attempts that failed],
retry count, cap stops and total quota spend cannot be
reconstructed from final predictions. "0 provider failures in
file" needed a footnote every time (Groq 300 partials,
2026-12-28/29) precisely because the attempts were erased.

## Design

One append-only JSONL beside each predictions file:
`<out>.attempts.jsonl` (gitignored with the predictions;
the anchor below is what gets committed).

Every HTTP attempt appends one entry, fsynced, never edited,
dropped or rewritten — including on resume, which continues
the same file. Entry fields (`ecovate-provider-attempt/v1`):

| Field | Meaning |
| --- | --- |
| `seq` | 1-based, strictly increasing across resumes |
| `run_id` | UUID per runner invocation (legs are distinguishable) |
| `ts` | UTC timestamp of the attempt |
| `fixture_id`, `provider`, `model` | what was called (`model` null when none returned) |
| `attempt_for_fixture` | 1-based count for that fixture across all legs |
| `http_status` | status, or null for network/skipped |
| `outcome` | `success` / `provider_error` / `cap_429` / `auth_401` / `network_error` / `skipped_unreadable` |
| `latency_ms` | integer ms, or null |
| `cap_used`, `cap_limit` | benchmark-cap counters when the route returned them |
| `error_class` | short sanitised class (`http_503`, `daily_cap`, …); never a token or raw body |
| `prediction_sha256` | SHA-256 of the prediction row written, or null when no row was written |
| `prev_hash`, `entry_hash` | hash chain (below) |

No image, token, credential or raw provider response is ever
logged.

### Tamper evidence

`entry_hash = SHA-256(canonical JSON of the entry without
entry_hash)`, where canonical JSON is recursively key-sorted
with no whitespace, and the entry includes `prev_hash` (the
previous `entry_hash`; genesis is 64 zeros). Editing,
reordering, inserting or deleting any entry breaks every
later hash. Runners verify the existing chain before
appending and refuse to extend a broken log.

Tail truncation is the one edit a chain alone cannot detect,
so each runner prints `{attempt_log, attempts, head_hash,
run_id}` at exit. **Record `attempts` + `head_hash` in
`eval/RESULTS.md` (and the run manifest, when one exists)
with every run.** Comparing a later verification against that
anchor detects truncation; without the anchor, say the log
is chain-verified only.

This is tamper-evident, not tamper-proof: someone with write
access could rewrite the whole chain from genesis. The
committed anchor is what makes that detectable.

## Implementation

- `scripts/attempt-log.mjs` — library (open/resume/verify,
  canonical JSON, prediction-row hash).
- `scripts/verify-attempt-log.mjs <file>` — prints
  `{ok, attempts, head_hash, outcomes, providers}`; exit 0
  intact, 2 broken. Outcomes give the honest provider
  failure rate [failed attempts / all attempts] and retry
  count directly.
- Integrated runners: `scripts/run-groq-300.mjs`
  (`--attempt-log` to override the default path),
  `scripts/run-deployed-benchmark.mjs`, and the connector
  surrogate runner `custom.ecovate/bin/benchmark.py`
  (`--attempt-log`; identical canonicalisation and chain, so
  either runner's log verifies with the Node verifier —
  covered by a cross-language check 2026-12-29).
- Tests: `tests/disposal-metrics-provenance-attempt-log.test.mjs`
  (chain, resume counts, edit/delete detection, refusal to
  extend a broken log).

## Reporting rule

From 2026-12-29, a benchmark result is reported with:
attempts [total provider calls including retries/failures],
provider failures by outcome, and the attempt-log anchor
(attempts + head_hash). "Failures in file" alone is no
longer an acceptable provider-reliability statement for a
new run.
