# Environmental methodology

How EcoVate's CO2e figures are produced, what they mean, and
where they are weak. The factor table itself lives in
`src/lib/emission-factors.ts`; this note is its documentation.

## The three kinds of figure

- **Estimated (scan)** — the Impact tab's carbon footprint.
  Production emissions for the scanned packaging, from the
  documented production factors below, a material-aware
  assumed weight (packaging type × primary material × size
  band, low/central/high — see "Assumed weight" below), and an
  estimated material split from the one shared helper
  (`materialComposition` in `src/lib/primary-material.ts`:
  the main material dominates — 85/15 for two materials,
  70/15/15 for three — the same split the points and
  recycling/upcycle bases price). The API and Impact tab
  label it estimated, not measured, unless the user corrected
  it. Displayed as
  a range covering the weight range and the factor range. It
  is not a measurement of the item in hand.
- **Potential (recycling)** — what could be avoided if the
  item is recycled instead of landfilled: assumed (or
  user-corrected) weight × material share × WARM
  avoided-vs-landfill factor, shown as its low–high range.
  Potential is not saved yet; it counts only if the item is
  actually recycled.
- **Estimated (upcycle / DIY)** — a *separate* quantity, not
  the recycling figure. Reuse does not earn WARM's recycling
  credit (virgin production displaced by reprocessing). The
  upcycle estimate counts **avoided production only**: no
  landfill term, because keeping the item out of landfill
  today is diversion/delay (it may still be landfilled when
  the project ends) and adding one double-counted that case.
  Per kg it is `production factor × displacement ×
  lifespan/quality`, where displacement is the share of an
  equivalent new purchase actually replaced (never 1 — even
  the high scenario caps at 0.8) and lifespan/quality is the
  service given relative to a new item (capped at 1).
  Scenarios: low = 0 × 0.25 (nothing replaced, no avoided
  production), short-lived = 0.625 × 0.25, central =
  0.625 × 0.8 (effective 0.5), high = 0.8 × 1.0. These are
  stated assumptions, not measurements — no published factor
  exists for a DIY project — and `upcycleSensitivity()` in
  `src/lib/emission-factors.ts` exposes each labelled
  scenario. Added project materials are not counted. It
  depends on the item, not on which DIY idea was picked.
  Recycling and upcycle potentials are alternatives for one
  item and are **never added together**; totals count a scan
  once (first verified completion per scan only).
- **Verified completion, estimated saving** — once a
  completion photo has passed verification (project match at
  85%+ confidence plus the challenge code), the *completion*
  is verified. Verification does not measure emissions, so
  the attached upcycle figure stays an estimate even then,
  and is labelled that way everywhere it is totalled.
  Points are awarded from the upcycle central basis (below).

## Recycling-vs-landfill factors

Approximate net kg CO2e per kg of material, from the US EPA
Waste Reduction Model (WARM), version 16 (December 2023),
Exhibit 1-1 and the recycling chapter's Exhibit 2-2. WARM
publishes MTCO2E per short ton; values here are converted
(×1.102 → kg CO2e per kg) and rounded to two significant
figures. Negative recycling values are avoided emissions from
displacing virgin production. "Avoided vs landfill" is
landfill minus recycling.

| Material | Recycling | Landfill | Avoided vs landfill (low–central–high) |
| --- | ---: | ---: | ---: |
| Aluminium (cans) | −10 | 0.02 | 7.9 – 10 – 13 |
| Steel (cans) | −2.0 | 0.02 | 1.4 – 2.0 – 2.6 |
| PET plastic | −1.1 | 0.02 | 0.8 – 1.2 – 1.5 |
| Mixed plastic | −1.0 | 0.02 | 0.7 – 1.0 – 1.3 |
| HDPE plastic | −0.84 | 0.02 | 0.6 – 0.86 – 1.1 |
| Glass | −0.31 | 0.02 | 0.23 – 0.33 – 0.43 |
| Paper (mixed) | −3.9 | 0.08 | 0.6 – 4.0 – 5.2 |
| Cardboard (corrugated) | −3.5 | 0.20 | 0.3 – 3.7 – 4.8 |

