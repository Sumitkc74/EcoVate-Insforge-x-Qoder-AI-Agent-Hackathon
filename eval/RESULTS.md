# TrashNet benchmark results

**Status: 300-image Gemini run completed 2026-12-24/25
(America/Los_Angeles) against the deployment**
(`POST /api/benchmark/material`, token-gated; benchmark cap
temporarily raised to 340 for this run only and restored to
the default 40/day after the run). 300 stratified images
(50/class: glass, paper, cardboard, plastic, metal, trash;
seed-42 fixtures, paced 6.5s apart), scored with
`node eval/score.mjs --coarse`.

**Scoring correction (2026-12-25):** the first scoring of this
run reported exact match 0.797 (239/300), macro F1 0.767, and
trash precision/recall/F1 0.353/0.12/0.179. That was wrong:
empty/unknown answers were rewritten to "trash", handing the
model 6 trash true-positives for abstaining — the prompt
vocabulary at run time had no "trash" option at all, so trash
was never actually predicted. The corrected numbers below
count empty/unknown as abstentions (missing material /
uncertain), provider failures separately, and include zero
classes in macro F1. Quote only the corrected numbers.

## Gemini 300 — `gemini-3.5-flash-lite` (corrected)

- Attempted 300/300 fixtures, 0 duplicate rows, 0 missing.
  Outcomes: **283 valid** concrete answers (233 correct,
  50 incorrect), **13 missing-material** (answered with no
  material; the prediction file did not record an explicit
  unknown flag, so these are not claimed as uncertain),
  **4 provider failures** (HTTP 503, no model tag),
  0 recorded uncertain.
- Coarse-material exact match **0.777** (233/300 attempted;
  Wilson 95% CI 0.726–0.820). Over valid answers only:
  **0.823** (233/283; Wilson 95% CI 0.775–0.863).
- Micro precision/recall/F1 0.823 / 0.777 / 0.799;
  macro F1 **0.737** over all 6 classes (zero classes included).
- Per class (support 50 each):

  | Class | Precision | Recall | F1 | Predicted |
  |---|---|---|---|---|
  | cardboard | 0.942 | 0.98 | 0.961 | 52 |
  | glass | 1.000 | 0.92 | 0.958 | 46 |
  | metal | 0.979 | 0.94 | 0.959 | 48 |
  | paper | 0.778 | 0.84 | 0.808 | 54 |
  | plastic | 0.590 | 0.98 | 0.737 | 83 |
  | trash | — (never predicted) | 0.00 | 0.000 | 0 |

- Confusion highlights (gold -> predicted): trash -> plastic
  31, paper 12, metal 1, missing-material 6, trash 0. Plastic
  is heavily over-predicted (83 vs 50 actual, precision 0.59),
  mostly absorbing trash. Cardboard/glass/metal are
  near-ceiling (F1 ≥ 0.958). Full matrix: `material_confusion`
  in the scorer output.
- Latency, all 300 attempts: avg 2181 ms, p50 1606 ms,
  p95 5237 ms. Valid answers only (n=283): avg 2107 ms,
  p50 1548 ms, p95 5173 ms.
- This supersedes the n=20 smoke result below; quote the
  corrected 300-image numbers, not the smoke numbers and not
  the pre-correction 0.797/0.767.

### Prompt fix after this run (unmeasured)

The run above used a prompt whose material vocabulary had no
"trash" option, forcing non-recyclable items into a recyclable
material or unknown. The shared vision prompt
(`src/lib/vision/material-prompt.ts`) now offers "trash" as a
positive non-recyclable answer distinct from "unknown", with
contaminated/mixed-material detection. That change is **not**
measured by the numbers above. Because these 300 seed-42
fixtures informed the fix, they are a development sample, not
a held-out test: measure the new prompt on disjoint TrashNet
images (exclude these fixture ids) before quoting any
improvement. See the held-out note in `eval/README.md`.

## Groq 300 attempt — 2026-12-25 (stopped, quota)

Attempted against the deployment with cap temporarily 340
(301/340 already claimed by the Gemini run's rolling 24h
window, so only ~39 claims were available). 10 calls made:
**4 valid answers, all correct** (glass, paper, cardboard,
plastic; `qwen/qwen3.8-27b`, latency avg 942 ms), **6 provider
failures** (HTTP 503), each still claiming cap (310/340 after).
Pattern: one success, then consecutive 503s even at 20s pacing;
a 2-minute wait allowed one more success. Stopped on quota
rather than burning cap claims. Resumable partial file
`eval/predictions-groq-300.jsonl` (4 valid + 3 error rows,
errors retried on resume). This is a reliability result, not
accuracy — 4/4 valid is far too small to quote. Completing
300 needs a day with Groq quota clear plus cap headroom
(raise above the rolling-window claims or wait for expiry),
then restore cap to 40.

## Earlier smoke run — 2026-12-24, n=20/provider (corrected)

Run against the deployment (`POST /api/benchmark/material`,
token-gated, 40 calls/day cap; cap used 40/40). 20 stratified
images per provider (glass 4, paper 4, cardboard 3, plastic 3,
metal 3, trash 3; seed-42 fixtures, paced 6.5s apart), scored
with `node eval/score.mjs --coarse` against the 300 fixtures
(280 fixtures not attempted per provider, counted as missing).

### Gemini — `gemini-3.5-flash-lite`

- Attempted 20: 19 valid (17 correct, 2 incorrect),
  1 missing-material (a trash item), 0 provider failures.
