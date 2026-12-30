# Packaging-identification evaluation scaffold

No labels are invented here. To use:
1. Add rows to `fixtures.jsonl`: {"id","image","label":{"packaging_type":null,"materials":[]},"needs_labelling":true}
   A human fills `label` from the photo and sets `needs_labelling:false`.
2. Produce `predictions.jsonl`: {"id","packaging_type","materials":[]} from the model under test.
   Optional provider fields {"provider","model","latency_ms"} add a
   per-provider breakdown to the score output.
3. Run: `node eval/score.mjs eval/fixtures.jsonl eval/predictions.jsonl`
Rows still needing labelling are skipped and counted. Report n with every score.

The scorer reports packaging accuracy, materials exact-match
(over attempted rows and over valid answers, each with a Wilson
95% interval), per-material precision/recall/F1 (with support),
materials micro/macro F1 (zero classes included at F1 0), the
packaging confusion map, a material confusion matrix, outcome
counts, and latency percentiles when predictions carry
`latency_ms`. Outcome categories stay separate: valid
(correct/incorrect), uncertain (explicit unknown), missing
material (empty answer), provider failure (error row), and
missing (labelled fixture with no prediction row). Empty or
unknown is never scored as trash — trash is a positive
non-recyclable claim. The scorer is strict by default:
duplicate rows (same id+provider), unknown prediction ids, and
labelled fixtures missing a prediction from any provider
present are rejected (exit 2, no score). `--allow-partial`
scores a run still in progress, flagged `completeness.partial`;
duplicates/unknown ids are still rejected. The disposal scorer
(`eval/disposal-eval.mjs`) follows the same rule.

## Comparing providers

`scripts/provider-compare.mjs` produces prediction rows from
Gemini and/or Groq for the labelled fixtures. It is a dry run
by default — it prints the plan (fixtures, providers, models,
call count, whether keys are present) and makes no network
calls and spends no quota:

```
node scripts/provider-compare.mjs
node scripts/provider-compare.mjs --providers groq --limit 5
```

A live run needs both `--live` and
`ECOVATE_PROVIDER_COMPARE_CONFIRM=spend`, plus `GEMINI_API_KEY`
and/or `GROQ_API_KEY` in the environment (never on the command
line). It writes `eval/predictions-<provider>.jsonl` (override
with `--out-dir`), capped at 20 fixtures per run. Score each
file, or concatenate them — the `provider`/`model` fields keep
the breakdown separate:

```
ECOVATE_PROVIDER_COMPARE_CONFIRM=spend node scripts/provider-compare.mjs --live
cat eval/predictions-gemini.jsonl eval/predictions-groq.jsonl > /tmp/predictions.jsonl
node eval/score.mjs eval/fixtures.jsonl /tmp/predictions.jsonl
```

Note: a concatenated file scores every (deduplicated) prediction row, so the
headline `labelled` counts rows (fixtures x providers) and
pools providers; `by_provider` is the per-provider comparison.
Score each provider file separately for single-provider
headline numbers.

## TrashNet benchmark (coarse materials)

[TrashNet](https://github.com/garythung/trashnet) (Thung & Yang,
Stanford CS229) — 2,527 resized photos, six coarse classes
(glass, paper, cardboard, plastic, metal, trash). Licence: MIT
(repository and Hugging Face dataset card); cite the repository
when publishing numbers. Images download into gitignored
`eval/data/` and are never committed.

```
node scripts/trashnet-eval.mjs              # dry-run plan
node scripts/trashnet-eval.mjs --download   # ~43 MB resized zip
node scripts/trashnet-eval.mjs --fixtures --per-class 50 --seed 42
node scripts/trashnet-eval.mjs --smoke      # scoring pipeline, no AI
```

Each fixture row also carries provenance metadata (extra fields
that `eval/score.mjs` and `scripts/provider-compare.mjs` ignore):

- `dataset`: `"trashnet"`; `dataset_licence`: `"MIT"`.
- `label_provenance`: `"folder class (Thung & Yang)"` — the label
  is the dataset folder the image came from, not a human
  re-labelling.
- `coarse_only`: `true` — coarse material only, no packaging
  type, weight, proportions or verify outcome.
- `sample_seed` / `per_class`: the seed and per-class count the
  sample was generated with (defaults 42 / 50; 300 fixtures, 50/class).
- `class_counts_total`: known full-dataset totals per class
  (glass 501, paper 594, cardboard 403, plastic 482, metal 410,
  trash 137; 2,527 total) — source-dataset size, not sample size.
- `image_dimensions_note`: `"512x384 resized"`.
- `split`: `"sample"` — a seeded stratified sample, not an
  official TrashNet train/test split; do not report it as one.

Held-out rule: the seed-42 300 fixtures informed the
trash/unknown prompt fix (2026-12-25), so they are a
development sample for that prompt, not a held-out test.
Measure prompt changes on disjoint TrashNet images — generate
fixtures with a different seed and exclude every id in
`fixtures-trashnet.jsonl` (a different seed alone can resample
the same images) — and do not tune the prompt on the held-out
set. Report which split a number came from.

`--fixtures` also writes the committed `eval/trashnet-manifest.json`
(dataset name, licence, citation, source/download URLs, class
totals, sample seed, per-class and generated counts; no images),
so the sample is reproducible without committing fixtures or data.

Fixtures carry coarse material labels only (no packaging type,
weight or proportions), so score with `--coarse`, which collapses
EcoVate materials (PET/HDPE/mixed plastic -> plastic,
aluminum/steel -> metal; unknown/empty stays an abstention,
never trash):

