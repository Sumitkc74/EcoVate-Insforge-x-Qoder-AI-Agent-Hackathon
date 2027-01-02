# TrashNet benchmark results

Coarse material only (glass, paper, cardboard, plastic, metal,
trash; 50/class in each 300 set). No PET-vs-HDPE,
aluminium-vs-steel, packaging-type, weight, or verification
claim follows from these runs. All runs were against the
deployment (`POST /api/benchmark/material`, token-gated),
scored with `node eval/score.mjs --coarse` (strict by
default since 2026-12-27: missing/duplicate/unknown
prediction rows are rejected; a partial run is scored only
with explicit `--allow-partial` and flagged partial).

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
| Gemini disposal-prompt held-out 300 (full re-run, held-out fixtures reused) | 2026-12-26/27 | `gemini-3.5-flash-lite` | 300 | 0.887 (266/300) | 0.917 (266/290) | 0.902 | 290/300 (0.967) | 0 in final file (2 first-attempt 503s, retried) |
| Gemini disposal-guidance prompt paired sample | 2026-12-27 | `gemini-3.5-flash-lite` | 96 (same ids as disposal sample) | 0.927 (89/96) | 0.947 (89/94) | 0.936 | 94/96 | 0 |
| Gemini `physical-observation-v1` paired sample | 2026-12-28 | `gemini-3.5-flash-lite` | 96 (same ids as disposal-guidance sample) | 0.844 (81/96) | 0.880 (81/92) | 0.867 | 92/96 | 0 |
| Gemini Garbage Dataset v2 indoor-filtered 240 (external, not household) | 2026-12-26 | `gemini-3.5-flash-lite` | 240 | 0.767 (184/240) | 0.786 (184/234) | 0.777 | 234/240 (0.975) | 0 |
| Gemini RealWaste residential-waste 60 (external online, not household) | 2026-12-27 | `gemini-3.5-flash-lite` | 60 | 0.833 (50/60) | 0.877 (50/57) | 0.856 | 57/60 (0.950) | 3 |
| Groq 300 (**partial, do not quote as final**) | 2026-12-29–2027-01-01 | `qwen/qwen3.8-27b` | 238 of 300 recorded (237 non-error + 1 error row, incl. missing-material/uncertain) | 0.835 (198/237) | 0.876 (198/226) | 0.854 | 226/237 | 1 in file (503, retried on resume); attempt log 36 attempts, 18 provider errors |
| Disposal routes, oracle-material (rule-derived gold, not photos) | 2026-12-27 | `assessDisposal` logic | 117 cases | route exact 0.581 (68/117) before → 1.000 (117/117) after jurisdiction-aware routing (consistency check) | recyclable exact 0.632 → 1.000 | — | false-recyclable 37 → 0 | — |
| Gemini smoke 20 (superseded) | 2026-12-24 | `gemini-3.5-flash-lite` | 20 | 0.850 (17/20) | 0.895 (17/19) | 0.800 | 19/20 (0.950) | 0 |
| Groq smoke 20 (reliability only) | 2026-12-24 | `qwen/qwen3.8-27b` | 20 | 0.150 (3/20) | 3/3, too small to quote | 0.217 | 3/20 (0.150) | 17 |

The Gemini 300 and held-out 300 are **not** a clean
before/after: the first run's prompt had no "trash" option
(see below), the held-out run used the fixed prompt, and the
image sets differ. The held-out set is disjoint from the
seed-42 fixtures that informed the fix, so 0.913 is the
full-300 number to quote on TrashNet — with the
prompt-change confound stated, and noting it predates the
disposal prompt (full 300 re-run below, exact 0.887 on the
same held-out images).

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
were measured before this change. The disposal prompt was
re-run on the full held-out 300 on 2026-12-26/27 (next
section): exact 0.887 (266/300), below the pre-disposal
0.913 on the same images, mostly trash→contaminated-paper
relabelling — quote the two numbers with their prompts, not
one in place of the other.

**Cap history:** `BENCHMARK_DAILY_CAP` was deleted from
Vercel Production 2026-12-25 (default 40/day restored), then
temporarily raised to 1000 again for the 2026-12-26/27
disposal-prompt re-run (641/1000 claimed in the shared
window at that run's last call). Restore 40/day (delete
the env var and redeploy) once benchmark work is done — do not leave 1000
in place.

**Prompt `physical-observation-v1` (2026-12-27; paired-96
measured 2026-12-28, exact 0.844 — see below) was REVERTED
2026-12-28** to the prior disposal-guidance prompt wording/
schema, shipped as `disposal-guidance-v1-revert` (the
wording that scored paired-96 exact 0.927); review-18
observation parser/disposal engine kept, a model "trash"
answer is again a positive residual read. The paired-96 is
a tuning-adjacent regression check, not a fresh
generalization claim, and release certification
(`eval/check-thresholds.mjs --release-cert`) rejects
artifacts whose prompt version is not the shipped one.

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

## Gemini disposal-prompt held-out 300 — 2026-12-26/27 (full re-run)