- Exact match **0.85** (17/20 attempted; Wilson 95% CI
  0.640–0.948); valid-only 0.895 (17/19). Macro F1 **0.800**
  (trash F1 0 — never predicted; the pre-correction 0.90 exact
  / 0.883 macro counted the empty answer as a trash hit).
- Per class F1: cardboard 1.0, glass 1.0, metal 1.0,
  plastic 1.0, paper 0.80 (P 0.67, R 1.0), trash 0.00
  (2 of 3 trash items called paper, 1 missing-material).
- Latency: avg 1416 ms, p50 1176 ms, p95 1968 ms.

### Groq — `qwen/qwen3.8-27b`

- Attempted 20: only **3 valid** answers (all correct);
  **17 provider failures** (HTTP 503 — provider
  unavailable/quota/backoff; the route still claimed cap for
  each). This is a reliability result, not an accuracy result.
- Exact match over attempted rows 0.15 (3/20; Wilson 95% CI
  0.052–0.360), macro F1 0.217 — both dominated by failures.
  Valid-only exact match is 3/3, which is far too small to
  quote as Groq accuracy.
- Latency of valid calls: avg 1172 ms, range 561–1873 ms.

## Reproduce

Fixtures: `eval/fixtures-trashnet.jsonl` — 300 rows
(50/class, seed 42; expanded 2026-12-24 from 150 rows,
25/class, first 25/class unchanged), TrashNet coarse
materials only.
Predictions: `eval/predictions-gemini-300.jsonl` (300 run),
`eval/predictions-gemini.jsonl`, `eval/predictions-groq.jsonl`
(smoke run; all gitignored).

```
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-gemini-300.jsonl
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-gemini.jsonl
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-groq.jsonl
```

Re-running live needs the owner token and benchmark cap
headroom (default 40/day, restored after the 300 run; see
`scripts/run-deployed-benchmark.mjs`).

## Limits

Coarse material only — no PET-vs-HDPE or aluminium-vs-steel
claim, no packaging-type/weight accuracy, and verification
false-accept/reject still needs real completed-project photos.
Trash was never predicted in either run (recall 0.00 at
n=300) because the run-time prompt offered no trash option;
"trash/unknown" handling must not be quoted as reliable until
the fixed prompt is measured on held-out images. Groq needs a
re-run on a day its quota/backoff is clear before any
provider comparison is quoted.

## Groq partial 300 attempt — 2026-12-25

Resumable slow-paced (25s) run via `~/workspace/run-groq100.py`:
30/30 calls answered HTTP 200 (no 503 this run; quota/backoff
cleared), then HTTP 429 — benchmark cap exhausted at 340/340
(rolling 24h claims from the Gemini 300 run + earlier Groq
attempt), so 100 requests today was not reachable without
raising `BENCHMARK_DAILY_CAP` further (to ~410) or waiting
for claims to expire. Cumulative recorded: 34/300 valid rows
in `eval/predictions-groq-300.jsonl` (gitignored).

Partial score (n=34, do not quote as final accuracy):
exact 0.912 (31/34, Wilson 95% CI 0.770–0.970), valid-only
0.969 (31/32), macro F1 0.930, trash F1 0.750 (3/5 recall —
trash now predicted under the fixed prompt), latency avg
744 ms / p50 713 / p95 1025. Resume same runner after cap
headroom returns; cap must be restored to 40 after.

## Gemini held-out 300 — 2026-12-25

New TrashNet images not in the first 300: 50/class,
`eval/fixtures-trashnet-heldout.jsonl` (seed 20261225,
zero id/image overlap verified), predictions
`eval/predictions-gemini-heldout.jsonl` (gitignored).
Model `gemini-3.5-flash-lite`, paced 6.5s, cap temporarily
1000 (shared with Groq attempt; final usage 681/1000).
This run used the fixed Dec 25 prompt (trash/unknown
options), unlike the first 300, so the improvement is
confounded by the prompt fix — not a pure generalization
estimate.

- Attempted 300/300: 291 valid (274 correct, 17 incorrect),
  9 missing-material, 0 uncertain, 0 provider failures
  in final file (5 HTTP 503s retried successfully).
- Exact **0.913** (274/300; Wilson 95% CI 0.876–0.940);
  valid-only **0.942** (274/291; CI 0.908–0.963).
  Macro F1 **0.928**; micro P/R/F1 0.942/0.913/0.927.
- Per class F1: cardboard 0.938, glass 0.970, metal 0.947,
  paper 0.939, plastic 0.898, trash 0.876 (P 0.836, R 0.920;
  trash now predicted, slightly over-predicted: 55 vs 50).
- Latency avg 1977 ms, p50 1410, p95 4467.

## Groq 300 resume — 2026-12-25 (still partial)

Cap raised to 1000, but Groq quota/backoff returned:
41 calls, 18 new valid, 23 HTTP 503s despite pacing
7s→30s and backoffs; final rate ~1 valid/10 min, stopped.
Cumulative **52/300** non-error rows in
`eval/predictions-groq-300.jsonl` (resumable; runner drops
error rows). Model `qwen/qwen3.8-27b`.

Partial score (attempted n=57 incl. 5 provider failures,
do not quote as final accuracy): exact 0.825
(Wilson 95% CI 0.706–0.902), valid-only 0.959 (47/49;
CI 0.863–0.989), macro F1 0.883, latency avg 781 ms /
p50 766 / p95 1051 (valid rows). Finish on a quota-clear
day by resuming `~/workspace/run-groq100.py`.

**Cap restore pending:** `BENCHMARK_DAILY_CAP=1000` is
still set in Vercel Production; delete it and redeploy
to restore the default 40/day.
