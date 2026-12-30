# End-to-end disposal photo benchmark — protocol

Status: harness built and run on online labelled photos with
proxy gold (2026-12-27). An independently labelled disposal
photo set does not exist yet; this protocol is how it gets
built, and the harness scores it unchanged when it does.
A web search on 2026-12-29 for an existing public set with
material/item/contamination/jurisdiction/route labels found
none that meets the gate; candidates and licences are
recorded in `docs/eval/disposal-dataset-search-2026-12-29.md`.

## What the substitute run is (and is not)

`eval/disposal-photo-e2e.mjs` runs the production chain —
recorded deployed-vision predictions for online labelled
photos (TrashNet held-out 300, Garbage v2 indoor 240,
RealWaste 60) into the current production disposal engine
(`src/lib/disposal.ts`) — and scores route/recyclable against
a **coarse-label proxy**: gold class `trash` →
`general_waste`/false, every other class → `recycle`/true.

That proxy is not independent disposal accuracy:

- It assumes every non-trash photo is a clean, accepted form;
  a dirty or unsupported item with a recyclable material is
  gold `recycle` here even when the correct route is
  check-local or general waste. The engine's fail-safe
  (`check_local_rules` when condition/form is uncertain) is
  therefore scored as wrong by construction — most of the
  proxy misses are exactly that.
- It assumes every `trash` photo is general waste; some are
  specialist or compost routes in a real jurisdiction.
- It has no jurisdiction, and the photos are online dataset
  images, not household smartphone photos. No
  household-performance claim follows.

What it does establish: the photo → vision → engine chain
produces schema-valid routes (route enum + recyclable
boolean/null, validated per row), false-recyclable stays 0 on
all three sets, and completed/all-expected denominators are
reported with failures and abstentions counted. Legacy
prediction files without a `condition` field (Garbage v2,
RealWaste) mostly route `check_local_rules` because the
engine will not recycle an item whose condition is unknown —
that is the fail-safe working, and it is why new prediction
files must carry the physical observation
(primary/secondary/item/construction/condition/separability).

Recorded substitute results are in `eval/RESULTS.md`
("Disposal photo e2e — online proxy").

## Independent set (the real benchmark)

1. **Photos**: household smartphone photos per
   `docs/eval/household-smartphone-protocol.md`, or an online
   set whose licence allows the use, kept gitignored with
   hashes recorded. Never present online photos as household
   photos.
2. **Gold labels, blind and independent**: a labeller who has
   not seen model output labels each photo with
   `{id, gold_route, gold_recyclable, labeller, labelled_at,
   jurisdiction, source_url, source_evidence}` — the route
   from that jurisdiction's official guide for the item as
   photographed (condition included), not from EcoVate's
   rules and not from the coarse material class. Route must
   be in the enum and recyclable boolean/null
   (`eval/disposal-schema.mjs` rejects anything else).
3. **Coverage**: all six routes represented, including
   specialist and compost; report per-route support. A set
   with no specialist items cannot support a specialist
   claim.
4. **Predictions**: one row per photo from the deployed
   benchmark endpoint (or scan path), carrying the physical
   observation and `prompt_version`; provider failures kept
   as error rows, never dropped.
5. **Scoring**:
   `npx tsx eval/disposal-photo-e2e.mjs --fixtures <fixtures>
   --predictions <predictions> --labels <labels>
   [--jurisdiction <id>]`
   Strict by default (missing/duplicate/unknown rejected);
   `--allow-partial` only for an in-progress run, with
   completed and all-expected accuracy both reported.
6. **Reporting**: route exact and recyclable exact (completed
   and all-expected), false-recyclable count, confusion by
   gold route, provider failures and abstentions separate,
   prompt version and deployed commit recorded. Quote only
   with the set's provenance and limits.

## False-recyclable: both denominators (2026-12-29)

False-recyclable [predicted recyclable where gold is
non-recyclable — the load-contaminating error] is always
reported as a count plus **two** rates
(`eval/disposal-metrics.mjs`, emitted by
`eval/disposal-eval.mjs`, `eval/check-disposal-thresholds.mjs`
and `eval/disposal-photo-e2e.mjs`):

- **All-items rate** [false-recyclable / every scored item]:
  how often a user sees the dangerous answer. Diluted by
  however many gold-recyclable items the set contains.
- **Gold-non-recyclable rate** [false-recyclable / items whose
  gold is non-recyclable]: given a truly non-recyclable item,
  how often we wrongly say recycle. This denominator is
  usually far smaller, so its Wilson 95% upper bound is far
  wider — e.g. the frozen reserve proxy shape (125 gold
  recycle / 25 gold general waste): 0 false-recyclable is
  0/150 all-items (upper ≈ 0.025) but only 0/25 on gold
  non-recyclable items (upper ≈ 0.133). Quoting the first
  bound alone overstates the safety evidence fivefold.

Completed and all-expected variants are both emitted for
partial runs; the all-expected rate uses the observed count
over every expected item and is a floor, not an estimate,
while rows are missing. Neither bound may be quoted without
naming its denominator. Note the adopted independent gate's
Wilson-upper ≤ 0.02 was written against the all-items
denominator; applying 0.02 to gold non-recyclable items
would need ≈188 gold negatives at 0 false-recyclable. That
tightening is an owner gate change, not applied silently in
the checker — until adopted, both bounds are reported and
the gate verdict names the all-items one.

## Independent provenance enforcement (2026-12-29)

"Independent" is checked mechanically, not asserted in
prose (`eval/disposal-provenance.mjs`). Every label row in a
set claimed as independent must carry: a named human
`labeller` (rule-derived/proxy/model labellers rejected),
an ISO `labelled_at` not in the future, a non-empty
`jurisdiction`, an https `source_url` for that
jurisdiction's official guide (EcoVate's own site rejected),
quoted `source_evidence`, and explicit
`independent: true` + `blind_to_model_output: true`
(`label_kind`, when present, must be `"independent_human"`).
Enforced by `eval/check-disposal-thresholds.mjs
--dataset-kind independent`, by `--labels` in
`eval/disposal-photo-e2e.mjs`, and by
`eval/disposal-eval.mjs --require-independent`; a failing
set is rejected (exit 2), never scored as independent. The
oracle labels and the reserve proxy rows fail these checks
by construction, as they should. This validates the
attestation shape an auditor needs; it cannot prove the
labeller really was blind or the quote accurate — that
remains a human audit of `source_url`/`source_evidence`.
