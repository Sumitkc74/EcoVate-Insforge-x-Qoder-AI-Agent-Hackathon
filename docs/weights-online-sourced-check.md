# Online-sourced weight check (not measured)

Status: **desk check only, 2026-12-27 — NOT measured, NOT
validated.** No item was weighed for this document. Every
reference weight below is a published figure found online
(industry association, government LCA, manufacturer or
packaging-supplier page), recorded in
`eval/collection-kit/weights/online-sourced-weights.csv`
with `record_status=ONLINE_SOURCED_NOT_MEASURED`. These rows
must never be mixed into measured rows, and they do not
satisfy the acceptance gate in
`docs/eval/weights-validation-protocol.md` (n ≥ 30 physically
weighed items per type). Until that gate is met, EcoVate
weights stay "assumed" in every doc and UI string.

Purpose: sanity-check `ASSUMED_WEIGHT_KG_BY_PACKAGING`
(`src/lib/emission-factors.ts`) against published weights
before any physical collection, and identify where a single
per-type default cannot be right because material/size —
which the table ignores — dominates.

## Comparison

Assumed = current table. Reference = published figure for
the stated example only (not an average of all items of
that type). Ratio = assumed ÷ reference.

| Type | Assumed | Published example (not measured here) | Reference | Ratio | Reading |
| --- | ---: | --- | ---: | ---: | --- |
| bottle | 50 g | 500 ml PET water bottle + cap (~12.9 g body + ~1.6 g cap) | ~14.5 g | 3.4× | Assumed far too heavy for PET |
| bottle | 50 g | 500 ml glass bottle | ~250–320 g | ~0.18× | Assumed far too light for glass |
| box | 100 g | Small mailer box (8×6×2 to 10×8×3 in) | ~64–109 g | ~0.9–1.6× | Plausible for small mailers only |
| box | 100 g | 12×12×12 in single-wall shipping box | ~400–490 g | ~0.2× | Far too light for shipping boxes |
| bag | 20 g | Thin HDPE carrier (UK EA LCA average) | 8.12 g | 2.5× | Too heavy for thin plastic |
| bag | 20 g | Paper carrier (UK EA LCA) | 55.2 g | 0.36× | Too light for paper |
| bag | 20 g | Heavy LDPE "bag for life" (UK EA LCA) | 34.94 g | 0.57× | Too light |
| jar | 80 g | 4 oz glass mason jar | ~100–130 g | ~0.6–0.8× | Light even for a small glass jar |
| jar | 80 g | 8 oz glass mason jar | ~180–230 g | ~0.35–0.44× | Far too light for glass |
| can | 30 g | Aluminium beverage can, industry-average metallic weight | 12.99 g | 2.3× | Too heavy for drink cans |
| can | 30 g | 400 g steel food can (tare) | ~48–52 g | ~0.6× | Too light for food cans |
| wrapper | 10 g | Metallised chip bag, ~150 g fill | ~12.5 g | 0.8× | Closest match in the table |
| container | 60 g | PP food tub 350–520 ml | ~8.8–11.5 g | ~5–7× | Far too heavy for plastic tubs |
| container | 60 g | 12 oz PP round tub (supplier spec) | 11.34 g | 5.3× | Far too heavy |
| carton | 80 g | 1 litre aseptic beverage carton | ~26–40 g (35 g in 2014 EU average) | ~2–3× | Too heavy |

## Findings

1. **Only `wrapper` (10 g) and small-`box` (100 g) sit near
   a published example.** Every other default is off by
   roughly 2× or more for at least one common material.
2. **Material dominates type.** A "bottle" spans ~14.5 g
   (PET) to ~300 g (glass); a "bag" spans ~8 g (HDPE) to
   ~55 g (paper); a "can" spans ~13 g (aluminium drink) to
   ~50 g (steel food). No single per-type number can be
   within the UI's ±30% for all materials. This is a
   structural limit of the current table, not a tuning
   problem: the honest fixes are material-aware defaults
   (type × material, ideally × size band) or a wider stated
   uncertainty — a decision for the owner, with points
   impact stated first (heavier defaults mint more points,
   cap 30; past awards never recomputed).
3. **Direction of error today:** plastic items (PET bottle,
   HDPE bag, PP tub, carton) are over-weighted, so their
   CO2e/points basis is inflated; glass/steel/paper items
   (glass bottle/jar, steel can, paper bag, shipping box)
   are under-weighted, so theirs is understated.
4. **This check changes no code and no claim.** It is
   evidence for prioritising the physical collection
   (bottle/container/carton/can first — largest ratios on
   common items) and for the material-aware-default
   decision. Published examples are themselves estimates
   or single-product specs from other markets/years; they
   are labelled as such in the CSV and are not a substitute
   for the measured protocol.

## Sources

Full URLs and per-row notes are in the CSV. Headline
sources: Aluminum Association beverage-can KPI/LCA
(12.99 g average can); UK Environment Agency carrier-bag
LCA SC030148 (HDPE 8.12 g, LDPE 34.94 g, paper 55.20 g);
PBL/TNO via Material Insights (500 ml PET body 12.9 g,
cap ~1.6 g); Tetra Pak / Deutsche Umwelthilfe via CORDIS
(1 L carton ~35 g, 2014); Amcor UniPak Luma specs via
Packaging MEA (PP tubs 7.8–11.5 g); packaging-supplier
charts for mailer/shipping boxes and mason jars (weaker
sources, flagged in the CSV).
