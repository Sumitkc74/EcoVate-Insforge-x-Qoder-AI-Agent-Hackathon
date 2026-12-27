# Weights validation protocol (measurable)

Status: **protocol only — no measured weights exist yet.** The
assumed table (`ASSUMED_WEIGHT_KG_BY_PACKAGING`,
`src/lib/emission-factors.ts`: bottle 50 g, box 100 g, bag 20 g,
jar 80 g, can 30 g, wrapper 10 g, container 60 g, carton 80 g,
unlisted 50 g, no type = no weight) has no measurement behind it,
yet weight multiplies every CO2e figure and the DIY points basis.
This doc is the measurable version of `docs/weights-validation.md`;
the same 240 household items (household-smartphone-protocol.md)
serve both protocols. Until a type passes the gate below, it is
"assumed" in every doc and UI string.

## Measurement procedure

1. **Scale:** resolution 0.1 g (a 1 g scale cannot resolve a ~10 g
   wrapper to better than ±10%). Record scale model + resolution.
   Calibration check at each session start against a known mass
   (e.g. coins of published mass): session proceeds only if the
   reading is within ±0.2 g or ±1% of known mass, whichever is
   larger; record known mass, reading and pass/fail.
2. **Item state:** empty, clean, dry. Weigh whole item as scanned,
   then separable components separately (cap, label, sleeve,
   tray + film).
3. **Repeatability:** weigh each item 3 times, record all three;
   use the median as `total_g`. If max−min > 0.5 g or > 2% of the
   median, re-weigh once and flag the row `unstable` with a note
   (static, draught, residue) — flagged rows are counted, not
   silently dropped.
4. **Component check:** component grams must sum to within ±2% of
   `total_g` or ±0.5 g, whichever is larger. Outside tolerance:
   re-weigh components once; still outside = row kept, flagged
   `component_mismatch`, excluded from component-share stats only.
5. **Per-item record:** `id`, date, collector, `packaging_type`
   (table key or `other` + description), `materials`, nominal size
   from the label (e.g. 500 ml / 400 g), three readings,
   `total_g` (median), `components: [{material, grams}]`, photo
   filename (household protocol privacy/EXIF rules), notes
   (thick-walled, refillable, deposit-return).
6. **No invented rows:** only items physically weighed.
   Manufacturer/retailer spec weights, if ever used, live in a
   separate labelled column and never mix into measured rows.

## Sample quotas

- ≥ 30 measured items per packaging type (8 types = 240) before
  judging that type; spread across materials and nominal sizes,
  no single product > 4 items, ≥ 10 households (shared with the
  household protocol). Rare types (jar, carton) may take longer —
  report n per type, never pool types to inflate n.
- Size bands reported where band n ≥ 10: drinks bottles/cans
  ≤ 350 ml, 351–1000 ml, > 1000 ml; boxes/containers by labelled
  contents ≤ 250 g, 251–1000 g, > 1000 g; other types unbanded
  until data shows a size effect.

## Analysis and pre-committed decision rule

Per type (and band where n ≥ 10): n, median, IQR, min–max, and a
bootstrap 95% CI for the median (resample items, seeded, seed
recorded). Median, not mean — heavy items must not drag the
default.

Decision rule, committed before looking at data: **propose
changing the assumed value to the rounded measured median if the
assumed value sits outside the measured IQR or differs from the
median by more than 30%** (the ±30% the UI already displays).
If band medians within a type differ by > 30%, the fix is a
size-aware default or a narrower claim, not a pooled median wrong
for every band. "No change" is also a recorded decision, with n.

Component weights check the equal-weight material split: report
median dominant-material share per type. The split may be called
"checked" only where that share is within 40–60% for two-material
items; outside that it is a stated known bias, and changing the
split needs its own decision.

Points impact stated before any table change (heavier defaults
mint more points per verified project, cap 30); past awards never
recomputed. A table change cites dataset version + n in the commit
and in `docs/environmental-methodology.md`.

## Acceptance gate (proposed, not owner-approved)

A type's weight may be described as **validated** only when all
hold: n ≥ 30 measured items, calibration checks logged for every
session, unstable/component-mismatch rows counted and ≤ 10% of
the type's rows, results table filled, manifest committed (raw
rows + photos gitignored under `eval/data/`, manifest with
collector, dates, scale, n per type, consent note). Below that:
"assumed", however plausible the number looks. Same gate in
`eval/thresholds.mjs` (`PROPOSED_ACCEPTANCE_GATES.weights`).

Revalidate on packaging-norm shifts (e.g. lightweighting) or every
two years, whichever first: fresh tranche ≥ 15 items/type against
the same decision rule, dated. Stale validation with an honest
date beats silently stale validation.

## Results table (empty until real measurements exist)

| Packaging type | Band | n | Median (g) | IQR (g) | Min–max (g) | Assumed (g) | Assumed vs median | Decision |
| --- | --- | ---: | ---: | --- | --- | ---: | --- | --- |
| _(no measured rows yet)_ | | | | | | | | |

Collection kit (2026-12-26): entry template, exact weigh
list and an error-vs-estimate validator live in
`eval/collection-kit/weights/` (see `eval/collection-kit/README.md`).
Its EXAMPLE/SYNTHETIC rows are a tooling dry run only —
no measured weights exist yet.
