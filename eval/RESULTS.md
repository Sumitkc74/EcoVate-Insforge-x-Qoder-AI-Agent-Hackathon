# TrashNet benchmark results

**Status: run 2026-12-24 (America/Los_Angeles) against the
deployment** (`POST /api/benchmark/material`, token-gated,
40 calls/day cap; cap used 40/40). 20 stratified images per
provider (glass 4, paper 4, cardboard 3, plastic 3, metal 3,
trash 3; seed-42 fixtures, paced 6.5s apart), scored with
`node eval/score.mjs --coarse`.

## Gemini — `gemini-3.5-flash-lite`

- n = 20, all 20 answered (HTTP 200).
- Coarse-material exact match **0.90** (18/20);
  micro P/R/F1 0.90, macro F1 0.883.
- Per class F1: cardboard 1.0, glass 1.0, metal 1.0,
  plastic 1.0, paper 0.80 (P 0.67, R 1.0), trash 0.50
  (P 1.0, R 0.33 — 2 of 3 trash items called paper).
- Latency: avg 1416 ms, p50 1176 ms, p95 1968 ms.

## Groq — `qwen/qwen3.8-27b`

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

Fixtures at run time: `eval/fixtures-trashnet.jsonl` — 150 rows
(25/class, seed 42), TrashNet coarse materials only.
Expanded 2026-12-24 to 300 rows (50/class, same seed 42;
the first 25/class are unchanged) for the next run — the
expanded set has not been run yet (quota), so results above
remain n=20/provider from the 150-row sample.
Predictions from this run: `eval/predictions-gemini.jsonl`,
`eval/predictions-groq.jsonl` (gitignored).

```
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-gemini.jsonl
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-groq.jsonl
```

Re-running live needs the owner token and a fresh day's
40-call cap (see `scripts/run-deployed-benchmark.mjs`).

## Limits

Coarse material only — no PET-vs-HDPE or aluminium-vs-steel
claim, no packaging-type/weight accuracy, n=20 is a smoke
benchmark with wide uncertainty, and verification
false-accept/reject still needs real completed-project photos.
Groq needs a re-run on a day its quota/backoff is clear
before any provider comparison is quoted.