Low/high are an illustrative uncertainty range — roughly ±30%
around the WARM central value, widened where published
variants disagree more. It is not a statistical confidence
interval. Two cases deserve the width:

- **Paper and cardboard.** WARM's central values include a
  large forest-carbon storage credit (about 3.1 of the
  3.55 MTCO2E/short ton for mixed paper). Accounting that
  excludes that credit lands near the low end shown. Neither
  end is "the" answer; the range is the honest statement.
- **Aluminium.** The low end is WARM's aluminium-ingot factor
  (−7.20 MTCO2E/short ton) rather than the cans factor
  (−9.13). Either way it is by far the largest saving per kg.

UK DEFRA/DESNZ conversion factors were checked as a
cross-reference but not averaged in: their waste-disposal
factors allocate reprocessing burdens to the user of the
recycled material, so their recycling factor is transport-only
and answers a different accounting question than WARM's
avoided-virgin-production framing. Their material-use factors
(virgin vs recycled feedstock) are the same order of magnitude
as the production table below.

Materials with no WARM factor used here — bioplastic and
lined cartons (Tetra Pak composites) — get no figure. The
estimate covers only the share of the item with a factor and
says what share that is.

The potential saving for an item is
`assumed weight × material share × avoided factor`, summed
over materials. With assumed weights of tens of grams, most
single items land in the tens-of-grams CO2e range, which is
why the UI shows grams below a kilogram.

## Production factors

Approximate cradle-to-gate kg CO2e per kg of material, used
for the scan footprint above. Central values are the UK
DESNZ/DEFRA greenhouse-gas conversion factors' "material use"
primary-material factors (published per tonne, divided by
1000, rounded to two significant figures; plastic factors
include forming, aluminium cans/foil excludes it). Low/high
span the same table's recycled-feedstock factor and the
Inventory of Carbon & Energy (ICE) general/virgin values
where those disagree. Recycled content is unknown for a
scanned item, so the range is the honest statement; it is not
a statistical confidence interval.

| Material | Production (low–central–high) |
| --- | ---: |
| Aluminium (cans/foil) | 6.7 – 9.1 – 13 |
| PET plastic | 2.2 – 3.9 – 3.9 |
| Mixed plastic (average plastics) | 1.6 – 3.2 – 3.4 |
| HDPE plastic | 1.8 – 3.1 – 3.1 |
| Steel (cans) | 1.5 – 2.9 – 2.9 |
| Glass | 0.82 – 1.4 – 1.4 |
| Paper | 1.0 – 1.3 – 1.5 |
| Cardboard (board) | 1.1 – 1.2 – 1.3 |

Where high equals central, no published variant checked sits
above the primary-material factor; the spread is one-sided
because recycled feedstock only lowers it. Aluminium's low
end is the ICE general/world-average value (typical recycled
content already averaged in), not the recycled-feedstock
factor (~1.0): a can's recycled content is unknown but rarely
near 100%, so the full recycled value would understate most
cans. The central value is what the footprint uses.

Materials with no factor used here — bioplastic, lined
cartons (Tetra Pak composites), and anything unrecognised —
contribute nothing to the footprint: no stand-in factor is
borrowed. The estimate covers only the share of the item with
a factor and reports that share; if no share has a factor,
there is no footprint figure. (A lined carton keeps its
recyclability rating below, which is a heuristic, but has no
production figure.) Water and energy use are not estimated:
the old invented per-kg table was removed and the fields are
null rather than unsourced numbers.

## DIY points