```
ECOVATE_PROVIDER_COMPARE_CONFIRM=spend node scripts/provider-compare.mjs \
  --live --fixtures eval/fixtures-trashnet.jsonl --limit 20
node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-groq.jsonl
```

Report n, per-class precision/recall/F1, provider/model, date and
sample seed. Do not claim PET-vs-HDPE or aluminium-vs-steel
accuracy from TrashNet, and do not pool it with human-labelled
EcoVate fixtures. Verification false-accept/reject still needs
real completed-project photos — no public dataset covers that.

## Groq 300 (resumable, partial — 220 recorded / 219 non-error 2026-12-29)

`scripts/run-groq-300.mjs` runs all 300 TrashNet fixtures
through Groq on the deployed benchmark route, in the same
stratified order as the Gemini 300 run, appending each row to
`eval/predictions-groq-300.jsonl` as it lands. Restarting
skips recorded fixtures; error rows are retried; a 401/429
stops without recording that fixture. Dry run by default:

```
node scripts/run-groq-300.mjs              # plan, no calls
node scripts/run-groq-300.mjs --score-only # score recorded rows
ECOVATE_BENCHMARK_CONFIRM=spend node scripts/run-groq-300.mjs --live
```

Cap note: the route caps `BENCHMARK_DAILY_CAP` calls per
rolling 24h, default 40 in Vercel. One 300-call run needs the
owner to temporarily raise it there (e.g. 340), redeploy, run,
then remove it to restore 40 — the runner changes no env.
Without that it stops at the 429 and resumes on later days
(~8 days at 40/day); `--max-calls 40` chunks deliberately.
Reconciled 2026-12-29: 220 recorded rows, 219 non-error
(1 error row retried on resume), exact 0.831 partial
(182/219, availability-confounded; 81 remain) — still in
progress, stopped after repeated Groq 503s despite
60–180s backoff at 10s pace (cap 120/1000 at last
success, not the blocker);
see `eval/RESULTS.md`. Score the in-progress file only with
`--allow-partial` (the runner does); strict scoring rejects it
until 300/300. Do not quote the partial file or the 20-row
smoke file as a completed Groq 300 result, and do not quote a
provider comparison until the run completes. The held-out
Gemini 300 (disjoint fixtures, fixed prompt, exact 0.913) and
the disposal-prompt re-run on the same held-out fixtures
(exact 0.887) are also recorded in `eval/RESULTS.md`.

## Artifacts manifest, thresholds, protocols

`docs/eval/` holds the measurable layer around these runs:
`artifacts-manifest.md` (hashes/counts identifying the gitignored
fixtures/predictions without committing them — run
`node scripts/eval-manifest.mjs --check` before quoting a number;
note the Groq partial file keeps growing while the resume
runs — regenerate after it finishes),
`acceptance-thresholds.md` (shipped lib constants mirrored in
`eval/thresholds.mjs`, plus proposed — not owner-approved —
pass/fail gates), and the household smartphone-photo and weights
validation protocols (both protocol-only; no such data exists yet).

## Comparing prompt versions (paired)

`eval/compare-prompt-versions.mjs` compares two complete
prediction files on the same labelled fixtures, paired by id:
exact match + Wilson CI per version, the difference, the 2x2
table (both correct / baseline only / candidate only / both
wrong), an exact two-sided McNemar p-value on the discordant
pairs, per-class exact recall, and the regression/improvement
id lists. Missing, duplicate, or unknown rows in either file
are rejected — there is no `--allow-partial`, because a paired
comparison needs both runs complete. Provenance (provider,
model, `prompt_version`, deployed commit, date) is read from
each file's `.run.json` sidecar; missing/identical prompt
versions or differing models warn, and `--require-provenance`
makes those warnings a rejection. Record the prompt version
with `scripts/eval-run-record.mjs --prompt-version <version|null>`
when a run finishes. Example (pre-disposal vs disposal prompt,
same held-out 300): exact 0.913 → 0.887, discordant 15 vs 7,
McNemar p = 0.134 — see `eval/RESULTS.md`.

## Disposal photo e2e (online proxy) and prompt mapping

`npx tsx eval/disposal-photo-e2e.mjs --fixtures <fixtures>
--predictions <predictions> [--labels <labels>]` runs recorded
deployed-vision predictions through the current production
disposal engine and scores route/recyclable. Without
`--labels`, gold is the coarse-label proxy (trash → general
waste, else recycle) — not independent disposal accuracy and
not household performance. See
`docs/eval/disposal-photo-protocol.md` and the recorded runs
in `eval/RESULTS.md`.

Independent-dataset search and reserve: `eval/disposal-reserve/`
records the 2026-12-28 search for an online photo dataset with
a clear licence and per-photo jurisdiction-based disposal-route
labels independent of EcoVate (none found meeting all criteria;
the independent gate stays unmet) and specifies a fresh
untouched TrashNet reserve (150 unused images, 25/class,
seed 20261228, coarse-label proxy only, never evaluated). The
reserve was frozen 2026-12-29 (`eval/disposal-reserve/manifest.json`,
per-image hashes, zero id/hash overlap verified, 1 near-duplicate
skip recorded, never evaluated). It is not
independent disposal accuracy.

Prompt `physical-observation-v1` (2026-12-27; paired-96
measured 2026-12-28, exact 0.844 vs 0.927 prior prompt,
McNemar p=0.039 — see `eval/RESULTS.md`) was reverted the
same day to the prior disposal-guidance prompt
(`disposal-guidance-v1-revert`): the model again answers
material (incl. "trash" on positive residual evidence) /
condition / recyclable, parsed through the kept
observation parser; disposal routes from the engine. Partial scores report completed and all-expected
accuracy (missing counted); disposal rows are schema-validated
(route enum, recyclable boolean/null) before scoring.
