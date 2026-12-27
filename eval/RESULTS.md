# TrashNet benchmark results

Coarse material only (glass, paper, cardboard, plastic, metal,
trash; 50/class in each 300 set). No PET-vs-HDPE,
aluminium-vs-steel, packaging-type, weight, or verification
claim follows from these runs. All runs were against the
deployment (`POST /api/benchmark/material`, token-gated),
scored with `node eval/score.mjs --coarse`. Numbers below were
recomputed from the prediction files on 2026-12-25.

## How to read this file

Accuracy, availability, and latency are reported separately
for every run — never blended into one number:

- **Accuracy** — exact match over attempted rows, and over
  valid concrete answers only, each with a Wilson 95%
  confidence interval (CI); micro and macro precision/recall/
  F1 (macro over all 6 classes, zero classes included);
  per-class precision/recall/F1 with support and predicted
  counts; and the full confusion matrix.
- **Availability** — what share of attempted rows produced a
  valid concrete answer, a missing-material answer (model
  answered with no material; an abstention, not a provider
  failure), or a provider failure (HTTP 503, no model answer).
  Empty/unknown is never rewritten to "trash".
- **Latency** — mean / p50 / p95 in ms, over all attempted
  rows and over valid answers only. Failure rows can carry
  0 ms, so the valid-only line is the model-latency figure.

## Summary

| Run | Date (America/Los_Angeles) | Model | Attempted | Exact (attempted) | Exact (valid only) | Macro F1 | Valid rate | Provider failures |
| --- | --- | --- | ---: | --- | --- | ---: | ---: | ---: |
| Gemini 300 (development sample, old prompt) | 2026-12-24/25 | `gemini-3.5-flash-lite` | 300 | 0.777 (233/300) | 0.823 (233/283) | 0.737 | 283/300 (0.943) | 4 |
| Gemini held-out 300 (fixed prompt) | 2026-12-25 | `gemini-3.5-flash-lite` | 300 | 0.913 (274/300) | 0.942 (274/291) | 0.928 | 291/300 (0.970) | 0 in final file |
| Gemini disposal-prompt sample (**96 of held-out 300, not a full re-run**) | 2026-12-26 | `gemini-3.5-flash-lite` | 96 | 0.917 (88/96) | 0.946 (88/93) | 0.930 | 93/96 (0.969) | 0 |
| Groq 300 (**partial, do not quote as final**) | 2026-12-25 | `qwen/qwen3.8-27b` | 57 of 300 | 0.825 (47/57) | 0.959 (47/49) | 0.883 | 49/57 (0.860) | 5 |
| Gemini smoke 20 (superseded) | 2026-12-24 | `gemini-3.5-flash-lite` | 20 | 0.850 (17/20) | 0.895 (17/19) | 0.800 | 19/20 (0.950) | 0 |
| Groq smoke 20 (reliability only) | 2026-12-24 | `qwen/qwen3.8-27b` | 20 | 0.150 (3/20) | 3/3, too small to quote | 0.217 | 3/20 (0.150) | 17 |

The Gemini 300 and held-out 300 are **not** a clean
before/after: the first run's prompt had no "trash" option
(see below), the held-out run used the fixed prompt, and the
image sets differ. The held-out set is disjoint from the
seed-42 fixtures that informed the fix, so 0.913 is the
full-300 number to quote on TrashNet — with the
prompt-change confound stated, and noting it predates the
disposal prompt (96-image sample below).

**Scoring correction (2026-12-25):** the first scoring of the
Gemini 300 reported exact 0.797 (239/300), macro F1 0.767,
trash P/R/F1 0.353/0.12/0.179. That was wrong: empty/unknown
answers were rewritten to "trash", handing the model 6 trash
true-positives for abstaining. Quote only the corrected
numbers below, never 0.797/0.767.

**Prompt note 2026-12-25 (post-review):** contaminated
paper/cardboard now keeps its physical material with
recyclable=false instead of "trash" (material vs disposal
separation, `src/lib/disposal.ts`). Held-out 300 numbers below
were measured before this change. A 96-image sample of the
disposal prompt was measured 2026-12-26 (next section); a full
300 re-run is still needed before quoting a disposal-prompt
number in place of 0.913.

**Cap history:** `BENCHMARK_DAILY_CAP` was deleted from
Vercel Production 2026-12-25 (default 40/day restored), then
temporarily raised to 1000 again for the 2026-12-26
disposal-prompt sample (166/1000 claimed in the window at
the end of that run). Restore 40/day (delete the env var and
redeploy) once benchmark work is done — do not leave 1000
in place.