A verified DIY project earns
`round(10 + min(upcycle central saving, 1 kg) × 20)` points —
base 10, plus 20 per kg of the upcycle central scenario
above (not the recycling figure), with the saving counted
toward points capped at 1 kg
(30 points maximum). The central effective factor is still
0.5 (now 0.625 displacement × 0.8 lifespan/quality). On the
material-aware weight centrals a PET bottle earns 11, an
aluminium drink can 11, a cardboard box 11 (large shipping
box 15), a glass bottle 14. Past awards are unchanged. Realistic savings for one package are
tens to a few hundred grams, so typical awards are 10–17
points; the cap only binds on an unusual material/weight
pairing and bounds what a wrong packaging type could mint.

The basis is recomputed server-side from the scan's stored
materials, packaging type and stored size band
(material-aware assumed weight from
`src/lib/emission-factors.ts` and the shared estimated
split above), or
from the user's validated correction when one is
stored (`corrected_weight_kg` /
`corrected_material_breakdown`, POST /api/scan-corrections:
1 g–5 kg, shares only for detected materials, normalised to
100; until docs/analytics.sql runs the API reports
persisted:false and the page labels it preview-only).
When no factor
covers the material, or there is no packaging type to assume
a weight from, there is no saving figure and the project
earns the base 10 only. A scan whose material was never
determined (only the generic "mixed plastic" default) is
treated the same way, matching the Impact tab.

Each DIY idea still carries an AI-generated
`estimated_co2_saved_kg`. It is not displayed as the saving
and never drives points: `/api/actions` ignores any
client-sent value and stores the factor-derived central
saving (or nothing, when there is no factor), and
`/api/verify` does not read the stored number at all.
Points awarded before this change, under the old
`10 + AI estimate × 20` basis, are unchanged — only new
approvals are priced on factors, so older leaderboard totals
include awards on the previous, larger basis.

## Recyclability score

A share-weighted average of per-material heuristic ratings
(glass and aluminium 95, cardboard and paper 95, HDPE and
steel 90, PET 85, lined carton 60 as a whole item, mixed
plastic 40, bioplastic 30) over the materials the table
knows. These ratings are a rough guide to how widely each
material is accepted and successfully reprocessed in typical
curbside programs — not measurements, and not derived from
the CO2e factors above; they live in the research agent,
separate from the factor table, for exactly that reason.
Unknown materials contribute no evidence; if none matched, no
score is shown. It describes the material in general, not
whether a given city's program accepts the item — the UI
says so.

## Factor publication references

- US EPA Waste Reduction Model (WARM) v16 documentation
  (Dec 2023) — recycling vs landfill factors:
  https://www.epa.gov/system/files/documents/2023-12/warm-background_v16_dec.pdf
- US EPA Waste Reduction Model versions:
  https://www.epa.gov/waste-reduction-model/versions-waste-reduction-model
- UK DESNZ/DEFRA greenhouse gas reporting conversion
  factors (production/material-use factors; publisher page
  for the current edition):
  https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026
- Circular Ecology Inventory of Carbon & Energy (ICE)
  database (production range cross-checks; educational-use
  terms apply):
  https://circularecology.com/embodied-carbon-footprint-database.html

The same list is exported as `EMISSION_FACTOR_REFERENCES`
from `src/lib/emission-factors.ts` and linked on the Impact
tab.

## Uncertainty budget

Every figure is `weight × material share × factor` (upcycle
adds displacement × lifespan/quality), so each input's error
passes through roughly proportionally. Ranked by likely size
for a single scanned item — this ranking is judgement, not
measurement, and no total error bar is claimed:

