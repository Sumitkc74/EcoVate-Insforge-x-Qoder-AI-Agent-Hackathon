# Household waste dataset plan

Status: **plan only — this dataset does not exist.** No
images have been collected, and no number in this document
is a result. TrashNet (`eval/README.md`) covers coarse
material only; it cannot measure packaging-type accuracy,
PET-vs-HDPE or aluminium-vs-steel distinctions, material
proportions, assumed weights, or verification outcomes.
A small household dataset collected for EcoVate is the
honest way to measure those.

## Purpose and scope

Photos of real household packaging as a user would scan it,
labelled with:

- `packaging_type` (bottle, box, bag, jar, can, wrapper,
  container, carton, other)
- `materials` in EcoVate's material vocabulary, with
  proportions where components can be separated and weighed
  (see `docs/weights-validation.md` — weigh the same items)
- measured weight in grams
- condition notes (crushed, label on/off, food residue,
  wet) and capture notes (lighting, background, distance)

Out of scope: non-packaging waste, hazardous/chemical/
medicine packaging as food-adjacent examples, and anything
that requires handling unsafe waste for a photo.

## Collection

- **Contributors**: the team first, then volunteers who
  agree in writing (a short consent form, below). No
  scraping, no stock photos, no images from other datasets
  mixed in — provenance must be one sentence long.
- **Capture**: phone photos, item on a plain surface, one
  "as scanned" shot per item. A second angle only if the
  first hides the material evidence, labelled as the same
  item. Keep originals; EcoVate's own downscaling is part
  of what is being evaluated, so do not pre-shrink.
- **Privacy**: no faces, hands with identifying features,
  addresses, mail, licence plates or reflections of them.
  Strip EXIF (including GPS) before storage, the same rule
  the app applies before sending photos to a provider.
  Reject and delete any photo that slips through, and log
  the rejection count.
- **Targets** (goals, not counts): a first tranche of
  roughly 30 items per packaging type, spread across
  materials, sizes and households, is enough to find gross
  errors and check assumed weights. It is not enough for
  tight per-material precision/recall; report n and
  uncertainty with every number (see
  `docs/benchmark-reproducibility.md`).

## Labelling

- Two labellers per item, independently, using a written
  labelling guide with examples of the hard calls (lined
  carton vs paperboard, PET vs mixed plastic when the resin
  code is unreadable, foil-lined wrapper vs plastic film).
- The resin code / material markings on the item are
  evidence; photograph them where present. If the material
  genuinely cannot be determined, the label is `unknown` —
  never a guess dressed as ground truth. EcoVate predicting
  a specific material on an `unknown` item is itself a
  finding worth reporting.
- Disagreements go to adjudication by a third person; the
  disagreement rate is recorded and published with results.
  Items that stay ambiguous after adjudication are kept,
  flagged `ambiguous`, and excluded from headline accuracy
  but counted.
- Labels are never derived from EcoVate's own output.
  Labelling from the model's answer makes accuracy 100%
  by construction.

## Licence and consent

Decide before collecting, not after:

- Contributor consent covers: storage, use for EcoVate
  evaluation, and whether images may be published.
- If publication is ever intended, contributors license
  their photos under CC BY 4.0 (or CC0) in the consent
  form, and brand trademarks visible on packaging are
  noted as nominative use — a reason some projects keep
  such datasets private. The safe default for EcoVate:
  **private evaluation set**, publish only aggregate
  metrics, the labelling guide, and the manifest. Revisit
  only with explicit per-contributor permission.
- TrashNet stays separate: MIT-licensed, cited, never
  pooled with household rows in one headline number.

## Storage and splits

- Images under gitignored `eval/data/household/`, like
  TrashNet images; a committed manifest (contributor
  count, dates, licence/consent basis, class counts,
  labelling-guide version, known biases) with no images
  and no personal data.
- Fixture rows in the existing `eval/fixtures.jsonl`
  schema so `eval/score.mjs` and
  `scripts/provider-compare.mjs` work unchanged.
- Split by household and by product, not by photo: the
  same item or the same product from two angles must never
  straddle a tuning set and a reporting set. With a small
  first tranche, treat the whole set as a reporting set and
  do not tune prompts against it repeatedly — that is
  overfitting with extra steps. Record every run against
  it (date, model, commit) in the results doc.

## Known biases to state up front

One region's brands and packaging, the team's households,
clean dry items over-represented, and phone cameras of
whoever contributed. The dataset measures EcoVate on
household packaging like its collectors'; it does not
measure "waste in general", and results must be worded
that way.


## Status 2026-12-27
External proxy done: Garbage v2 indoor-filtered 240, exact 0.767 (eval/RESULTS.md) — not household-user performance. Own smartphone set still 0/240.