## Gemini held-out 300 — 2026-12-25 (pre-disposal prompt)

New TrashNet images not in the first 300: 50/class,
`eval/fixtures-trashnet-heldout.jsonl` (seed 20261225, zero
id/image overlap verified), predictions
`eval/predictions-gemini-heldout.jsonl` (gitignored). Model
`gemini-3.5-flash-lite`, paced 6.5s, cap temporarily 1000
(shared with the Groq attempt; final usage 681/1000). This
run used the fixed Dec 25 prompt (trash/unknown options),
unlike the first 300.

### Accuracy

- Exact **0.913** (274/300 attempted; Wilson 95% CI
  0.876–0.940); valid-only **0.942** (274/291; CI
  0.908–0.963).
- Micro precision/recall/F1 0.942 / 0.913 / 0.927;
  macro F1 **0.928** over 6 classes.
- Per class (support 50 each):

  | Class | Precision | Recall | F1 | Predicted |
  | --- | ---: | ---: | ---: | ---: |
  | cardboard | 0.978 | 0.900 | 0.938 | 46 |
  | glass | 0.980 | 0.960 | 0.970 | 49 |
  | metal | 1.000 | 0.900 | 0.947 | 45 |
  | paper | 0.958 | 0.920 | 0.939 | 48 |
  | plastic | 0.917 | 0.880 | 0.898 | 48 |
  | trash | 0.836 | 0.920 | 0.876 | 55 |

- Confusion matrix (rows = gold, columns = predicted;
  "missing" = missing-material abstention):

  | Gold \ Pred | cardboard | glass | metal | paper | plastic | trash | missing | failure |
  | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
  | cardboard | 45 | 0 | 0 | 1 | 0 | 2 | 2 | 0 |
  | glass | 0 | 48 | 0 | 0 | 2 | 0 | 0 | 0 |
  | metal | 1 | 0 | 45 | 0 | 0 | 1 | 3 | 0 |
  | paper | 0 | 0 | 0 | 46 | 0 | 3 | 1 | 0 |
  | plastic | 0 | 1 | 0 | 0 | 44 | 3 | 2 | 0 |
  | trash | 0 | 0 | 0 | 1 | 2 | 46 | 1 | 0 |

  Trash is now predicted (recall 0.920) and slightly
  over-predicted (55 vs 50; precision 0.836 — it absorbs
  3 paper, 3 plastic, 2 cardboard, 1 metal). No class is
  near the old plastic-absorbs-trash failure.

### Availability

- Attempted 300/300: **291 valid** (274 correct, 17
  incorrect), **9 missing-material**, 0 uncertain,
  **0 provider failures in the final file** — 5 HTTP 503s
  during the run were retried successfully, so final-file
  availability (291/300 = 0.970 valid; Wilson 95% CI
  0.944–0.984) is after retries, not first-attempt
  availability. First-attempt failure count was 5.

### Latency

- All 300 attempts: avg 1977 ms, p50 1410 ms, p95 4467 ms.
- Valid answers only (n=291): avg 1948 ms, p50 1383 ms,
  p95 4467 ms.

## Gemini disposal-prompt sample — 2026-12-26 (96 of held-out 300)

Re-evaluation after the material-vs-disposal prompt change
(contaminated paper/cardboard keeps its physical material,
recyclable=false). Sample, not a full re-run: the first
16/class (96 total) of `eval/fixtures-trashnet-heldout.jsonl`
in the same stratified round-robin order as the 300 runs,
predictions `eval/predictions-gemini-disposal-20261226.jsonl`
(gitignored, resumable — extending `--limit` toward 300
continues the same file). Model `gemini-3.5-flash-lite`,
paced 7s, staged 30 first (exact 0.900, 27/30; 0 failures)
then extended to 96. Benchmark cap was temporarily 1000;
this run claimed 96 calls (71→166/1000 in the rolling window)
with **0 provider failures and 0 HTTP 503s**. Responses
carried `condition`/`recyclable`/`disposal_recommendation`,
confirming the disposal prompt was the deployed one.

### Accuracy (n=96 attempted, 16/class)

- Exact **0.917** (88/96 attempted; Wilson 95% CI
  0.844–0.957); valid-only **0.946** (88/93; CI 0.880–0.977).
