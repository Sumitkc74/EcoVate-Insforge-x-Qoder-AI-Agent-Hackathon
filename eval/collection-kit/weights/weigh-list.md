# Weigh list — exact items to put on the scale (for Sumit)

Short version of `docs/eval/weights-validation-protocol.md`.
EcoVate currently **assumes** one weight per packaging type
(bottle 50 g, box 100 g, bag 20 g, jar 80 g, can 30 g,
wrapper 10 g, container 60 g, carton 80 g). These weighings
check those numbers. Until a type has 30 real measured
items, it stays "assumed" — a handful of weighings is
progress, not validation.

## You need

- A scale that reads to **0.1 g** (a 1 g kitchen scale
  cannot weigh a ~10 g wrapper well enough). Note its model.
- One known mass for a calibration check each session
  (e.g. coins of published mass totalling ~100 g).
- The same items you photograph (same `item_id` in both
  CSVs), empty, clean and dry.

## Exact items — top materials first

Aim for 30 per packaging type over time, spread across
sizes; no product more than 4 times. Start with these,
which cover the materials EcoVate names most:

| # | Item to weigh | Type | Material it checks | Sizes to spread |
| --- | --- | --- | --- | --- |
| 1 | Plastic water/soda bottle + cap | bottle | PET plastic (+ HDPE cap) | ≤350 ml, 500 ml, 1–2 L |
| 2 | Milk/juice jug + cap | bottle/container* | HDPE plastic | 1 L, half-gallon, gallon |
| 3 | Shampoo/detergent bottle | bottle | HDPE / mixed plastic | small, large |
| 4 | Glass jar + metal lid | jar | glass (+ steel lid) | small jam, large sauce |
| 5 | Glass bottle | bottle | glass | 330 ml, 750 ml |
| 6 | Aluminium drinks can | can | aluminum | 355 ml, 473 ml |
| 7 | Steel food can (beans/tomato) | can | steel | small, 400 g |
| 8 | Cereal/pasta box | box | paper / cardboard | small, family size |
| 9 | Shipping box, flattened | box | cardboard | small, medium |
| 10 | Plastic tub (yogurt/margarine) + lid | container | mixed / HDPE plastic | small, large |
| 11 | Takeout clamshell | container | mixed plastic | — |
| 12 | Milk/juice carton (lined) | carton | tetra pak | 500 ml, 1 L, half-gallon |
| 13 | Chip bag / snack wrapper | wrapper | mixed plastic / unknown | single, sharing |
| 14 | Plastic grocery/produce bag | bag | mixed plastic | — |
| 15 | Paper grocery bag | bag | paper | — |
| 16 | Foil tray / pie tin | container | aluminum | — |

\* Label it the way the labelling guide does for that item;
consistency between the two CSVs matters more than the
boundary call, and disagreements are recorded, not hidden.

## Plain steps, every session

1. Put the known mass on the scale. Write down what it
   reads (`calibration_known_g`, `calibration_reading_g`).
   If it is off by more than 0.2 g (or 1%), do not weigh —
   fix/replace the scale first.
2. Copy `weights-entry-template.csv` to
   `eval/data/household/weights.csv` once, delete the
   EXAMPLE rows, and add one `REAL` row per item.
3. Item empty, clean, dry. Weigh the whole item **3 times**,
   lifting it off between readings. Write all three numbers
   (`reading1_g` … `reading3_g`) — the tool takes the median.
   If the three differ by more than 0.5 g, weigh once more
   and note why (static, draught, residue).
4. Take apart what separates easily (cap, lid, label,
   sleeve, tray + film) and weigh each part. Write them as
   `components`, e.g. `pet plastic:21.8;hdpe plastic:2.2`.
   Parts should add up to the whole within ~2%.
5. Write the size printed on the label (`nominal_size`,
   e.g. `500 ml`) — a 2 L and a 330 ml bottle must not be
   pooled silently.
6. Run the checker and fix what it flags:

   ```bash
   node eval/collection-kit/weights.mjs eval/data/household/weights.csv --real
   ```

   It reports, per type: n, median, IQR, min–max, and how
   far the assumed weight is from the measured median (%).
   The change/no-change decision only applies at n ≥ 30
   (pre-committed rule in the protocol); below that it
   prints "insufficient data — counts only".