Taxonomy note (2026-12-27): this run's disposal output used the
retired combined compost/general route value. The predictions
file and the counts below have been migrated to the split
taxonomy (`compost` for its 7 contaminated paper/cardboard
rows; `general_waste` and `retail_drop_off` are now separate
routes). Material scores are unchanged; the route name in this
section is the migrated name, not the string the run emitted.

Re-evaluation after the material-vs-disposal prompt change
(contaminated paper/cardboard keeps its physical material,
recyclable=false), completed to the full held-out set: all
300 of `eval/fixtures-trashnet-heldout.jsonl` (50/class),
predictions `eval/predictions-gemini-disposal-20261226.jsonl`
(gitignored), run record
`eval/predictions-gemini-disposal-20261226.run.json`. The
first 96 (16/class, stratified round-robin order) were run
2026-12-26 as a sample (exact 0.917, 88/96); the remaining
204 were run 2026-12-27 in the same order, paced 7.5s, model
`gemini-3.5-flash-lite` throughout. Benchmark cap was
temporarily 1000 (641/1000 claimed in the shared rolling
window at this run's last call, with a Groq run concurrent
on the other provider). Responses carried
`condition`/`recyclable`/`disposal_recommendation`,
confirming the disposal prompt was the deployed one. The
deployed commit could not be verified from the live site
(no version/commit endpoint or header), so the run record
has `deployed_commit: null` and records the local head
instead — do not claim this run measured a specific commit.

### Accuracy (n=300 attempted, 50/class)

- Exact **0.887** (266/300 attempted [share of all 300
  images whose coarse material matched the label, counting
  abstentions and failures as misses]; Wilson 95% CI
  0.846–0.918); valid-only **0.917** (266/290 [share correct
  among rows where the model gave a concrete material]).
- Micro precision/recall/F1 0.917 / 0.887 / 0.902;
  macro F1 **0.902** [unweighted mean of the 6 per-class F1
  scores, so every class counts equally] over 6 classes.
- Per class (support 50 each; precision [of rows predicted
  as this class, share truly this class], recall [of rows
  truly this class, share predicted as this class]):

  | Class | Precision | Recall | F1 | Predicted |
  | --- | ---: | ---: | ---: | ---: |
  | cardboard | 0.957 | 0.900 | 0.928 | 47 |
  | glass | 0.980 | 0.960 | 0.970 | 49 |
  | metal | 1.000 | 0.880 | 0.936 | 44 |
  | paper | 0.863 | 0.880 | 0.871 | 51 |
  | plastic | 0.920 | 0.920 | 0.920 | 50 |
  | trash | 0.796 | 0.780 | 0.788 | 49 |

- Confusion matrix (rows = gold, columns = predicted;
  "missing" = missing-material abstention):

  | Gold \ Pred | cardboard | glass | metal | paper | plastic | trash | unknown | missing | failure |
  | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
  | cardboard | 45 | 0 | 0 | 0 | 0 | 2 | 2 | 1 | 0 |
  | glass | 0 | 48 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
  | metal | 1 | 0 | 44 | 0 | 0 | 1 | 2 | 2 | 0 |
  | paper | 0 | 0 | 0 | 44 | 0 | 4 | 0 | 1 | 0 |
  | plastic | 0 | 1 | 0 | 0 | 46 | 3 | 0 | 0 | 0 |
  | trash | 0 | 0 | 0 | 7 | 2 | 39 | 1 | 1 | 0 |

### Trash recall investigation

Trash recall is **0.780** (39/50; Wilson 95% CI 0.648–0.872),
down from 0.920 (46/50) pre-disposal. The 96-image sample's
0.750 (12/16) was not a small-sample fluke: the remaining
204 scored 27/34 = 0.794 on trash. The 11 trash misses are
paper 7, plastic 2, unknown 1, missing-material 1. The
mechanism is mostly the intended material/disposal
separation colliding with TrashNet's label definition: 5 of
the 7 trash→paper misses were called contaminated paper
with recyclable=false and compost — the
physical material is plausibly paper and the disposal advice
is still non-recycling, but TrashNet's gold label is "trash",
so coarse scoring counts them wrong (and they drag paper
precision to 0.863). The pre-disposal prompt called 6 of
those 7 "trash". Overall, gold-trash rows got a
non-recycling disposal recommendation in 44/50 cases
(general_waste 39, compost 5; recycle 4,
unknown 2) even though only 39/50 matched the material
label — that is an observation about disposal output, not a
scored accuracy, since TrashNet has no disposal ground
truth. Quote trash recall as 0.780 under TrashNet labels;
do not silently re-score contaminated paper as trash.

### Paired prompt comparison (pre-disposal vs disposal)

`node eval/compare-prompt-versions.mjs --coarse` on the same
held-out 300 (both files complete; missing/duplicate rows
would be rejected): exact 0.913 (274/300) → 0.887 (266/300),
difference −0.027. Paired by fixture: both correct 259,
pre-disposal only 15, disposal only 7, both wrong 19 —
discordant pairs 15 vs 7, exact McNemar two-sided
p = 0.134, so the overall drop is **not statistically
significant** at n=300; do not quote it as a proven
regression. Per-class exact recall movement is concentrated
in trash (0.920 → 0.780), partly offset by plastic
(0.880 → 0.920). Neither run recorded a prompt version in
its sidecar, so the prompts are identified by file/label
only; future runs record `--prompt-version`.

