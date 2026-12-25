# Assumed-weight validation protocol

Status: **protocol only — no measured weights exist yet.**
Nothing in this document is a measurement. It describes how to
collect real weights so the assumed table can be checked and,
if the data says so, corrected.

## What is being validated

`ASSUMED_WEIGHT_KG_BY_PACKAGING` in
`src/lib/emission-factors.ts` is the single source for assumed
packaging weight. Current values (checked 2026-12-25):

| Packaging type | Assumed weight |
| --- | ---: |
| bottle | 50 g |
| box | 100 g |
| bag | 20 g |
| jar | 80 g |
| can | 30 g |
| wrapper | 10 g |
| container | 60 g |
| carton | 80 g |
| (unlisted type) | 50 g default |
| (no type) | no weight, no factor saving |

These values have no recorded measurement behind them. Weight
multiplies every CO2e figure and the DIY points basis (see
`docs/environmental-methodology.md`), and the methodology doc
already names assumed weight as a dominant error source that
the displayed ±30% range does not cover when badly wrong.
Users can correct weight per scan (1 g–5 kg), but the default
is what most scans use.

## Collection protocol

1. **Scale.** A scale reading to 0.1 g (a 1 g kitchen scale
   cannot resolve a ~10 g wrapper to better than ±10%).
   Record the scale model and resolution in the dataset
   header. Check it against a known mass (e.g. coins of
   published mass) at the start of each session and record
   the check.
2. **Item state.** Empty, clean and dry — the state the
   recycling guidance already asks for. Weigh the whole item
   as scanned, then weigh separable components separately
   (cap, label, sleeve, tray + film) so the equal-weight
   material split can be checked too, not just the total.
3. **What to record per item** (one CSV/JSONL row):
   - `id`, date, collector
   - `packaging_type` (one of the table keys, or `other` with
     a plain description)
   - `materials` as EcoVate would name them
   - `nominal_size` from the label if printed (e.g. 500 ml,
     400 g) — size is the obvious confounder: a 2 L bottle
     and a 330 ml bottle should not be pooled silently
   - `total_g`, and `components`: [{material, grams}]
   - photo filename (same photo rules as
     `docs/household-waste-dataset-plan.md`: no faces,
     addresses or plates; EXIF stripped)
   - notes: anything unusual (thick-walled, refillable,
     deposit-return, etc.)
4. **Sample.** Target at least 30 items per packaging type
   before judging that type, spread across materials and
   nominal sizes rather than 30 of the same product. These
   are targets for a future collection, not counts of
   anything collected. Rare types (jar, carton) may take
   longer; report n per type with any result and do not
   pool types to inflate n.
5. **No invented rows.** Only items physically weighed by
   the collector. Manufacturer or retailer spec-sheet
   weights, if ever used, go in a separate column labelled
   as such and are never mixed into measured rows.

## Analysis and decision rule

- Per packaging type (and per size band where n allows):
  median, interquartile range, min/max, n. Median, not mean
  — a few heavy items should not drag the default.
- Compare the assumed value with the measured median.
  Pre-commit to the rule before looking: **if the assumed
  value sits outside the measured interquartile range, or
  differs from the median by more than 30%** (the width the
  UI already claims), propose changing the table to the
  rounded median, with the dataset and n cited in the
  commit and in `docs/environmental-methodology.md`.
- Component weights give the first check on the equal-weight
  material split: report the typical dominant-material share
  per type. Changing the split is a bigger change than
  changing a weight and needs its own decision; this
  protocol only produces the evidence.
- Points impact must be stated before any table change:
  heavier defaults mint more points per verified project
  (cap 30). Past awards are never recomputed.

## Where the data would live

Raw rows and photos under gitignored `eval/data/` like the
TrashNet images, with a committed manifest (collector,
dates, scale, n per type, licence/consent note) and a
summary table in this document once real numbers exist.
Until then, EcoVate must keep describing weights as assumed,
exactly as the methodology doc does today.
