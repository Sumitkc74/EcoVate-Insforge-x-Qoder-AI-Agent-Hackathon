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

## Warnings (updated 2026-12-27)

- **Groq 300 partial:** reconciled 2026-12-29 at 186 recorded
  rows / 185 non-error, exact 0.812 partial (151/186,
  availability-confounded) in `eval/RESULTS.md`. The local
  `eval/predictions-groq-300.jsonl` keeps changing while the
  resume runs, so its hash/count drift from the committed
  manifest until the run finishes; regenerate the manifest and
  re-score strict (no `--allow-partial`) at 300/300 before
  quoting anything — and never as a provider comparison before
  then.
- Completed runs: Gemini held-out 300/300 (exact 0.913),
  Gemini disposal-prompt held-out re-run 300/300 (exact 0.887),
  Garbage Dataset v2 indoor-filtered 240/240 (exact 0.767),
  Gemini development 300/300 (exact 0.777 corrected),
  Gemini RealWaste 60/60 (exact 0.833, external online),
  disposal-guidance paired sample 96/96 ids (exact 0.927),
  disposal photo e2e online proxy (route exact 0.640
  TrashNet held-out, false-recyclable 0 — proxy gold, not
  independent disposal accuracy), disposal
  routes 117/117 cases (route exact 0.581 before the
  jurisdiction-aware routing change, 1.000 after —
  consistency check, oracle-material, not photo accuracy).
  Fixture overlap dev vs held-out: 0 ids.

## Workflow

1. Before quoting any number: `node scripts/eval-manifest.mjs --check`.
   Drift means the artifact changed; find out why before quoting.
2. After any benchmark run or resume: re-score, update
   `eval/RESULTS.md` (denominators, date, deployed commit), then
   regenerate the manifest in the same change.
3. Never commit predictions/fixtures to "fix" a drift warning.
   The hash is the provenance; the rows stay local.
