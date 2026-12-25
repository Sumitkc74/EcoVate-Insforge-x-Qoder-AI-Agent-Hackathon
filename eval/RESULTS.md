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