### Availability and latency

- Final file: **290 valid** (266 correct, 24 incorrect),
  **5 uncertain**, **5 missing-material**, **0 provider
  failures** of 300 (valid rate 290/300 = 0.967; Wilson 95%
  CI 0.940–0.982).
- First-attempt availability is lower: the Dec 26 sample had
  0 failures in 96, but the Dec 27 completion had **2 HTTP
  503s in 204 first attempts** (both retried successfully),
  so first-attempt valid rate was 288/300 = 0.960 and
  first-attempt provider failures were 2/300. The final-file
  0 failures is after retries.
- Latency (final rows; the 2 retried rows carry their retry
  latency): all 300 avg 1620 ms, p50 1281 ms, p95 3339 ms;
  valid only (n=290) avg 1596 ms, p50 1263 ms, p95 3208 ms.

### Paired comparison vs pre-disposal held-out (same 300 ids)

Against `eval/predictions-gemini-heldout.jsonl` (2026-12-25,
exact 0.913, valid-only 0.942, macro F1 0.928) on identical
fixture ids: both correct 259, disposal-only correct 7,
pre-disposal-only correct 15, neither 19 — a net −8 rows
(−2.7 percentage points exact; McNemar exact p = 0.134 on
22 discordant pairs, so the overall drop is not significant
at 0.05, but it is concentrated: trash 46→39 correct, paper
46→44, metal 45→44, plastic 44→46, cardboard and glass
unchanged). Valid answers were 290 vs 291; the disposal run
split its 10 non-valid rows 5 uncertain / 5 missing-material
vs 0 / 9 pre-disposal. Reading: on TrashNet labels the
disposal prompt costs material exact-match, almost entirely
through trash→contaminated-paper relabelling; whether that
is a real-world regression depends on whether physical
material + non-recycling disposal is the desired output,
which TrashNet cannot judge.

Caveats: this reuses the held-out fixtures for a second
full measurement (the prompt was not tuned on them, but
repeated measurement erodes held-out purity — this is no
longer a pristine held-out estimate for the disposal
prompt), the run spans two sessions (Dec 26 sample + Dec 27
completion) on a hosted model that can change, and the
deployed commit is unverified (see above). Quote as
"disposal-prompt held-out re-run, exact 0.887 (266/300)",
with the reuse caveat; the pre-disposal 0.913 remains the
number for the old prompt on the same images.

Condition/disposal behaviour (no TrashNet ground truth for
condition, so this is observation, not accuracy): condition
clean 239, mixed_materials 34, contaminated 20, unknown 7;
recyclable true 226, false 56, null 18; disposal recycle
226, general_waste 49, unknown 10, check_local_rules 8,
compost 7. Gold-trash rows were mostly
mixed_materials (23) or contaminated (11) by condition. The
intended separation was observed on gold paper/cardboard:
2 contaminated rows kept their physical material with
recyclable=false / compost instead of
becoming "trash".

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

## Gemini disposal-guidance prompt — paired 96, 2026-12-27

After the checklist batch deployed (live `/api/version`
verified commit `956130a`), the improved disposal-guidance
prompt was evaluated on the **same 96 held-out ids**
(16/class) as the 2026-12-26 disposal sample, paced 7.5s,
predictions `eval/predictions-gemini-prompt2-paired96.jsonl`
(gitignored). Exact **0.927** [share matching label,
abstentions as misses] (89/96) vs **0.917** (88/96) for the
previous prompt on identical ids; valid-only **0.947**
(89/94) vs 0.946 (88/93); 2 missing-material, 0 provider
failures. Discordant pairs 3 new-only correct vs 2 old-only
correct, McNemar exact p=1.0 — **no measurable material-
accuracy change** on this paired sample; the held-out set
is tuning-adjacent by now, so this is a regression check,
not a fresh generalization claim. Per-class correct /16:
glass 16, metal 16, paper 16, cardboard 14, plastic 14,
trash 13. Latency valid-only avg 2249 ms, p50 1481,
p95 6460.

## Gemini physical-observation-v1 — paired 96, 2026-12-28

