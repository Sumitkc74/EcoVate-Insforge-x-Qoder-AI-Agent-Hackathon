# Collection kit — household photos + measured weights

Status: **kit only. No household dataset and no measured
weights exist.** Nothing in this folder is data or a result.
Every template/example row is marked `EXAMPLE` or
`SYNTHETIC` in its `record_status` column, and both tools
refuse those rows under `--real`, so a dry run can never be
quoted as a measurement by accident.

Protocols this kit operationalises (quotas, gates, decision
rules live there, not here):

- `docs/eval/household-smartphone-protocol.md` — 240 items,
  30 per packaging type, 10 households, 5 phone models.
- `docs/eval/weights-validation-protocol.md` — same 240
  items weighed; a type is "validated" only at n ≥ 30.

## Layout

```text
eval/collection-kit/
  csv.mjs                 shared CSV reader (no dependency)
  household.mjs           labelling validator + CSV -> fixtures
  weights.mjs             weights validator + error-vs-estimate report
  household/
    capture-checklist.md  phone steps for the collector
    labelling-template.csv            EXAMPLE rows — copy, delete, fill
    labelling-synthetic-example.csv   SYNTHETIC dry-run rows
    predictions-synthetic-example.jsonl  hand-written, scorer dry run only
    manifest-template.json            commit this (filled) when data exists
    photos/<packaging-type>/          folder structure to copy (see below)
    evidence/                         resin-code / second-angle shots
  weights/
    weigh-list.md                     exact items to weigh, plain steps
    weights-entry-template.csv        EXAMPLE rows — copy, delete, fill
    weights-synthetic-example.csv     SYNTHETIC dry-run rows
```

Real photos and filled CSVs go under gitignored
`eval/data/household/` (copy the `photos/` + `evidence/`
structure there) — never commit images or personal data.
Commit only the filled manifest (counts, dates, scale,
consent basis; no images, no names).

## Dry runs (synthetic, proves the tooling only)

```bash
node eval/collection-kit/household.mjs validate eval/collection-kit/household/labelling-synthetic-example.csv
node eval/collection-kit/household.mjs to-fixtures eval/collection-kit/household/labelling-synthetic-example.csv > /tmp/synthetic-fixtures.jsonl
node eval/score.mjs /tmp/synthetic-fixtures.jsonl eval/collection-kit/household/predictions-synthetic-example.jsonl
node eval/collection-kit/weights.mjs eval/collection-kit/weights/weights-synthetic-example.csv
```

Any number those commands print is arithmetic on invented
rows. It says the scripts run; it says nothing about EcoVate
accuracy or real packaging weights.

## Real collection (when Sumit collects)

1. Follow `household/capture-checklist.md` and
   `weights/weigh-list.md` for the same items.
2. Fill copies of the two templates with
   `record_status` = `REAL` on every row.
3. Validate with `--real` (rejects any leftover
   EXAMPLE/SYNTHETIC row):

   ```bash
   node eval/collection-kit/household.mjs validate eval/data/household/labelling.csv --real
   node eval/collection-kit/weights.mjs eval/data/household/weights.csv --real
   ```

4. Convert + score, record the run (date, provider/model,
   commit, manifest) per the protocol; fill and commit the
   manifest. Below quota: counts and intervals only, no
   headline accuracy, weights stay "assumed".
