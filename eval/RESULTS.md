# TrashNet benchmark results

**Status: not run yet (checked 2026-12-23).** No
`GEMINI_API_KEY` or `GROQ_API_KEY` is present in this
environment, so no live calls were made and no quota was spent.
No accuracy number exists yet — do not quote one.

## Prepared run

- Fixtures: `eval/fixtures-trashnet.jsonl` — 150 rows
  (25/class, seed 42), TrashNet coarse materials only
  (glass, paper, cardboard, plastic, metal, trash).
- Capped live run: 20 images/provider, stratified
  round-robin (glass 4, paper 4, cardboard 3, plastic 3,
  metal 3, trash 3), paced 6.5s apart.
- Models (script defaults): Gemini `gemini-3.8-flash`,
  Groq `qwen/qwen3.8-27b` — record the actual models used
  (`GEMINI_MODEL` / `GROQ_VISION_MODEL` may override).

## Run it on the deployment (preferred; keys stay in Vercel)

POST /api/benchmark/material is token-gated (X-Backup-Token,
same as backup/metrics) and hard-capped at 40 calls/day.
The runner sends the 20 stratified fixtures to each provider,
writes predictions and scores them:

```
ECOVATE_BACKUP_TOKEN=... ECOVATE_BENCHMARK_CONFIRM=spend \
  node scripts/run-deployed-benchmark.mjs --live
```

## Or locally (provider keys in env only, never on the command line)

```
ECOVATE_PROVIDER_COMPARE_CONFIRM=spend node scripts/provider-compare.mjs \
  --live --fixtures eval/fixtures-trashnet.jsonl --limit 20
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-gemini.jsonl
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-groq.jsonl
```

Then replace this file's status with: date, n per provider,
per-class precision/recall/F1, latency p50/p95, provider/model.

## Limits

Coarse material only — no PET-vs-HDPE or aluminium-vs-steel
claim, no packaging-type/weight accuracy, n=20 is a smoke
benchmark with wide uncertainty, and verification
false-accept/reject still needs real completed-project photos.
