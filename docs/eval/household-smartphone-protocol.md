# Household smartphone-photo protocol

Status: **protocol only — this dataset does not exist.** No images
collected, no number here is a result. TrashNet measures coarse
material on studio-style images; it cannot measure packaging-type
accuracy, PET-vs-HDPE / aluminium-vs-steel, proportions, weights
or verification on the photos users actually take. This protocol
makes that measurement collectable and its acceptance measurable.
It operationalises `docs/household-waste-dataset-plan.md`; where
they differ, this doc's quotas/gates are the measurable version.

## Collection quotas (reporting set)

Collect until **all** rows are met; a shortfall is reported beside
any metric, never pooled away.

| Dimension | Minimum | Why / measurable check |
| --- | ---: | --- |
| Items total | 240 | 30 × 8 packaging types |
| Per packaging type (bottle, box, bag, jar, can, wrapper, container, carton) | 30 each | Per-type exact with Wilson CI; below 30/type = counts only |
| Households | 10 | No household > 25% of items (≤ 60) |
| Phone models | 5, across ≥ 2 OS families | No model > 40% of items (≤ 96) |
| Distinct products (brand+size) | 120 | No product > 4 items; same product never straddles splits |
| Materials | ≥ 20 items whose primary material is each of PET, HDPE, glass, aluminium, steel, paper, cardboard, mixed/other | Fine-material recall only quoted where support ≥ 30 (acceptance-thresholds.md) |

Capture-condition matrix, as shares of the 240 (each item tagged;
an item counts once per dimension):

- Lighting: ≥ 20% low/indoor-evening, ≥ 20% bright/daylight, rest typical indoor.
- Background: ≥ 30% cluttered (counter/bin area as scanned), rest plain surface.
- Framing: ≥ 15% partial/angled (item not centred or cropped by frame edge), ≥ 15% distant (item < 40% of frame width).
- Condition: ≥ 15% crushed/deformed, ≥ 15% label partly unreadable or absent, ≥ 10% visible food residue/wet. (Clean/dry is the remainder, not the whole set.)
- One "as scanned" photo per item is the scored photo. A second
  angle / resin-code close-up is labelling evidence only, flagged
  `evidence_only`, never scored as a second item.

Capture rules: original phone photo, no pre-shrinking/filtering
(EcoVate's downscaling is part of what is evaluated); record phone
model, OS, capture date, condition tags. Privacy: no faces,
identifying hands, addresses, mail, plates or reflections; strip
EXIF including GPS before storage; reject + delete violations and
log the rejection count in the manifest. Written consent before
collection (storage, evaluation use, publication yes/no); default
private evaluation set, aggregate metrics + manifest published
only. No scraping/stock/other-dataset images. Hazardous, chemical
and medicine packaging out of scope.

## Labelling (measurable)

- Two independent labellers per item, written guide with hard
  calls (lined carton vs paperboard; PET vs mixed plastic when the
  resin code is unreadable; foil-lined wrapper vs plastic film).
  Resin code/markings photographed as evidence where present.
  Undeterminable material = `unknown`, never a guess; EcoVate
  naming a specific material on an `unknown` item is reported as
  its own count.
- Labels never derived from EcoVate output.
- Agreement gate: Cohen's κ ≥ 0.80 on packaging type and on
  primary material, computed on the double-labelled set before
  adjudication. Below 0.80: fix the guide, re-label the disagreed
  categories; do not adjudicate your way to a headline number.
- Disagreements adjudicated by a third person; disagreement rate
  published. Still-ambiguous items kept, flagged `ambiguous`,
  excluded from headline accuracy, counted in the manifest.
- Each item also weighed per weights-validation-protocol.md
  (same 240 items serve both protocols).

## Storage, splits, manifest

Images gitignored under `eval/data/household/`; fixtures in the
existing `eval/fixtures.jsonl` schema so `eval/score.mjs` works
unchanged; committed manifest (no images, no personal data):
dataset version, collection dates, household/phone/product counts,
per-type and per-material counts, condition-matrix shares,
labelling-guide version, κ values, adjudication/ambiguous/
rejection counts, consent basis, known biases (region, brands,
collectors' households/phones, clean-item skew).

Split by household **and** product: first tranche is a reporting
set — do not tune prompts against it. Any later tuning set is
disjoint by household+product, and tuning on the reporting set
retires it as a reporting set. Every run recorded: date,
provider/model per row, deployed commit, benchmark cap/pacing,
scoring command, manifest hash check
(`node scripts/eval-manifest.mjs --check` extended to the new
fixture/prediction files when they exist).

## Scoring and acceptance

Report, with n and Wilson 95% CIs: packaging-type exact,
materials exact (attempted and valid-only), per-material
precision/recall/F1 with support, confusion matrices, valid /
missing-material / provider-failure rates, latency p50/p95 —
overall and sliced by phone model, lighting, background and
condition where slice n ≥ 30 (smaller slices: counts only).
Never pool with TrashNet rows in one headline number.

Proposed gates (not owner-approved; acceptance-thresholds.md):
reporting only below the quotas above; at quota, packaging-type
exact ≥ 0.80, materials exact (attempted) ≥ 0.75, per-material
recall ≥ 0.70 where support ≥ 30, valid rate ≥ 0.95,
provider-failure rate ≤ 0.02. Failing a gate is a finding about
the system on household photos like the collectors' — worded that
way, not as "waste in general" — and the slice breakdown, not the
headline, decides what to fix first.

Collection kit (2026-12-26): folder structure, labelling
CSV template, capture checklist, manifest template and a
validator/fixtures converter live in `eval/collection-kit/`
(see its README). Its EXAMPLE/SYNTHETIC rows are a tooling
dry run only — the dataset still does not exist.
