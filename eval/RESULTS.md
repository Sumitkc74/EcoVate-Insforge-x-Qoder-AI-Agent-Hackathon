# TrashNet benchmark results

**Status: 300-image Gemini run completed 2026-12-24/25
(America/Los_Angeles) against the deployment**
(`POST /api/benchmark/material`, token-gated; benchmark cap
temporarily raised to 340 for this run only, to be restored
to 40/day). 300 stratified images (50/class: glass, paper,
cardboard, plastic, metal, trash; seed-42 fixtures, paced
6.5s apart), scored with `node eval/score.mjs --coarse`.

## Gemini 300 — `gemini-3.5-flash-lite`

- n = 300, all 300 answered (300/300 predictions recorded;
  296 carry the model tag, 4 untagged rows scored as empty).
- Coarse-material exact match **0.797** (239/300);
  micro P/R/F1 0.797, macro F1 **0.767**.
- Per class (support 50 each):

  | Class | Precision | Recall | F1 |
  |---|---|---|---|
  | cardboard | 0.942 | 0.98 | 0.961 |
  | glass | 1.000 | 0.92 | 0.958 |
  | metal | 0.979 | 0.94 | 0.959 |
  | paper | 0.778 | 0.84 | 0.808 |
  | plastic | 0.590 | 0.98 | 0.737 |
  | trash | 0.353 | 0.12 | 0.179 |

- Main errors: trash is rarely predicted (only 6/50 trash
  items caught; most called plastic/paper), and plastic is
  over-predicted (83 predicted vs 50 actual, precision 0.59).
  Cardboard/glass/metal are near-ceiling (F1 ≥ 0.958).
- Latency: avg 2181 ms, p50 1606 ms, p95 5237 ms.
- This supersedes the n=20 smoke result below (0.90 exact);
  quote the 300-image numbers, not the smoke numbers.

## Earlier smoke run — 2026-12-24, n=20/provider

Run against the deployment (`POST /api/benchmark/material`,
token-gated, 40 calls/day cap; cap used 40/40). 20 stratified
images per provider (glass 4, paper 4, cardboard 3, plastic 3,
metal 3, trash 3; seed-42 fixtures, paced 6.5s apart), scored
with `node eval/score.mjs --coarse`.

### Gemini — `gemini-3.5-flash-lite`

- n = 20, all 20 answered (HTTP 200).
- Coarse-material exact match **0.90** (18/20);
  micro P/R/F1 0.90, macro F1 0.883.
- Per class F1: cardboard 1.0, glass 1.0, metal 1.0,
  plastic 1.0, paper 0.80 (P 0.67, R 1.0), trash 0.50
  (P 1.0, R 0.33 — 2 of 3 trash items called paper).
- Latency: avg 1416 ms, p50 1176 ms, p95 1968 ms.

### Groq — `qwen/qwen3.8-27b`

- n = 20, only **3 answered** (HTTP 200); **17 returned
  HTTP 503** (provider unavailable/quota/backoff — the route
  still claimed cap for each). This is a reliability result,
  not an accuracy result.
- The 3 answered (glass, paper, metal) were all correct.
- Counting failures as empty predictions (scored as trash):
  exact match 0.30, macro F1 0.40. Do not quote this as
  Groq accuracy.
- Latency of answered calls: 561–1873 ms.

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
headroom (default 40/day; see
`scripts/run-deployed-benchmark.mjs`).

## Limits

Coarse material only — no PET-vs-HDPE or aluminium-vs-steel
claim, no packaging-type/weight accuracy, and verification
false-accept/reject still needs real completed-project photos.
Trash-class recall is poor (0.12 at n=300), so "unknown/trash"
handling should not be quoted as reliable. Groq needs a
re-run on a day its quota/backoff is clear before any
provider comparison is quoted.