Deployed commit `2ad78c7` (live `/api/version` verified),
prompt_version `physical-observation-v1` on all 96 rows,
model `gemini-3.5-flash-lite`, paced 7.5s, cap 536/1000 at
last call, predictions
`eval/predictions-gemini-physical-paired96.jsonl`
(gitignored) with run record beside it. Same 96 held-out ids
(16/class, same order) as the disposal-guidance paired sample
above. Exact **0.844** [share of all 96 images whose coarse
material matched the label, uncertain counted as misses]
(81/96, Wilson 95% CI 0.758–0.903) vs **0.927** (89/96) for
the previous prompt on identical ids; valid-only **0.880**
[share correct among concrete material answers] (81/92) vs
0.947 (89/94); macro F1 **0.867** [unweighted mean of the 6
per-class precision/recall balances] vs 0.936. Outcomes: 92
valid (81 correct, 11 incorrect), 4 uncertain, 0
missing-material, **0 provider failures**. Discordant pairs
2 new-only correct vs 10 old-only correct, McNemar exact
p=0.039 — a measurable regression on this paired sample.
Per-class correct /16: glass 16, cardboard 15, metal 14,
plastic 13, paper 12, trash 11. Main movements: paper→trash
4 (mixed/soiled fibre mapping), metal→trash 2, trash→plastic
3 and trash→unknown 2. The held-out set is tuning-adjacent by
now, so this is a regression check, not a fresh
generalization claim; no full-300 run of this prompt exists
yet. Latency valid-only avg 1419 ms, p50 1304, p95 2215.
**Decision (owner, 2026-12-28): revert.** Prior prompt
wording/schema restored verbatim as
`disposal-guidance-v1-revert`; review-18 code kept.

## Groq 300 — partial, reconciled 2027-01-01 (provider 503s)

**Not a completed run. Do not quote these as Groq accuracy
or as a provider comparison.** Cumulative recorded:
238 rows in `eval/predictions-groq-300.jsonl`
(gitignored, resumable; error rows are dropped and retried
on resume, so the file currently holds 1 error row),
237 non-error, against seed-42 fixtures in stratified
order — roughly class-balanced, but the first part of the
order, not a random sample of the 300. 63 non-error rows
remain to finish.
Legs 2026-12-28: 135 → 177 → 182 non-error.
Legs 2026-12-29: 182 → 185 → 215 → 218 → 219 non-error.
Bounded legs 2026-12-30 (review-19): 219 → 221 → 223
non-error, two legs capped at 30/20 calls, paced 10s via
the connector surrogate token, each stopped by repeated
HTTP 503; benchmark cap 229/1000 at last success, not the
blocker. Bounded leg 2026-12-30 (owner-requested): 223 →
225 non-error, capped at 30 calls, paced 10s, stopped by
repeated HTTP 503 after 4 calls; benchmark cap 233/1000 at
last success, not the blocker. The attempt log for these legs
(`eval/predictions-groq-300.jsonl.attempts.jsonl`, anchor
in the committed run manifest
`eval/predictions-groq-300.jsonl.manifest.json`) records
16 attempts: 8 success, 8 provider_error — attempt
success 8/16 in these bounded sessions, reported
separately from classification. Bounded assessment: do
not keep retrying indefinitely to finish; resume only in
bounded legs, and the fallback-availability finding stands
whether or not the 300 completes. Bounded leg 2026-12-30 (review-16): 225 → 227
non-error, capped at 30 calls, paced 10s, stopped by
repeated HTTP 503 after 4 calls; benchmark cap 146/1000
at last success (new daily window), not the blocker.
These 4 attempts are the first attributed in the log
(deployed `c661440`, prompt
`disposal-guidance-v2-item-form`); the manifest records
12/16 attempts unattributed rather than pooling them
under that deployment. Bounded leg 2026-12-31
(owner-requested resume): 227 → 229 non-error, capped
at 30 calls, paced 10s, stopped by repeated HTTP 503
after 4 calls; benchmark cap 168/1000 at last success,
not the blocker. Partial exact
**0.830** [non-error recorded rows matching label]
(190/229), valid-only **0.872** [usable concrete
predictions correct] (190/218), macro F1 **0.849**
[per-class precision/recall balance averaged equally].
Bounded leg 2026-12-31 (owner-requested resume, second):
229 → 231 non-error, capped at 30 calls, paced 10s,
stopped by repeated HTTP 503 after 4 calls; benchmark
cap 164/1000 at last success, not the blocker. Partial
exact **0.831** [non-error recorded rows matching label]
(192/231), valid-only **0.873** [usable concrete
predictions correct] (192/220), macro F1 **0.850**
[per-class precision/recall balance averaged equally].
Attempt log then 24 attempts: 12 success, 12
provider_error, head_hash `ca078e79...` anchored in
the run manifest; 12/24 attempts attributed (deployed
`c661440`/`f66418a`/`84cfd6b`, prompt
`disposal-guidance-v2-item-form`), 12 unattributed.
Bounded leg 2027-01-01 (owner-requested resume):
233 → 235 non-error, capped at 30 calls, paced 10s,
stopped by repeated HTTP 503 after 4 calls; benchmark
cap 2/1000 at last success (new daily window), not the
blocker. Partial exact **0.834** [non-error recorded
rows matching label] (196/235), valid-only **0.875**
[usable concrete predictions correct] (196/224), macro
F1 **0.853** [per-class precision/recall balance
averaged equally]. Attempt log now 32 attempts: 16
success, 16 provider_error, head_hash `6db1fd09...`
anchored in the run manifest; 20/32 attempts attributed
(deployed `c661440`/`f66418a`/`84cfd6b`/`221ad03`/
`6cedcbc`, prompt `disposal-guidance-v2-item-form`),
12 unattributed.
Bounded leg 2027-01-01 (owner-requested resume, second):
235 → 237 non-error, capped at 30 calls, paced 10s,
stopped by repeated HTTP 503 after 4 calls; benchmark
cap 6/1000 at last success, not the blocker. Partial
exact **0.835** [non-error recorded rows matching label]
(198/237), valid-only **0.876** [usable concrete
predictions correct] (198/226), macro F1 **0.854**
[per-class precision/recall balance averaged equally].
Attempt log now 36 attempts: 18 success, 18
provider_error, head_hash `08e8cd82...` anchored in the
run manifest; 24/36 attempts attributed (deployed
`c661440`/`f66418a`/`84cfd6b`/`221ad03`/`6cedcbc`/
`f156c98`, prompt `disposal-guidance-v2-item-form`),
12 unattributed.
Bounded leg 2026-12-31 (owner-requested resume, third):
231 → 233 non-error, capped at 30 calls, paced 10s,
stopped by repeated HTTP 503 after 4 calls; benchmark
cap 480/1000 at last success, not the blocker. Partial
exact **0.833** [non-error recorded rows matching label]
(194/233), valid-only **0.874** [usable concrete
predictions correct] (194/222), macro F1 **0.852**
[per-class precision/recall balance averaged equally].
Attempt log now 28 attempts: 14 success, 14
provider_error, head_hash `7c975622...` anchored in
the run manifest; 16/28 attempts attributed (deployed
`c661440`/`f66418a`/`84cfd6b`/`221ad03`, prompt
`disposal-guidance-v2-item-form`), 12 unattributed.