- Micro precision/recall/F1 0.946 / 0.917 / 0.931;
  macro F1 **0.930** over 6 classes.
- Per class (support 16 each):

  | Class | Precision | Recall | F1 | Predicted |
  | --- | ---: | ---: | ---: | ---: |
  | cardboard | 1.000 | 0.938 | 0.968 | 15 |
  | glass | 1.000 | 1.000 | 1.000 | 16 |
  | metal | 1.000 | 0.875 | 0.933 | 14 |
  | paper | 0.941 | 1.000 | 0.970 | 17 |
  | plastic | 0.882 | 0.938 | 0.909 | 17 |
  | trash | 0.857 | 0.750 | 0.800 | 14 |

- Misses: trash→plastic 2, trash→paper 1, trash→unknown 1,
  plastic→trash 1, metal→trash 1, metal→missing-material 1,
  cardboard→unknown 1. Trash recall (0.750, 12/16) is the
  weak class in this sample, below the held-out 300's 0.920 —
  with n=16 the interval is wide; do not read a regression
  into it without the full run.

### Availability and latency

- **93 valid** (88 correct, 5 incorrect), **2 uncertain**,
  **1 missing-material**, **0 provider failures** of 96
  attempted (valid rate 93/96 = 0.969). No retries were
  needed, so this is first-attempt availability.
- Latency: all 96 avg 1254 ms, p50 1183 ms, p95 1861 ms;
  valid only (n=93) avg 1244 ms, p50 1176 ms, p95 1861 ms.

### Comparison with the pre-disposal prompt (caveats)

Paired on the same 96 fixture ids, the 2026-12-25 held-out
predictions scored exact 0.917 (88/96), valid-only 0.957
(88/92), macro F1 0.936. Correct-count is identical;
discordant pairs split 4 old-only / 4 new-only. On this
sample there is **no measurable material-classification
change** from the disposal prompt — and n=96 cannot resolve
small changes either way (exact-match CI spans ~0.84–0.96).
Caveats: this reuses held-out fixtures (the prompt was not
tuned on them, but repeated measurement erodes held-out
purity), the 96 are the first 16/class in file order rather
than a fresh random draw, and the published 0.913 remains
the full-300 number for the pre-disposal prompt. Quote this
sample only as "96-image disposal-prompt sample, exact
0.917 (88/96)", never as a replacement held-out result.

Condition/disposal behaviour (no TrashNet ground truth for
condition, so this is observation, not accuracy): condition
clean 80, mixed_materials 7, contaminated 5, unknown 4;
disposal recycle 75, general_waste 14,
compost_or_general_waste 2, check_local_rules 2, unknown 3.
The intended separation was observed: a contaminated
cardboard item kept material=cardboard with
recyclable=false / compost_or_general_waste instead of
becoming "trash". One gold-trash item was called
contaminated paper — material wrong, disposal still
non-recycling.

## Gemini 300 — 2026-12-24/25 (development sample, old prompt)

300 stratified images (50/class; seed-42 fixtures
`eval/fixtures-trashnet.jsonl`, paced 6.5s apart), benchmark
cap temporarily raised to 340 for this run and restored to
40/day after. The run-time prompt's material vocabulary had
no "trash" option, forcing non-recyclable items into a
recyclable material or unknown. The shared vision prompt
(`src/lib/vision/material-prompt.ts`) now offers "trash" as a
positive non-recyclable answer distinct from "unknown", with
contaminated/mixed-material detection. Because these fixtures
informed that fix, they are a development sample for the
current prompt, not a held-out test — the held-out run above
is the measurement of the fixed prompt.

### Accuracy

- Exact **0.777** (233/300 attempted; Wilson 95% CI
  0.726–0.820); valid-only **0.823** (233/283; CI
  0.775–0.863).
- Micro precision/recall/F1 0.823 / 0.777 / 0.799;
  macro F1 **0.737** over 6 classes.
- Per class (support 50 each):

  | Class | Precision | Recall | F1 | Predicted |
  | --- | ---: | ---: | ---: | ---: |
  | cardboard | 0.942 | 0.980 | 0.961 | 52 |
  | glass | 1.000 | 0.920 | 0.958 | 46 |
  | metal | 0.979 | 0.940 | 0.959 | 48 |
  | paper | 0.778 | 0.840 | 0.808 | 54 |
  | plastic | 0.590 | 0.980 | 0.737 | 83 |
  | trash | — (never predicted) | 0.000 | 0.000 | 0 |

