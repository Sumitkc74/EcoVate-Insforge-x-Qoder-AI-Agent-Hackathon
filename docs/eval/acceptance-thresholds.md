# Acceptance thresholds

Two different things are called "thresholds" in EcoVate. Keep them
apart:

1. **Shipped constants** — values already in `src/lib` that decide
   live behaviour. Mirrored in `eval/thresholds.mjs`
   (`SHIPPED_LIB_CONSTANTS`, checked 2026-12-26) so eval work can
   cite them without importing app code. `src/lib` is the source
   of truth; the mirror never overrides it, and changing a shipped
   value is a `src/lib` change, not an edit to the mirror.
2. **Acceptance gates** — pass/fail bars for evaluation results.
   The **disposal-route thresholds below were adopted
   2026-12-28 as a mandatory v1.0.0 release gate** (see
   "Disposal routes" and gate 12 in
   `docs/release-notes-v1.0.0.md`). Adopted is not met: no
   independent human-labelled disposal dataset exists yet, so
   that gate is **unmet** and no independent disposal accuracy
   may be quoted. The other gates below remain proposed in
   `eval/thresholds.mjs` (`PROPOSED_ACCEPTANCE_GATES`) until
   separately adopted; report those as "proposed gate: met /
   not met", never a release verdict. Adoption recorded here
   is a release-gate decision; CI/script enforcement is a
   separate change and is not claimed as live here.

## Shipped constants (mirror, 2026-12-26)

| Constant | Value | Source | Meaning |
| --- | ---: | --- | --- |
| `APPROVAL_CONFIDENCE` | 0.85 | `src/lib/verify/verify-outcome.ts` | Verify match ≥ 0.85 + code read back + no confident non-physical verdict = approved (only outcome earning points) |
| `INCONCLUSIVE_FLOOR` | 0.5 | `src/lib/verify/verify-outcome.ts` | 0.5–0.85 = inconclusive (no points, retry); below = failed |
| `SECOND_OPINION_CONFIDENCE` | 0.5 | `src/lib/vision/vision-merge.ts` | Vision read below 0.5 is worth a second-opinion model call |
| `BENCHMARK_DAILY_CAP_DEFAULT` | 40 / rolling 24h | `src/lib/benchmark-cap.ts` | Owner benchmark route cap; env may raise it for one run, then restore 40 |
| `ASSUMED_WEIGHT_KG_BY_PACKAGING` | bottle 50 g, box 100 g, bag 20 g, jar 80 g, can 30 g, wrapper 10 g, container 60 g, carton 80 g; unlisted 50 g; no type = no weight | `src/lib/emission-factors.ts` | Assumed, **not measured** — see weights protocol |

These are behaviour, not evidence: 0.85 shipping does not mean
0.85 is calibrated. Calibration needs real labelled photos
(`docs/verify-real-photo-protocol.md`); synthetic cases must never
move it.

## Proposed gates

Reference points are the measured runs in `eval/RESULTS.md`.
Gates sit below the current held-out run (ordinary variation
should not trip them) and above the old-prompt development sample
(a regression to that behaviour must fail).

### TrashNet held-out (coarse material, disjoint fixtures)

Applies only to a held-out sample: 50/class, n ≥ 300 attempted,
fixtures disjoint from any tuning set, scored `--coarse`.

| Metric | Proposed gate | Held-out 2026-12-25 (measured) | Old-prompt dev 300 |
| --- | ---: | ---: | ---: |
| Exact (attempted) | ≥ 0.85 | 0.913 (274/300) | 0.777 — fails |
| Exact Wilson 95% lower bound | ≥ 0.80 | 0.876 | 0.726 — fails |
| Macro F1 (6 classes) | ≥ 0.85 | 0.928 | 0.737 — fails |
| Per-class recall, each class | ≥ 0.75 | min 0.880 (plastic) | trash 0.000 — fails |
| Trash recall | ≥ 0.80 | 0.920 | 0.000 — fails |
| Valid-answer rate | ≥ 0.95 | 0.970 (291/300) | 0.943 — fails |
| Provider-failure rate (final file) | ≤ 0.02 | 0.000 | 0.013 |
| Valid latency p95 | ≤ 6000 ms | 4467 ms | 5173 ms |

A run that misses the minimum n, reuses tuning fixtures, or pools
providers is not scored against these gates at all — it is
reported as counts with intervals and labelled preliminary.
Groq has no completed 300, so no Groq gate verdict exists; the
partial file (226 recorded / 225 non-error, exact 0.831
partial, 2026-12-30 — see artifacts-manifest.md) must not be
gate-scored. The disposal-prompt held-out re-run (exact 0.887,
266/300) reuses the held-out fixtures a second time, so it is
a prompt-regression measurement, not a fresh held-out gate
verdict. External sets (Garbage v2 indoor exact 0.767,
RealWaste exact 0.833) and the disposal photo e2e online
proxy (route exact 0.640, false-recyclable 0) are reported
in `eval/RESULTS.md` and are not gate verdicts either. The
`physical-observation-v1` prompt measured only on the
tuning-adjacent paired 96 (exact 0.844, 2026-12-28) and was
reverted the same day to the prior prompt
(`disposal-guidance-v1-revert`, paired-96 exact 0.927 as
the disposal-guidance prompt); no full gate verdict exists
for the shipped prompt either way; a release
certificate (`eval/check-thresholds.mjs --release-cert`)
requires recomputed metrics/hashes from the prediction
files, a real deployed commit, and a prompt version matching
the shipped prompt.

