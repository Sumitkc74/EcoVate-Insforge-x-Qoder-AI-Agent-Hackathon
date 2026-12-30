# Evaluation docs

How EcoVate's AI claims are measured, gated and reproduced.
Status words matter here: **measured** (a run exists, in
`eval/RESULTS.md`), **proposed** (written down, not owner-approved,
not enforced), **protocol only** (no data collected yet). Nothing
in this folder turns a protocol into a result.

| Doc | Covers | Status |
| --- | --- | --- |
| [artifacts-manifest.md](artifacts-manifest.md) | Hashes/counts identifying fixtures + predictions without committing them | Tooling live: `scripts/eval-manifest.mjs`, `eval/artifacts-manifest.json` |
| [acceptance-thresholds.md](acceptance-thresholds.md) | Shipped lib constants (mirror) + pass/fail gates | Constants measured from `src/lib` 2026-12-26; disposal thresholds **adopted 2026-12-28 as a mandatory v1 gate, unmet** (no independent dataset); other gates proposed |
| [household-smartphone-protocol.md](household-smartphone-protocol.md) | Real phone-photo dataset: quotas, labelling, splits, gates | **Protocol only — dataset does not exist**; collection kit in `eval/collection-kit/` (templates/checklist/validator, synthetic dry run only) |
| [weights-validation-protocol.md](weights-validation-protocol.md) | Measuring assumed packaging weights | **Protocol only — no measured weights exist**; entry template + weigh list + validator in `eval/collection-kit/weights/` |
| [disposal-photo-protocol.md](disposal-photo-protocol.md) | End-to-end disposal photo benchmark: proxy run + independent-set protocol | Proxy measured 2026-12-27; **independent set does not exist** |
| [disposal-dataset-search-2026-12-29.md](disposal-dataset-search-2026-12-29.md) | Web search for an existing independently labelled disposal photo dataset, with licence evaluation | **None found that meets the gate** (searched 2026-12-29); gate stays unmet |

Existing docs this builds on (not duplicated here):
`eval/RESULTS.md` (published TrashNet numbers),
`docs/benchmark-reproducibility.md` (run-record rules),
`docs/household-waste-dataset-plan.md`,
`docs/weights-validation.md`,
`docs/verify-real-photo-protocol.md` (verification FAR/FRR).

Machine-readable companions: `eval/thresholds.mjs` (constants +
proposed gates + Wilson helper), `eval/artifacts-manifest.json`
(generated; regenerate, never hand-edit).

Rules that apply to every number quoted from these docs:

1. State n, dataset + seed/split, provider/model, date and commit
   (or state that the commit was not recorded — true for all runs
   in `eval/RESULTS.md` today).
2. Accuracy, availability and latency separately, never blended.
   Empty/unknown is an abstention, never rewritten to "trash".
3. Predictions, fixtures and images stay gitignored. Commit hashes
   and counts (`eval/artifacts-manifest.json`), never the rows.
4. Synthetic data (`eval/verify/`) never sets or justifies a
   threshold. Proposed gates never read as release verdicts until
   the owner adopts them. The disposal thresholds are adopted
   (2026-12-28, mandatory for v1.0.0) and unmet: adoption is the
   release-gate wording, not evidence the gate passes.
