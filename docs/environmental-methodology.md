# Environmental methodology

How EcoVate's CO2e figures are produced, what they mean, and
where they are weak. The factor table itself lives in
`src/lib/emission-factors.ts`; this note is its documentation.

## The three kinds of figure

- **Estimated (scan)** — the Impact tab's carbon footprint.
  Production emissions for the scanned packaging, from the
  research agent's per-material table, an assumed weight by
  packaging type (bottle 50 g, can 30 g, box 100 g, …), and an
  equal-weight split across detected materials. Displayed as a
  range allowing roughly ±30% either way. It is not a
  measurement of the item in hand.
- **Potential (DIY / recycling)** — what could be avoided if
  the item is recycled instead of landfilled, or if a DIY
  project made from it is finished. Both use the same
  factor-based figure (below): assumed weight × material
  share × avoided-vs-landfill factor, shown as its low–high
  range. It depends on the item, not on which DIY idea was
  picked, so every idea for one scan shows the same figure.
  Potential is not saved yet.
- **Verified (after completion)** — the same factor-based
  range, once a completion photo has passed verification
  (project match at 85%+ confidence plus the challenge
  code). Verification proves the project was made; it does
  not measure emissions, so the figure stays an estimate
  even then. Points are awarded from this basis (below).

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

## DIY points

A verified DIY project earns
`round(10 + min(factor central saving, 1 kg) × 20)` points —
base 10, plus 20 per kg of the factor-based central saving
above, with the saving counted toward points capped at 1 kg
(30 points maximum). Realistic savings for one package are
tens to a few hundred grams, so typical awards are 10–17
points; the cap only binds on an unusual material/weight
pairing and bounds what a wrong packaging type could mint.

The basis is recomputed server-side at verification from the
scan's stored materials and packaging type (assumed weight
and equal-weight split as above); the scan row stores no
weight or breakdown, so both are re-derived deterministically,
exactly as the results page re-derives them. When no factor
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

A share-weighted average of per-material ratings (glass and
aluminium 95, cardboard and paper 95, HDPE and steel 90, PET
85, lined carton 60 as a whole item, mixed plastic 40,
bioplastic 30) over the materials the table knows. Unknown
materials contribute no evidence; if none matched, no score is
shown. It describes the material in general, not whether a
given city's program accepts the item — the UI says so.

## Known weaknesses

- The production footprint's per-material table
  (`src/lib/agents/research-agent.ts`) is still an undocumented
  in-house table ("mock carbon database" in its own comment).
  Its values are the right order of magnitude against DEFRA
  material-use factors, but it has not been migrated onto the
  documented factor table; only its displayed ±30% range is
  new. Migrating it is the obvious next step.
- Assumed weight by packaging type and the equal-weight
  material split dominate the error for any single item. The
  ±30% range does not cover a badly wrong weight.
- Each DIY idea's `estimated_co2_saved_kg` is still generated
  by the AI model (clamped to 0–5 kg), but it no longer
  drives points or the displayed saving (see "DIY points"
  above). For a 50 g PET bottle the factor-based potential
  is roughly 40–75 g CO2e, well under typical AI figures —
  which is why awards dropped when the basis changed. The
  AI field remains in stored ideas; removing it from the
  generation prompt is a separate cleanup.
- The assumed-weight table now exists in two places (the
  research agent and `src/lib/emission-factors.ts`, which
  prices points). They must stay in sync or the displayed
  potential and the points basis drift apart.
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

Duplicate detection (`src/lib/verify/photo-hash.ts`): the
server stores a SHA-256 of the exact uploaded bytes plus a
64-bit perceptual dHash computed in the browser (canvas decode;
the server has no declared image-decoding dependency — sharp
is only a transitive optional dependency of Next.js, so it is
not imported). A new submission matching an already-awarded
(`diy_completed`) photo exactly, or within 5 of 64 dHash bits,
is refused with 409 before any cap or AI spend. Only awarded
photos are compared, so retrying the same project after a
failed or inconclusive attempt is never blocked. The
client-computed dHash is advisory — a modified client can
forge it — so this stops honest reuse; the challenge code
remains the fraud defence. Storage needs one column, without
which inserts fall back and the check finds no hashes:

```sql
ALTER TABLE public.user_actions
  ADD COLUMN IF NOT EXISTS verify_photo_hash text;
```