### Accuracy (partial, n=237 non-error recorded, reconciled 2027-01-01)

- Exact **0.835** [share of non-error recorded rows
  matching the label] (198/237); valid-only **0.876**
  [accuracy among usable concrete predictions] (198/226);
  macro F1 **0.854** [average per-class precision/recall
  balance]; 28 incorrect, 10 missing-material, 1 uncertain,
  1 provider failure in file (503, retried on resume).
  Per-class table below is the 2026-12-29 n=219 snapshot.
  Availability-confounded: not Groq accuracy, no provider
  comparison until the same 300 complete.
- Per class (support = recorded rows in that class):

  | Class | Support | Precision | Recall | F1 | Predicted |
  | --- | ---: | ---: | ---: | ---: | ---: |
  | cardboard | 37 | 0.919 | 0.919 | 0.919 | 37 |
  | glass | 37 | 0.902 | 1.000 | 0.949 | 41 |
  | metal | 36 | 1.000 | 0.806 | 0.892 | 29 |
  | paper | 37 | 0.875 | 0.757 | 0.812 | 32 |
  | plastic | 36 | 0.966 | 0.778 | 0.862 | 29 |
  | trash | 36 | 0.650 | 0.722 | 0.684 | 40 |

### Availability and latency (partial, reconciled 2027-01-01)

- **226 valid** (198 correct, 28 incorrect), **10
  missing-material**, **1 uncertain**, **1 provider
  failure in file** of 238 recorded; many 503s were
  retried across resumes. Honest statement: Groq could
  not complete 300 calls across 2026-12-25–2027-01-01; cause
  (quota vs capacity) unconfirmed. Attempt-log anchor:
  36 attempts, head_hash
  `08e8cd82bea4a98d2dd4d714e14e061f2a8019104d39679b03a9ce186e9c21f2`
  (2026-12-30/31 legs only; earlier legs predate the log).
- Latency valid-only (n=226): avg 852 ms, p50 783 ms,
  p95 1381 ms. Not comparable to Gemini until complete.

## Disposal routes — rule-derived gold, oracle-material, 2026-12-27

117 item+condition cases in `eval/disposal/labels.jsonl`,
gold labels transcribed/derived from official guidance
fetched live 2026-12-27 (Seattle 36, Bellevue 30, Portland
32, King County 19; every row cites source URL + evidence).
**Not human-labelled photos and not model output**; no label
comes from EcoVate's own rules. Predictions
(`eval/disposal/predictions-assessdisposal-oracle.jsonl`)
feed each row's stated material+condition into
`assessDisposal` logic — perfect recognition, jurisdiction-
blind — isolating disposal logic from vision errors.
Reproduce: `node eval/disposal-eval.mjs
eval/disposal/labels.jsonl
eval/disposal/predictions-assessdisposal-oracle.jsonl`.

- Route exact **0.581** [share of cases with the exact gold
  disposal route] (68/117); recyclable exact **0.632**
  [share with correct curbside-recyclable yes/no] (74/117);
  **false-recyclable 37** [predicted recyclable where gold
  says not curbside-accepted].
- By gold route: recycle 53/54, compost/general 11/13,
  check-local 4/10, general waste 0/21, specialist 0/19.
  By jurisdiction: Bellevue 26/30, Seattle 19/36,
  Portland 16/32, King County 7/19.
- Structural finding: `assessDisposal` never emits
  specialist collection, emits general waste only for
  material `trash`, and calls every clean item recyclable —
  material+condition alone cannot express official routes;
  item type + jurisdiction are needed. Route-balanced set,
  so 0.581 is **not** real-world disposal accuracy and must
  not be quoted as such. Full method/caveats:
  `eval/disposal/README.md`. A human-labelled photo set is
  still needed for end-to-end disposal accuracy.
