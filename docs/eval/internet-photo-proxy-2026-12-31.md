# Internet-photo proxy check — 2026-12-31

Status: **online proxy only, local record, not pushed.**
Sumit will not complete a DIY project. Internet-sourced
project/household images may be used to test whether EcoVate
recognises the depicted item/project, without claiming that
Sumit completed it, that it came from his household, or that
the result is independent validation. This does not close
release gate 4 (verification error rates on real staged
attempts), gate 12 (independent disposal accuracy), or any
household-performance claim.

## Existing household/disposal proxy evidence

These were checked before running anything new, so no
additional AI quota was spent on household recognition:

- Garbage Dataset v2 indoor-filtered, 240 external images:
  material exact 0.767 [share with the right coarse material]
  (`eval/RESULTS.md`, 2026-12-26). Licence recorded as MIT
  per the Kaggle listing, but the images were partly
  web-sourced, so coverage of every original photo is
  uncertain; images/fixtures stay local and gitignored.
- RealWaste, 60 residential-waste images photographed at a
  landfill reception: material exact 0.833 [share with the
  right coarse material] (`eval/RESULTS.md`, 2026-12-27).
  Recorded under the stricter CC BY-NC-SA 4.0 reading;
  images/fixtures stay local and are not redistributed.
- Disposal photo e2e online proxy, 2026-12-27: route exact
  [share matching the coarse proxy route] 0.640 on TrashNet
  held-out predictions, 0.150 on Garbage v2 indoor, and
  0.150 on RealWaste, with false-recyclable 0 on all three.
  The proxy has no jurisdiction/condition ground truth for
  the legacy sets, so this is not disposal accuracy.
- Supplied dataset, evaluated locally 2026-12-31: 348
  genuine internet/dataset images with provisional Seattle
  labels; Gemini route exact 0.583 [share matching the
  provisional route] before the retail/specialist/compost
  route fix and 0.626 on the offline rescore after it.
  Sources were TrashNet 165, TACO 161, RealWaste 18, and
  Wikimedia Commons 4. TACO's exact licence variant/creator
  is unverified and RealWaste is noncommercial, so the
  images must not be committed or redistributed. Labels are
  provisional, Seattle-only, weights estimated, and the 120
  verification rows are simulated.

## Existing internet DIY recognition evidence

On 2026-11-23, an internet-sourced hanging bottle-planter
image and an internet-sourced clear PET bottle image were
used in a disposable-guest challenge-flow test. The planter
image was recorded then as coming from
`grandmas-easy-recipes.asckat.com` via Pinterest and the
bottle image from `twopackaging.com`; the exact source pages
and licences were not recovered in the 2026-12-31 recheck,
so neither image is copied into this repository or
redistributed. Their local SHA-256 values are
`d98bdc2169b6069b179cab65d36867bb340f4e0a598c2de3adfd8e380724e87f`
(planter, 474x842 JPEG) and
`7ca8df2415a2d56ed546c0e6f3a0d0243eb5c9c71fbbee3ff4de651eb25b8bee`
(bottle, 800x800 JPEG). Provenance and physical authenticity
are unverified; the images must not be described as Sumit's
project or as proof that a depicted project was completed by
any particular person.

The 2026-11-23 test digitally overlaid the issued challenge
code on a paper-like patch. EcoVate recognised the depicted
hanging planter as matching the selected project and read
the correct overlaid code, approved the disposable guest,
and awarded 13 test points; a new challenge and a re-verify
for the awarded project were then blocked with 409. With a
wrong overlaid code, EcoVate rejected the attempt with the
code-mismatch message. Both disposable guests were deleted.
All 12 recorded checks passed.

That proves only the old recognition/award plumbing for one
internet depiction plus a digitally added code. It does not
prove fresh capture, handwritten-code evidence, anti-fraud
strength, genuine completion, current-model performance, or
false-accept/false-reject rates. The digital overlay is
exactly the kind of submission the real-photo protocol is
meant to distinguish from a staged physical attempt.

## Additional check run 2026-12-31 (offline, no AI quota)

No new provider call, production guest, points award, or
image upload was made. The current local code at `491f3a0`
was checked offline:

- `node scripts/verify-protocol-readiness.mjs`: passed;
  real labelled verdict rows in the repo remain 0, and the
  600 synthetic cases remain assumptions, not calibration.
- `./node_modules/.bin/tsx tests/verify-confidence.test.mjs`:
  150 checks passed, including the 0.85 approval threshold,
  malformed-confidence handling, wrong/missing-code handling,
  physical-scene handling, and feedback-only classification.
- `node scripts/verify-synthetic.mjs --self-check`: passed;
  the committed 600 synthetic cases match the generator and
  remain explicitly not calibration.
- `./node_modules/.bin/tsx tests/disposal.test.mjs`: passed;
  oracle 117/117 route and recyclable, 0 false-recyclable.
  This is rule consistency, not photo accuracy.
- Duplicate-photo proxy on the local internet planter image,
  using the shipped server dHash assessment: original vs
  JPEG re-encode distance 0 [differing dHash bits] and vs
  50% resize distance 1, both inside the duplicate threshold
  of 5; original vs a 90% centre crop distance 15, outside
  the threshold; planter vs bottle distance 36, not a
  duplicate. So exact/re-encoded/resized reuse is caught by
  this check, while a modest centre crop is not caught by
  dHash alone.

## Done / partial / blocked

Done:

- Existing internet household/disposal proxy results were
  inventoried and kept labelled as external/provisional.
- Existing internet DIY planter recognition was rechecked
  against its local artifacts and recorded with source,
  licence, authenticity, and digital-overlay limits.
- Current verify classifier, synthetic scaffold, disposal
  oracle, protocol readiness, and duplicate-photo behaviour
  were checked offline with no AI quota spent.

Partial:

- Internet DIY recognition: one old planter depiction was
  recognised in the challenge flow, but there is no current
  multi-project internet recognition set, no recovered
  licence/provenance for the two images, and no measured
  recognition rate.
- Duplicate detection: re-encode/resize reuse is caught by
  dHash; the tested 90% centre crop is not.
- Household/disposal recognition: external proxies exist,
  but labels, jurisdictions, capture conditions, and
  licences limit every claim.

Blocked / still unproven:

- Genuine completion by Sumit: he will not do a DIY, so this
  remains unmet by choice and must not be claimed.
- Real verification error rates: still 0 real labelled
  verdict rows; gate 4 remains not met.
- Independent disposal accuracy: no independent,
  human-labelled, multi-jurisdiction dataset; gate 12
  remains not met.
- Real household performance, measured weights, fresh
  capture/handwritten-code strength, and anti-fraud
  calibration remain unproven.
