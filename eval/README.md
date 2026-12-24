# Packaging-identification evaluation scaffold

No labels are invented here. To use:
1. Add rows to `fixtures.jsonl`: {"id","image","label":{"packaging_type":null,"materials":[]},"needs_labelling":true}
   A human fills `label` from the photo and sets `needs_labelling:false`.
2. Produce `predictions.jsonl`: {"id","packaging_type","materials":[]} from the model under test.
   Optional provider fields {"provider","model","latency_ms"} add a
   per-provider breakdown to the score output.
3. Run: `node eval/score.mjs eval/fixtures.jsonl eval/predictions.jsonl`
Rows still needing labelling are skipped and counted. Report n with every score.

The scorer reports packaging accuracy, materials exact-match,
per-material precision/recall/F1 (with support), materials
micro/macro F1, the packaging confusion map, and latency
percentiles when predictions carry `latency_ms`.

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

Note: a concatenated file scores every prediction row, so the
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
node scripts/trashnet-eval.mjs --fixtures --per-class 25 --seed 42
node scripts/trashnet-eval.mjs --smoke      # scoring pipeline, no AI
```

Fixtures carry coarse material labels only (no packaging type,
weight or proportions), so score with `--coarse`, which collapses
EcoVate materials (PET/HDPE/mixed plastic -> plastic,
aluminum/steel -> metal, unknown/empty -> trash):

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