- Confusion matrix (rows = gold, columns = predicted):

  | Gold \ Pred | cardboard | glass | metal | paper | plastic | trash | missing | failure |
  | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
  | cardboard | 49 | 0 | 0 | 0 | 1 | 0 | 0 | 0 |
  | glass | 0 | 46 | 0 | 0 | 2 | 0 | 1 | 1 |
  | metal | 0 | 0 | 47 | 0 | 0 | 0 | 1 | 2 |
  | paper | 3 | 0 | 0 | 42 | 0 | 0 | 4 | 1 |
  | plastic | 0 | 0 | 0 | 0 | 49 | 0 | 1 | 0 |
  | trash | 0 | 0 | 1 | 12 | 31 | 0 | 6 | 0 |

  Plastic was heavily over-predicted (83 vs 50 actual,
  precision 0.590), mostly absorbing trash (31 of 50).
  Cardboard/glass/metal were near-ceiling (F1 ≥ 0.958).

### Availability

- Attempted 300/300, 0 duplicate rows, 0 missing:
  **283 valid** (233 correct, 50 incorrect; 283/300 = 0.943,
  Wilson 95% CI 0.911–0.964), **13 missing-material** (the
  prediction file recorded no explicit unknown flag, so
  these are not claimed as uncertain), **4 provider
  failures** (HTTP 503, no model tag; 4/300 = 0.013, CI
  0.005–0.034), 0 recorded uncertain.

### Latency

- All 300 attempts: avg 2181 ms, p50 1606 ms, p95 5237 ms.
- Valid answers only (n=283): avg 2107 ms, p50 1548 ms,
  p95 5173 ms.

## Groq 300 — partial, 2026-12-25 (stopped on quota)

**Not a completed run. Do not quote these as Groq accuracy
or as a provider comparison.** Cumulative recorded:
57 attempted rows in `eval/predictions-groq-300.jsonl`
(gitignored, resumable; error rows are retried on resume),
52 of them non-error, against the seed-42 fixtures in
stratified order — so the partial set is roughly class-
balanced but is the first part of the order, not a random
sample of the 300. 243 fixtures were never attempted.

How it got there, in order: (1) cap temporarily 340 with
301/340 already claimed by the Gemini run's rolling 24h
window — 10 calls, 4 valid (all correct), 6 HTTP 503s, each
still claiming cap (310/340); stopped rather than burn cap.
(2) Slow-paced (25s) resume: 30/30 calls answered HTTP 200,
then HTTP 429 — cap exhausted at 340/340. (3) Cap raised to
1000, but Groq quota/backoff returned: 41 calls, 18 new
valid, 23 HTTP 503s despite pacing 7s→30s and backoffs;
final rate ~1 valid/10 min, stopped. Model
`qwen/qwen3.8-27b` throughout. Finishing needs a day with
Groq quota clear plus cap headroom, resuming the same file,
then restoring the cap to 40 (see cap note at top).

### Accuracy (partial, n=57 attempted)

- Exact **0.825** (47/57; Wilson 95% CI 0.706–0.902);
  valid-only **0.959** (47/49; CI 0.863–0.989). The wide
  intervals are the point: n=49 valid cannot support a
  provider comparison against n=291.
- Micro precision/recall/F1 0.959 / 0.825 / 0.887;
  macro F1 **0.883** over 6 classes.
- Per class (support = attempted rows in that class):

  | Class | Support | Precision | Recall | F1 | Predicted |
  | --- | ---: | ---: | ---: | ---: | ---: |
  | cardboard | 10 | 0.889 | 0.800 | 0.842 | 9 |
  | glass | 10 | 1.000 | 1.000 | 1.000 | 10 |
  | metal | 9 | 1.000 | 0.889 | 0.941 | 8 |
  | paper | 10 | 1.000 | 0.800 | 0.889 | 8 |
  | plastic | 9 | 1.000 | 0.667 | 0.800 | 6 |
  | trash | 9 | 0.875 | 0.778 | 0.824 | 8 |

  Trash is predicted under the fixed prompt (7/9 recall in
  this partial set), unlike the old-prompt Gemini 300.