| Source | Affects | Size | Covered by the displayed range? |
| --- | --- | --- | --- |
| Material-aware assumed weight (published examples, not measured, `docs/weights-online-sourced-check.md`) | all figures, points | Material dominates: PET bottle ~14.5 g vs glass 250–320 g; unknown size widens the range (box 64–490 g) | Partly — the CO2e range now spans the weight range; the central (points basis) can still be wrong for an unusual item |
| Material identification error | all figures | Wrong material = wrong factor entirely (held-out TrashNet: 17/291 valid answers wrong, 9/300 missing-material, `eval/RESULTS.md`) | No |
| Equal-weight material split | multi-material items | Unknown until component weighing exists; a cap-and-label bottle is not 50/50 | No |
| Emission factor spread | recycling potential, footprint | Recycling low–high is roughly ±30% (wider for paper/cardboard, see above); production spread is one-sided (recycled content only lowers it) | Recycling: yes, that is the range. Footprint: partly — see below |
| Displacement × lifespan/quality (upcycle only) | upcycle estimate, points | Scenario range is the whole story: effective factor 0 (low) to 0.8 (high), central 0.5 | Yes, as labelled scenarios, not as a confidence interval |
| Whether recycling actually happens | recycling potential | Binary: contamination/local acceptance can make the realised saving zero | No — "potential" labelling is the mitigation |
| Added DIY materials | upcycle estimate | Uncounted, always overstates net saving | No |

Two display details worth stating plainly:

- The **footprint / recycling / upcycle** ranges shown in
  the UI combine the factor low–high with the assumed-weight
  low–high (low weight × low factor to high weight × high
  factor; central at the central weight). A wide weight
  range (unknown-size box, no published example for the
  material) therefore shows as a wide CO2e range instead of
  hiding behind a flat ±30%. It is still an illustrative
  range, not a confidence interval: the weight examples are
  published figures for other items, not measurements of
  this one, and the estimated-split error is not in it.
  A user-corrected weight replaces the assumed range with
  the single corrected value.

## Assumed weight (type × material × size)

`estimatePackagingWeight()` in `src/lib/emission-factors.ts`
keys the assumed weight on packaging type, primary material
and an optional user-given size band (small/standard/large,
stored as `scans.packaging_size_band`, migration 0017).
Centrals and ranges come from the published examples in
`docs/weights-online-sourced-check.md` (online-sourced, NOT
measured, NOT validated): PET bottle ~14.5 g, glass bottle
250–320 g, aluminium can ~13 g, steel food can 48–52 g,
HDPE bag ~8 g, paper bag ~55 g, plastic tub ~10 g, 1 L
carton 26–40 g, small mailer 64–109 g vs 12-inch shipping
box 400–490 g, 4 oz glass jar 100–130 g vs 8 oz 180–230 g.
Where only one example exists, low/high are an illustrative
uncertainty around it; where no size example exists, small/
large scale by a disclosed assumption (×0.6 / ×1.8); unknown
size keeps the standard central (points never mint from an
unknown) with a wider range. A type × material with no
published example falls back to the old per-type central
with a wide range, labelled assumed in the UI. The central
is the points/CO2e basis, so light plastic items now earn
fewer points than under the old per-type table (PET bottle
12 → 11, aluminium can 13 → 11) and heavy glass/steel more;
past awards are never recomputed. A user-corrected weight
still overrides the whole estimate.

Worked example, one PET bottle at the published-example
weight (about 14.5 g, roughly 10–22 g), single material:

- Footprint: central 0.0145 kg × 3.9 ≈ 57 g CO2e; displayed
  range ≈ 22–86 g (10 g × 2.2 to 22 g × 3.9).
- Recycling potential: central 0.0145 × 1.2 ≈ 17 g, range
  ≈ 8–33 g. A glass bottle instead keys on 250–320 g, so
  its figures are roughly twenty times larger — material,
  not type, drives the weight.
- Upcycle estimate: central 57 g × 0.5 ≈ 28 g (11 points);
  labelled scenarios span 0 g (nothing displaced) to
  ≈ 160 g (0.8 effective). The scenario spread dwarfs the
  factor spread, which is why the scenarios are labelled
  rather than folded into one range.

## Known weaknesses

- The production footprint assumes primary material at the
  central factor. A high-recycled-content item's real
  footprint sits toward the low end of the published range;
  the displayed ±30% does not capture aluminium's full spread.
- The assumed weight (published examples, still unmeasured
  here — the weighed-items gate is unmet) and the
  estimated material split dominate the error for any
  single item. The range covers the stated weight span, not
  a badly wrong material/size reading; correcting the
  weight on the Impact tab overrides the assumption.
