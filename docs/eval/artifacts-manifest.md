# Eval artifacts manifest

Problem: predictions and TrashNet fixtures are gitignored
(`.gitignore`: `/eval/data/`, `/eval/fixtures-trashnet*.jsonl`,
`/eval/predictions*.jsonl`) and must stay that way — but then a
reader of `eval/RESULTS.md` cannot confirm that the predictions
file on disk is the file that produced the published score, and a
resumed partial run can silently change the file under a stale
result. That second failure is live today (see Warnings).

Solution: commit identity, not content. `eval/artifacts-manifest.json`
records, per artifact: SHA-256, byte size, tracked/gitignored
status, and for JSONL files row count, unique/duplicate ids,
unparseable rows, provider/model tag counts, error rows,
empty-material rows, fixture class counts and sample seeds. It
contains no prediction rows, no fixture rows and no images.

## Run it

```
node scripts/eval-manifest.mjs           # regenerate eval/artifacts-manifest.json
node scripts/eval-manifest.mjs --check   # exit 1 on drift vs the committed manifest
node scripts/eval-manifest.mjs --stdout  # print, write nothing
```

No network, no AI calls, no quota. `--check` ignores
`repository.head_at_generation` (it necessarily predates the commit
that adds the manifest) and compares everything else. A missing
gitignored file is `present: false`, not an error: a fresh clone
has no predictions, and the manifest tells it exactly what — by
hash and count — it is missing.

## What it records about published runs

For each run in `eval/RESULTS.md`: date, model
(`gemini-3.5-flash-lite` / `qwen/qwen3.8-27b`), dataset
(`trashnet`), sample seed (42 development / 20261225 held-out),
attempted rows as published, fixture + predictions paths with
their current local row counts and SHA-256, and whether the local
predictions row count still matches the published denominator.
It also extracts what `eval/RESULTS.md` itself mentions (models,
seeds, fixture/prediction filenames) and checks the seed-42 vs
held-out fixture id overlap (must be 0).

**Commit ids: none recorded.** `eval/RESULTS.md` names no
deployed-code commit for any run, so the manifest sets
`deployed_commit: null` and `commit_ids_mentioned: []` rather than
inventing one. `repository.results_last_commit` is only the last
commit that touched the results doc — it does not identify the
prompt that ran. From the next run on, the run record must include
the deployed commit (`git rev-parse HEAD` of the deployment, per
`docs/benchmark-reproducibility.md`); a model name without a commit
does not identify the prompt.

## Warnings (generated 2026-12-26)

- **Groq 300 partial:** `eval/RESULTS.md` reports 57 attempted
  rows; `eval/predictions-groq-300.jsonl` now has **120 rows**
  (96 tagged `groq/qwen3.8-27b`, 24 error rows). The published
  partial numbers (exact 0.825 on 57) do not describe the current
  file. Do not quote either until the file is re-scored, RESULTS.md
  is updated with the new denominator, and the manifest is
  regenerated — and still not as a completed Groq 300 or a provider
  comparison (120/300, quota-selected).
- All other runs match their published denominators locally:
  Gemini held-out 300/300, Gemini development 300/300, both
  smokes 20/20. Fixture overlap dev vs held-out: 0 ids.

## Workflow

1. Before quoting any number: `node scripts/eval-manifest.mjs --check`.
   Drift means the artifact changed; find out why before quoting.
2. After any benchmark run or resume: re-score, update
   `eval/RESULTS.md` (denominators, date, deployed commit), then
   regenerate the manifest in the same change.
3. Never commit predictions/fixtures to "fix" a drift warning.
   The hash is the provenance; the rows stay local.