- Confusion matrix (rows = gold, columns = predicted):

  | Gold \ Pred | cardboard | glass | metal | paper | plastic | trash | missing | failure |
  | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
  | cardboard | 8 | 0 | 0 | 0 | 0 | 0 | 0 | 2 |
  | glass | 0 | 10 | 0 | 0 | 0 | 0 | 0 | 0 |
  | metal | 0 | 0 | 8 | 0 | 0 | 0 | 1 | 0 |
  | paper | 0 | 0 | 0 | 8 | 0 | 0 | 0 | 2 |
  | plastic | 0 | 0 | 0 | 0 | 6 | 1 | 1 | 1 |
  | trash | 1 | 0 | 0 | 0 | 0 | 7 | 1 | 0 |

  Only 2 valid answers were wrong (plastic→trash,
  trash→cardboard); most non-correct rows are availability,
  not misclassification.

### Availability (partial)

- **49 valid** (47 correct, 2 incorrect), **3
  missing-material**, **5 provider failures** in the final
  file, of 57 attempted rows: valid rate 49/57 = 0.860
  (Wilson 95% CI 0.747–0.927), failure rate 5/57 = 0.088
  (CI 0.038–0.189). This understates the quota problem:
  many 503s during the attempts were retried or never
  recorded as rows (23 in the last resume alone), and the
  run stopped because of quota. The honest availability
  statement is "Groq could not complete 300 calls on
  2026-12-25", not the final-file rate.

### Latency (partial)

- All 57 attempted rows: avg 723 ms, p50 728 ms, p95 1092 ms.
- Valid answers only (n=49): avg 781 ms, p50 766 ms,
  p95 1051 ms. Faster than Gemini's valid-only latency in
  these runs, on a much smaller, quota-selected sample —
  not a like-for-like latency comparison.

## Earlier smoke runs — 2026-12-24, n=20/provider (superseded)

20 stratified images per provider (glass 4, paper 4,
cardboard 3, plastic 3, metal 3, trash 3; seed-42 fixtures,
paced 6.5s apart; cap 40/40 used). Kept for history; the
300 runs above supersede them.

### Gemini — `gemini-3.5-flash-lite`

- Accuracy: exact **0.850** (17/20 attempted; Wilson 95% CI
  0.640–0.948); valid-only 0.895 (17/19; CI 0.686–0.971).
  Micro P/R/F1 0.895 / 0.850 / 0.872; macro F1 **0.800**.
  Per-class F1: cardboard 1.0, glass 1.0, metal 1.0,
  plastic 1.0, paper 0.80 (P 0.667, R 1.0), trash 0.00
  (2 of 3 trash items called paper, 1 missing-material;
  the pre-correction 0.90 exact / 0.883 macro counted the
  empty answer as a trash hit).
- Availability: 19 valid (17 correct, 2 incorrect),
  1 missing-material, 0 provider failures.
- Latency: all attempts avg 1416 ms, p50 1176 ms,
  p95 1968 ms; valid only (n=19) avg 1431 ms, p50 1251 ms,
  p95 3800 ms.

### Groq — `qwen/qwen3.8-27b`

- Availability first, because it dominates: only **3 valid**
  answers of 20 attempted (valid rate 0.150, Wilson 95% CI
  0.052–0.360); **17 provider failures** (HTTP 503 —
  provider unavailable/quota/backoff; the route still
  claimed cap for each). This is a reliability result, not
  an accuracy result.
- Accuracy: exact over attempted 0.150 (3/20; CI
  0.052–0.360), micro P/R/F1 1.000 / 0.150 / 0.261,
  macro F1 0.217 — all dominated by failures. Valid-only
  3/3 is far too small to quote as Groq accuracy.
- Latency: valid calls only (n=3) avg 1172 ms, p50 1083 ms,
  p95 1873 ms. (All-rows latency includes 0 ms failure rows
  and means nothing.)

## Reproduce

Fixtures: `eval/fixtures-trashnet.jsonl` — 300 rows
(50/class, seed 42; expanded 2026-12-24 from 150 rows,
25/class, first 25/class unchanged);
`eval/fixtures-trashnet-heldout.jsonl` — 300 rows (50/class,
seed 20261225, disjoint ids). TrashNet coarse materials
only. Predictions (all gitignored):
`eval/predictions-gemini-300.jsonl`,
`eval/predictions-gemini-heldout.jsonl`,
`eval/predictions-groq-300.jsonl` (partial),
`eval/predictions-gemini.jsonl`, `eval/predictions-groq.jsonl`
(smoke).