- Each DIY idea's `estimated_co2_saved_kg` is still generated
  by the AI model (clamped to 0–5 kg), but it no longer
  drives points or the displayed saving (see "DIY points"
  above). For a PET bottle the factor-based recycling
  potential is roughly 8–33 g CO2e, well under typical AI figures —
  which is why awards dropped when the basis changed. The
  AI field remains in stored ideas; removing it from the
  generation prompt is a separate cleanup.
- The upcycle figure rests on displacement (≤0.8, never
  full) and lifespan/quality assumptions with no published
  factor behind them; the labelled sensitivity range (no
  displacement through long-lived, most-of-a-purchase) is
  the honest statement, and added project materials are
  uncounted. Whether a given project displaced any purchase
  at all is unknowable from a photo.
- Recycling only avoids these emissions if the material is
  actually collected, sorted and reprocessed; contamination
  and local acceptance decide that, not the scan.

## Verification outcomes and duplicate photos

Match confidence is the probability (0–1) that the photo shows
the completed project, stated in the model prompt. Outcomes
(`src/lib/verify/verify-outcome.ts`):

- **Approved** — match ≥ 0.85, issued code read back from the
  photo, no confident non-physical-scene verdict. Only this
  earns points; the criteria are unchanged.
- **Inconclusive** — match confidence 0.5–0.85 (code fine or
  not), a match boolean contradicting its confidence, or a
  possibly non-physical scene under the blocking threshold.
  No points, retry guidance, fresh code. Stored as
  `diy_pending` (the existing action-type set); the API
  response carries `outcome: "inconclusive"`.
- **Failed** — match under 0.5, confident non-physical scene,
  or strong match with a missing/wrong code. The response
  carries a plain `failureReason` and `retryGuidance`.
- **Unavailable** — both AI providers failed; pending, never
  shown as 0% confidence.

Duplicate detection (`src/lib/verify/photo-hash.ts`,
`src/lib/verify/server-photo-hash.ts`): the server stores a
SHA-256 of the exact uploaded bytes plus a 64-bit perceptual
dHash it computes itself, decoding JPEG/PNG with declared
pure-JS decoders (jpeg-js/pngjs; sharp is only a transitive
optional dependency of Next.js, so it is not imported) and
box-averaging to a 9x8 grayscale grid, EXIF orientation
applied to match the browser canvas. A new submission
matching an already-awarded (`diy_completed`) photo exactly,
or within 5 of 64 dHash bits, is refused with 409 before any
cap or AI spend. Only awarded photos are compared, so
retrying the same project after a failed or inconclusive
attempt is never blocked. The browser-computed dHash is
never trusted or stored: WebP has no server decoder here
(no declared pure-JS decoder; sharp is only Next's
transitive optional dependency, and a VP8/VP8L decoder
subset would still refuse most real WebP), so points-mode
verification **fails closed** for WebP — and for JPEG/PNG
the server cannot decode — refusing before cap/AI spend
with a plain request for a JPEG/PNG photo. Exact-bytes
SHA-256 alone cannot stop a re-encoded reuse, so it is not
enough to award points. Feedback-only mode (no points)
still accepts WebP, and the in-app flow downscales large
photos to JPEG, so only a small WebP meets the refusal.
Stored hashes carry their provenance (`src:server`); legacy
rows without it hold client hashes of the same oriented
pixels and remain comparable against the now always
server-computed candidate, within a bit or two of
downscale-method difference.

Photos are stripped of EXIF/metadata before any AI provider
sees them (scan, scan retry, and verify routes, including the
stored scan photo sent for comparison), not only before
storage. Stripping drops the EXIF orientation tag without
rotating pixels, so a small photo that relied on it can be
read rotated — the trade for never sending location metadata
to a third-party model. Storage needs one column, without
which inserts fall back and the check finds no hashes:

```sql
ALTER TABLE public.user_actions
  ADD COLUMN IF NOT EXISTS verify_photo_hash text;
```