- After (2026-12-27, jurisdiction-aware item-level routing):
  route exact **1.000** (117/117), recyclable exact 1.000,
  false-recyclable 0 on the same oracle-material set. The
  production rules now encode the same sourced guides the
  gold was derived from, so this is a consistency/regression
  check that the encoding is faithful when item and
  jurisdiction are known — **not** independent disposal
  accuracy, and it says nothing about vision identification
  errors. Quote it only with that caveat.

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

## Disposal photo e2e — online proxy, 2026-12-27

End-to-end chain (recorded deployed-vision predictions →
current production disposal engine, schema-validated per row)
scored against a **coarse-label proxy** gold: `trash` class →
general waste, other classes → recycle. This is **not**
independent disposal accuracy and not household performance:
the proxy assumes every non-trash photo is a clean accepted
form, so the engine's fail-safe `check_local_rules` counts as
wrong by construction, and it has no jurisdiction. Protocol
and the independent-labelling path:
`docs/eval/disposal-photo-protocol.md`. Harness:
`npx tsx eval/disposal-photo-e2e.mjs --fixtures <fixtures>
--predictions <predictions>`.

| Set | Completed/expected | Route exact (completed = all-expected; files complete) | Recyclable exact | False-recyclable | Provider failures | Abstentions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| TrashNet held-out (disposal-prompt predictions, condition recorded) | 300/300 | 0.640 (192/300) | 0.657 (197/300) | 0 | 0 | 10 |
| Garbage v2 indoor (legacy predictions, no condition) | 240/240 | 0.150 (36/240) | 0.163 (39/240) | 0 | 0 | 6 |
| RealWaste 60 (legacy predictions, no condition) | 60/60 | 0.150 (9/60) | 0.150 (9/60) | 0 | 3 | 0 |

Reading: false-recyclable is 0 on all three sets — the chain
never claims recycling the proxy says is wrong. The low
proxy route exact on the legacy sets is the condition
fail-safe: without a recorded condition the engine routes
`check_local_rules` instead of recycling (157/240 and 41/60
proxy-recycle rows), which the proxy scores as misses. New
prediction files carry the physical observation including
condition, so this specific gap closes on the next run; the
proxy's other limits (above) remain until an independently
labelled disposal photo set exists.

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

## Internet DIY recognition proxy — 2026-12-31

Feedback-only checks of 18 internet project depictions
(bottle/can/jar/cardboard) against EcoVate stored DIY
titles on production `d4c0bd6`: positive recognition
12/14 = 0.857 [matching depictions called match],
mismatch rejection 4/4 = 1.000 [wrong pairings called
no_match], overall 16/18 = 0.889 [expected outcome].
No points/completion claimed; disposable guests deleted.
Full per-case sources, licences, failures, and limits:
`docs/eval/internet-photo-proxy-2026-12-31.md`. Small
author-selected proxy only — not independent validation
or verification error-rate evidence.

## Limits

- Coarse material only — no PET-vs-HDPE or aluminium-vs-steel
  claim, no packaging-type/weight accuracy. Verification
  false-accept/reject still needs real completed-project
  photos (`docs/verify-real-photo-protocol.md`). Internet
  household/DIY images are recorded only as a labelled online
  recognition proxy in
  `docs/eval/internet-photo-proxy-2026-12-31.md`; they are not
  genuine completion, household performance, independent
  validation, or gate evidence.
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

## Gemini RealWaste residential-waste 60 — 2026-12-27

External online result, **not** household-user performance
and **not** indoor: RealWaste (Single, Iranmanesh & Raad
2023, UCI dataset 908) was collected during a residential
waste audit at the Wollongong landfill reception, so items
are household-origin but photographed singly on concrete,
often dirty or deformed. It is a second realistic external
set after Garbage v2 indoor above, not a replacement for
Sumit's own household smartphone photos, and not comparable
head-to-head with TrashNet or Garbage v2 (different images,
labels, and n). The Alistair King `real_world` household set
was inspected first via the `TrashBusters/combined` mirror
(seeded 30/class contact sheets) and rejected for this run:
mostly catalogue/studio/multi-item images, some mislabels
(glass bottles under plastic soda bottles, people/office
scenes under paper), and the harmonizer maps styrofoam to
paper. RealWaste was obtained without credentials via the
`shahzaibvohra/realwaste` Hugging Face mirror (class counts
match UCI exactly). Licence is recorded as the stricter
CC BY-NC-SA 4.0 (paper/ZIP README; UCI and the mirror list
CC BY 4.0) — images and fixtures kept local/gitignored, not
redistributed, only metrics and hashes recorded.

