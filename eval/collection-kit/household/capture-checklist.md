# Capture checklist — household packaging photos (for Sumit)

One item at a time. This is the short version of
`docs/eval/household-smartphone-protocol.md`; if they ever
disagree, the protocol wins. Target over time: 240 items,
30 each of bottle / box / bag / jar / can / wrapper /
container / carton, from 10 households and 5 phone models.
A first batch from your own kitchen is fine — just record
the household/phone honestly so the shortfall is visible.

## Before you start (once)

- [ ] Copy `eval/collection-kit/household/labelling-template.csv`
      to `eval/data/household/labelling.csv` (gitignored) and
      delete the EXAMPLE rows. Copy the `photos/` + `evidence/`
      folders next to it.
- [ ] Get written consent from each household: photos stored
      for EcoVate evaluation, published yes/no (default no).
- [ ] Turn off location tagging for photos, or plan to strip
      EXIF (including GPS) before the files are stored.
      `exif_stripped` must be `yes` for every row.

## For each item

1. Pick real packaging you actually used. No stock photos,
   no screenshots, no hazardous/chemical/medicine packaging.
2. Empty it. Clean and dry is the usual state, but keep some
   crushed, label-damaged or residue items — the set needs
   them (protocol condition mix), tagged honestly.
3. Take ONE "as scanned" photo with your phone, the way you
   would scan it in EcoVate: original photo, no filter, no
   pre-shrinking. Vary it across items: some bright daylight,
   some evening indoor light; some on a plain surface, some
   on a cluttered counter; some centred, some angled/distant.
4. Check the photo: no faces, no identifying hands, no mail,
   addresses, plates or reflections. If any slipped in,
   delete the photo, retake, and count the rejection for the
   manifest.
5. If the resin code / material marking is not readable in
   the main photo, take a close-up and save it under
   `evidence/` — labelling evidence only, never scored.
6. Save the main photo as `photos/<type>/<item_id>.jpg`
   (e.g. `photos/bottle/HH-001.jpg`) and the close-up as
   `evidence/<item_id>-resin.jpg`.
7. Weigh the same item (see `../weights/weigh-list.md`) and
   use the same `item_id` in both CSVs.
8. Add one row to `labelling.csv` with `record_status` =
   `REAL`: household, phone model + OS, date, product
   (brand + size, e.g. `brand-500ml-water`), packaging type,
   materials, lighting/background/framing/condition tags.
   Material you cannot determine = `unknown`. Never copy
   EcoVate's answer into the label.
9. A second person labels the same item independently
   (`labeller2_*` columns) without seeing your labels.
   Disagreements: third person decides, note it in
   `adjudication_note`; still unclear = `ambiguous` = yes.

## After each batch

```bash
node eval/collection-kit/household.mjs validate eval/data/household/labelling.csv --real
```

Fix every error it prints (duplicate photos, missing
labeller, EXIF not stripped, leftover EXAMPLE rows). The
summary shows progress against the 240 / 30-per-type /
10-household / 5-phone quota. Below quota the set is counts
only — no accuracy headline, and do not tune prompts
against it.