```
node eval/score.mjs --coarse eval/fixtures-trashnet-heldout.jsonl eval/predictions-gemini-heldout.jsonl
node eval/score.mjs --coarse eval/fixtures-trashnet-heldout.jsonl eval/predictions-gemini-disposal-20261226.jsonl
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-gemini-300.jsonl
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-groq-300.jsonl
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-gemini.jsonl
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-groq.jsonl
```

Re-running live needs the owner token and benchmark cap
headroom (default 40/day; see
`scripts/run-deployed-benchmark.mjs` and the cap note at the
top of this file).

## Limits

- Coarse material only — no PET-vs-HDPE or aluminium-vs-steel
  claim, no packaging-type/weight accuracy. Verification
  false-accept/reject still needs real completed-project
  photos (`docs/verify-real-photo-protocol.md`).
- The held-out 0.913 measures the fixed trash/unknown prompt
  on disjoint TrashNet images; it is not comparable to the
  old-prompt 0.777 as a pure model improvement (prompt and
  image set both changed), and TrashNet studio-style images
  are not household phone photos
  (`docs/household-waste-dataset-plan.md`).
- Groq has no completed 300 run. No Gemini-vs-Groq accuracy
  or latency comparison may be quoted until Groq completes
  300 attempted rows on a quota-clear day, with failures
  counted separately as above.
- Availability figures are final-file rates after retries
  unless stated; first-attempt provider failure counts are
  noted where they differ (held-out Gemini: 5; Groq partial:
  quota stopped the run).

## Gemini Garbage Dataset v2 indoor-filtered 240 — 2026-12-26

External-dataset result, **not** true household-user performance
and not comparable head-to-head with TrashNet numbers above:
different images, different label definitions. Garbage
Classification v2 (DWaste) obtained via the
`TrashBusters/combined` Hugging Face mirror (Kaggle direct
download unavailable); only `source_dataset='garbage_dataset'`
rows used, `original_label` as ground truth. The harmonizer
maps GD `biological` (food/organic) into `trash` — biological
rows were excluded, only true `trash` counts. Exact SHA-256
overlap with local TrashNet was found in an initial selection
(97/240) and excluded; final 240 have zero exact TrashNet
hash overlap. Seed 20261226, 40/class, white-border <0.5 and
green <0.25 pre-filter plus manual contact-sheet review
excluding outdoor litter, piles, and studio renders. Trash
indoor images were scarce: 27/40 indoor, 13/40 plain-background
(masks/toothbrushes/diapers). Cardboard is carton-heavy
(Tetra Pak-style milk/juice cartons labelled cardboard by GD;
EcoVate's prompt treats aseptic cartons as trash/non-recyclable,
which drives most cardboard misses). Licence: MIT per Kaggle
listing, but GD images were partly web-sourced so coverage of
every original photo is uncertain — images and fixtures kept
local/gitignored, only metrics and hashes recorded.
Fixtures `eval/fixtures-garbage-v2-indoor.jsonl`, predictions
`eval/predictions-gemini-garbage-v2-indoor.jsonl` (both
gitignored), model `gemini-3.5-flash-lite`, current
disposal prompt, benchmark cap 407/1000 at end of run.

- Exact (attempted): **0.767 (184/240)**, Wilson 95% CI
  0.709–0.816.
- Exact (valid only): **0.786 (184/234)**, Wilson 95% CI
  0.729–0.834.
- Macro F1: **0.777** (6 classes). Micro F1 0.776.
- Availability: valid 234/240 (0.975), missing-material 6,
  provider failures 0.
- Latency: avg 1862 ms, p50 1485, p95 3914 (all rows);
  valid-only avg 1847, p50 1440, p95 3929.
- Per-class F1: glass 0.961, plastic 0.878, metal 0.857,
  paper 0.849, trash 0.632, cardboard 0.483.
- Main confusion: cardboard → trash 24/40 (cartons, see
  above); trash predicted 74 times (precision 0.486, recall
  0.900); metal → trash 6, missing-material 4; paper → trash
  5, → cardboard 4; glass → plastic 3; trash → plastic 3.

Reading: on realistic-normal external images the model is
materially weaker than on TrashNet held-out (0.767 vs 0.913
exact), mostly from the carton/cardboard label definition
mismatch and over-predicting trash. Excluding cardboard,
exact on the other 200 is 170/200 = 0.850. This set does not
replace Sumit's own household smartphone photos for a
household-performance claim.