### Household smartphone set (protocol only, no data yet)

Reporting gate first: below 240 items (30/packaging type),
10 households, 5 phone models, or labeller κ < 0.80, publish
counts/intervals only. At/above it, proposed: packaging-type
exact ≥ 0.80, materials exact (attempted) ≥ 0.75, per-material
recall ≥ 0.70 where support ≥ 30, valid rate ≥ 0.95,
provider-failure rate ≤ 0.02. Detail:
household-smartphone-protocol.md.

### Verification, real photos only

Minimum reporting set 50 legit / 65 illegit verdict rows
(`docs/verify-real-photo-protocol.md`). Proposed: **0 false
accepts** (any false accept blocks a threshold change and is
reported as a count, not hidden in a rate), false-accept Wilson
95% upper ≤ 0.06 (0/65 gives ≈ 0.056 — say "bounded below ~5.6%",
never "0% false accepts"), legit-not-approved ≤ 0.20,
legit inconclusive ≤ 0.20. Synthetic rows are never gate-scored.

### Disposal routes (adopted 2026-12-28 — mandatory v1 gate, unmet)

Route taxonomy: `recycle`, `compost`, `general_waste`,
`retail_drop_off`, `specialist_collection`, `check_local_rules`,
`unknown`. Compost, general waste and retail drop-off are
distinct routes and are scored separately (per-route recall +
gold→predicted confusion from `eval/disposal-eval.mjs`); a
combined compost/general answer is a schema rejection, not a
scored miss. Two dataset kinds, never pooled:

1. **Oracle** (`eval/disposal/labels.jsonl`, 117 rule-derived
   cases from the Seattle/Bellevue/Portland/King County guides):
   gate is route exact = 1.000 (117/117), recyclable exact =
   1.000, false-recyclable = 0. This is a consistency/regression
   bar — the production rules encode the same guides — and must
   never be quoted as independent disposal accuracy.
2. **Independent** (human-labelled items/photos, jurisdiction
   stated, labelled without seeing EcoVate output; none exists
   yet): reporting floor first — below 200 labelled items, 20
   support per definitive route (recycle/compost/general_waste/
   retail_drop_off/specialist_collection), or 3 jurisdictions,
   publish counts/intervals only, no gate verdict. At/above the
   floor, the adopted gate is: route exact ≥ 0.90 with Wilson 95% lower
   ≥ 0.85; recyclable exact ≥ 0.95; **false-recyclable = 0**
   (Wilson 95% upper ≤ 0.02 — say "bounded", never "0% risk");
   specialist recall ≥ 0.95; per-route recall ≥ 0.85 where
   support ≥ 20; abstention (`check_local_rules`/`unknown` on a
   definitive gold route) ≤ 0.15, so reliability cannot be
   bought by refusing to route.

Checker: `node eval/check-disposal-thresholds.mjs <labels.jsonl>
<predictions.jsonl> --dataset-kind oracle|independent`
(warn-only by default; `--enforce` exits 1 on a failed gate).
Malformed sets — duplicate/unknown/missing ids, routes
outside the taxonomy, `recyclable` not boolean|null — are
rejected with exit 2 and no verdict. Current state
2026-12-28: oracle regression bar met (117/117, 0
false-recyclable); the adopted independent gate is **unmet**
— it has no dataset, so no reliability claim exists yet and
v1.0.0 must not ship on the oracle or proxy numbers instead.

### Assumed weights

A type is "validated" only at n ≥ 30 measured items with the
assumed value inside the measured IQR and within 30% of the
measured median; otherwise it stays "assumed" in every doc and UI
string. Detail: weights-validation-protocol.md.

## How a gate verdict is reported

Every verdict ships: metric, raw count/denominator, Wilson 95%
interval for proportions, dataset + seed/split, provider/model,
date, deployed commit (or "not recorded"), manifest check result
(`node scripts/eval-manifest.mjs --check`), and gate status
(proposed, or adopted + date; disposal adopted 2026-12-28, unmet). A bare "passed" without those is
not a result. Never compare two providers/thresholds on point
estimates whose intervals overlap heavily and call one better.


Checker: `node eval/check-thresholds.mjs <metrics.json>` warn-only;
`--enforce` only after owner adoption recorded here with date.
The artifact is validated before any gate is evaluated (exit 2
on rejection, no verdict): counts must be integers with
correct ≤ valid ≤ attempted; every rate must agree with its
own counts; `completeness` must show labelledFixtures =
attempted with missing/duplicateRows/unknownRows all 0 (a
partial file is never gate-scored); `perClass` must be exactly
the six TrashNet classes with supports summing to attempted
and trashRecall matching perClass.trash.recall; provenance
must carry provider, model, dataset, datasetIndependent,
promptVersion, date, fixtures/predictions SHA-256, and a
deployedCommit that is a 40-hex SHA or explicit null with a
note. Schema example is in the header of
`eval/check-thresholds.mjs`.