Mapping: Cardboard/Glass/Metal/Paper/Plastic as-is,
Miscellaneous Trash → trash; Food Organics, Vegetation, and
Textile Trash excluded. Seed 20261227, candidate pool
30/class, first 10/class in seeded order passing manual
contact-sheet review (single main item, material
identifiable; piles/multi-item, tiny/shard/fragment,
extreme crop, and label-contradicted images excluded).
That identifiability filter biases scores up versus raw
RealWaste, and excluding glass shards means glass here is
intact bottles/jars only. Exact SHA-256 overlap with local
TrashNet (2,527 files) and the 240 Garbage v2 fixtures is
0; closest dHash distance to those 2,767 images is 7/64
(no near-duplicate at ≤5). Fixtures
`eval/fixtures-realwaste-household.jsonl`, predictions
`eval/predictions-gemini-realwaste-household.jsonl` (both
gitignored), scored with `node eval/score.mjs --coarse`.
Model `gemini-3.5-flash-lite` via the deployed benchmark
endpoint; live prompt is deployed 973e314, i.e. before the
local unpushed DISPOSAL_GUIDANCE. Benchmark cap 758/1000
at end of run; the 60-call cap for this run meant the 3
provider 503s were not retried.

- Exact (attempted) [share of all 60 with the right coarse
  material, failures counting as misses]: **0.833
  (50/60)**, Wilson 95% CI 0.720–0.907.
- Exact (valid only) [same, over concrete answers only]:
  **0.877 (50/57)**, Wilson 95% CI 0.768–0.939.
- Macro F1 [per-class precision/recall balance averaged
  equally over 6 classes]: **0.856**. Micro F1 0.855.
- Availability [share producing a concrete answer]: valid
  57/60 (0.950), missing-material 0, provider failures 3
  (HTTP 503: 2 glass, 1 plastic; not retried, see cap).
- Latency [response time]: avg 2079 ms, p50 1520, p95
  3597 (all rows); valid-only avg 2130, p50 1538, p95 4151.
- Per-class F1: metal 1.000, paper 1.000, glass 0.889
  (8/8 valid correct; both misses are 503s), plastic
  0.778, cardboard 0.750, trash 0.720.
- Main confusion: cardboard → trash 4/10 (lined juice/oat
  cartons, cigarette pack, flattened carton — the same
  carton label-definition tension as Garbage v2); plastic
  → trash 2 (flexible film bag, which the prompt itself
  calls trash, and a black tray fragment); trash →
  plastic 1 (blister pack). Trash predicted 15 times
  (precision 0.600, recall 0.900).

Reading: on curated single-item residential waste the
model is stronger than on Garbage v2 indoor (0.833 vs
0.767 exact attempted), but n=60 gives a wide CI, glass
was curated to intact items, and cardboard→trash remains
the dominant real miss. This still does not support a
household-performance claim.

## Disposal reserve 150 — Gemini, evaluated once (2026-12-29)

The frozen reserve (`eval/disposal-reserve/`, 150 TrashNet
images never previously evaluated, 25/class) was evaluated
once on the shipped prompt at deployed `78b8a28`, per its
use rule. 150/150 completed, 0 provider failures,
3 abstentions (unknown).

- Material exact **0.880** [share of all 150 images with
  the right coarse material] (132/150, Wilson 95%
  0.818–0.923); valid-only **0.898** [correct among
  concrete answers] (132/147); macro F1 **0.888**
  [average per-class precision/recall balance].
- Proxy disposal route exact **0.673** [route matching
  the coarse-label proxy: trash→general waste, else
  recycle] (101/150); recyclable exact 0.680;
  false-recyclable 1/150. Confusion is dominated by
  `recycle -> check_local_rules` (38): the engine
  abstains to check-local without a jurisdiction, which
  the 2-route proxy counts as a miss by construction.
- Per-class material F1: glass 0.958, metal 0.939,
  plastic 0.906, cardboard 0.868, trash 0.833,
  paper 0.826 (paper→cardboard 4 is the main miss).

**Limits, plainly:** this is a coarse-label proxy on
online TrashNet photos — **not** independent disposal
accuracy, no jurisdiction, no compost/retail/specialist
routes represented, and it does not meet the mandatory
independent disposal gate (gate 12). The reserve is now
evaluated and therefore tuning-adjacent; it must not be
re-tuned on. Reproduce:
`node eval/score.mjs --coarse eval/data/fixtures-trashnet-disposal-reserve.jsonl eval/predictions-gemini-disposal-reserve.jsonl`
and `npx tsx eval/disposal-photo-e2e.mjs --fixtures eval/data/fixtures-trashnet-disposal-reserve.jsonl --predictions eval/predictions-gemini-disposal-reserve.jsonl`
(predictions/fixtures gitignored).

### Reserve addendum — denominators, recorded vs recomputed route, provenance (2026-12-29)

Appended correction/expansion of the reserve record above;
nothing above is changed.

- **False-recyclable, both denominators:** count **1**
  (`trashnet-trash-trash124`: gold trash/general-waste,
  predicted cardboard, clean, recyclable/recycle).
  All-items rate [share of all 150 with the dangerous
  answer] **1/150 = 0.007**, Wilson 95% upper **0.037**.
  Gold-non-recyclable rate [share of truly non-recyclable
  items wrongly called recyclable] **1/25 = 0.040**, Wilson
  95% upper **0.195**. The second bound is the safety
  evidence; the reserve has only 25 gold negatives, so it
  is wide. Earlier proxy sets reported 0 false-recyclable;
  this fresh set does not.
- **Recorded vs recomputed route:** the 0.673 above is the
  e2e harness recomputing disposal locally from recorded
  materials (101/150). The route actually returned by the
  deployed endpoint and recorded in the predictions file
  scores **0.667** [proxy route exact] (100/150, Wilson 95%
  0.588–0.737); recyclable exact **0.680** (102/150) either
  way. Quote the recorded figure for deployed behaviour,
  the recomputed figure for current-head engine behaviour,
  and name which.
- **Provenance:** prompt `disposal-guidance-v1-revert`
  (at deployed `78b8a2808fcee402b86f9959c06c9a5953651dee`,
  verified via `/api/version` 2026-12-29; per-row
  `prompt_version` was dropped by the runner version used
  and is now preserved). Fixtures SHA-256
  `fbf3d4ec8e2fb0bd196c682034d20286395015c56ea3928596be3950b5f73170`
  (matches freeze spec; all 150 image hashes and selection
  hashes recomputed, 0 id/hash overlap with the 600
  development+held-out images). Predictions SHA-256
  `aa169a81519e3a53364988cdc3d229cb7320de7b3b6d03b047cd9eac13e1fd0d`.
  Paced 7000 ms via the connector surrogate token
  (never printed), `--max-calls 170`; benchmark cap was
  not the blocker.
- **Attempts:** "0 provider failures" above means 0 error
  rows in the final file. This run predates the immutable
  attempt log (`docs/eval/provider-attempt-log.md`), so
  total attempts/retries are not recorded and must not be
  reconstructed. Latency (recorded rows): avg 2441 ms,
  p50 1431 ms, p95 7362 ms.
- Per-route proxy recall [share of that gold route routed
  correctly]: recycle 81/125 = 0.648, general_waste
  19/25 = 0.760 (recorded route). Paper is the weak route:
  2/25 recycle, 22/25 `check_local_rules` — fail-safe
  abstention on paper form, counted as proxy misses.

## Paper item-form prompt — paired eval (2026-12-30, run)

`disposal-guidance-v2-item-form` (pushed `10d8e07`,
CI #63 + CodeQL #57 green, live exact commit verified)
adds one
thing to both vision prompts: an explicit physical `item`
form field (newspaper / magazine / mail / office paper /
tissue / towel / napkin / receipt / coated, only when
visible; "unknown" otherwise). Parser and disposal engine
already consumed `item`; no prompt asked for it, which is
why clean reserve paper abstained 22/25. Unit coverage:
`tests/paper-item-form.test.mjs` (recognised forms recycle
via `paper-forms`; tissue/coated/formless stay
check-local).

The candidate cannot be measured before deploy: provider
keys live only in Vercel and the benchmark route takes no
prompt override. Minimal paired eval, to run immediately
after the push/deploy that ships it, on the same 96
held-out ids (16/class) as the 2026-12-27 baseline
(exact 0.927 [share matching label], 89/96,
`predictions-gemini-prompt2-paired96.jsonl`):

    # eval/fixtures-trashnet-paired96.jsonl = the baseline
    # file's 96 ids filtered from the held-out fixtures
    # (gitignored, regenerate from the baseline ids).
    python3 ~/workspace/custom-connectors/custom.ecovate/bin/benchmark.py \
        --fixtures eval/fixtures-trashnet-paired96.jsonl \
        --out eval/predictions-gemini-item-form-paired96.jsonl \
        --limit 96 --max-calls 110 --pace-ms 7000
    node eval/compare-prompt-versions.mjs --coarse \
        eval/fixtures-trashnet-paired96.jsonl \
        eval/predictions-gemini-prompt2-paired96.jsonl \
        eval/predictions-gemini-item-form-paired96.jsonl

Revert criterion, fixed in advance: revert the prompt if
candidate exact is below baseline with McNemar p < 0.10
(the physical-observation-v1 regression was 0.844 vs
0.927, p = 0.039), or if paper rows still arrive without a
usable item form / paper recycle coverage does not improve
over the reserve's 2/25. The held-out set is
tuning-adjacent; this is a regression check, not a fresh
generalization claim, and not independent disposal
accuracy.

Result (2026-12-30, deployed `10d8e07`, 96/96, 0 errors,
attempt log 96 success, head
`64d216681ad05a6876f1f20333d381f0545a278aedddce7021bee4572c45ce2d`,
chain verified): candidate exact **0.906** [share of all
images matching label] (87/96) vs baseline 0.927 (89/96);
valid-only **0.946** [correct among concrete answers]
(87/92); discordant 4 vs 2, McNemar p = 0.6875 — below
baseline but not a measurable regression, criterion not
triggered. Paper: all 16 rows arrived with a usable item
form, 11/16 routed recycle (4 check-local, 1 general
waste; that row was also the paper material miss) vs
reserve 2/25 recycle — coverage improved as intended.
Prompt kept; no revert. Predictions gitignored
(`predictions-gemini-item-form-paired96.jsonl`).
