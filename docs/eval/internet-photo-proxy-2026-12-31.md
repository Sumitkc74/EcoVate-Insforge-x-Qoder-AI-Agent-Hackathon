# Internet-photo proxy check — 2026-12-31

Status: **online proxy only.** The original record was
pushed as `d4c0bd6`; the multi-project section below is a
new local record, not pushed.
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


## Multi-project internet DIY recognition — 2026-12-31 evening

Status: **local record, not pushed.** Production
`d4c0bd6` was used through the feedback-only recognition
path (`feedbackOnly=true`): no points were claimed, no
completion was claimed, and Sumit/tester completion is not
implied. Two disposable guests held four manual packaging
scans (plastic bottle, steel can, glass jar, cardboard box;
packaging photos from Wikimedia Commons). EcoVate's own
stored/selected DIY titles were used; titles were not
invented. Eighteen internet project depictions were checked,
nine per guest (guest feedback cap 10/day), paced about
12 seconds apart. Both disposable guests were deleted
afterwards and their tokens then returned 401.

Results:

- Positive recognition 12/14 = 0.857 [share of matching
  internet projects EcoVate called a match].
- Mismatched-project rejection 4/4 = 1.000 [share of
  deliberately wrong project/title pairings EcoVate called
  no_match].
- Overall expected-outcome agreement 16/18 = 0.889
  [share where match/no_match matched the intended label].
- No provider/cap errors; all 18 returned HTTP 200.
- Failures: P07 magnetic spice tins were rejected because
  shallow wide tins do not match the tall ribbed food-can
  packaging photo; P14 cardboard CD shelf was rejected as
  a large ornate wooden/sculpted bookshelf, not a mini desk
  organizer tray. Both are plausible strictness/form
  mismatches, not provider failures.
- Leniency noted: candle/tea-light lanterns (P05, P06,
  P10) were accepted under LED-lantern titles, so the
  check recognises lantern function more than light source.

| Case | Expected | Internet depiction | EcoVate title checked | Outcome | Confidence | Source / licence |
|---|---|---|---|---|---:|---|
| P01 | positive | plastic-bottle LED chandelier/lantern | LED Fairy Light Lantern | match | 0.95 | [source](https://commons.wikimedia.org/wiki/File:Plastic_Bottles_and_LED_Lights_repurposed_as_a_chandelier_during_Ramadan_in_Muslim_Quarter,_Jerusalem_2011.jpg) — CC BY-SA 3.0 (Victorgrigas) |
| P02 | positive | clear plastic-bottle fairy-light lantern | LED Fairy Light Lantern | match | 0.95 | [source](https://materinstvo.ru/novosti-rossii/17083) — not stated on source page; not redistributed |
| P03 | positive | painted tin-can succulent planter | Rustic Succulent Planter | match | 0.99 | [source](https://casolia.com/coffee-can-crafts-ideas/) — not stated; not redistributed |
| P04 | positive | painted tin-can succulent planters | Rustic Succulent Planter | match | 0.95 | [source](https://houseplantalley.com/the-best-ways-to-upcycle-old-containers-into-planters/) — not stated; not redistributed |
| P05 | positive | punched tin-can candle lanterns | Steel Can LED Lantern | match | 0.95 | [source](https://willowandwall.com/blog/junk-upcycling-ideas/) — not stated; not redistributed |
| P06 | positive | punched pink tin-can lantern | Steel Can LED Lantern | match | 0.95 | [source](https://wondermomwannabe.com/creative-ways-to-reuse-tin-cans/) — not stated; not redistributed |
| P07 | positive | magnetic spice tins on fridge | Magnetic Kitchen Spice Tin | no_match | 0.05 | [source](https://artfulroost.com/2019/08/09/magnetic-spice-jars/) — not stated; not redistributed |
| N01 | negative | plastic-bottle bird feeder submitted as lantern | LED Fairy Light Lantern | no_match | 0.05 | [source](https://commons.wikimedia.org/wiki/File:BI_Bottle_Bird_Feeder_(49773267252).jpg) — CC BY 2.0 (Virginia State Parks) |
| N02 | negative | can-leg chair submitted as planter | Rustic Succulent Planter | no_match | 0 | [source](https://commons.wikimedia.org/wiki/File:Cans_repurposed_as_a_chair_in_Brazil.jpg) — CC BY-SA 3.0 (Victorgrigas) |
| P08 | positive | mason-jar herb planter | Glass Jar Herb Planter | match | 0.95 | [source](https://askanydifference.com/diy-garden-planter-ideas/) — not stated; not redistributed |
| P09 | positive | glass-jar herb planters | Glass Jar Herb Planter | match | 1 | [source](https://creativelivinghub.com/upcycled-glass-jar-home-decor/) — not stated; not redistributed |
| P10 | positive | three glass jars with lit tea lights | Glass Jar LED Lantern | match | 0.95 | [source](https://commons.wikimedia.org/wiki/File:3_Teelichter_in_Schraubgl%C3%A4sern.JPG) — CC BY-SA 3.0 (4028mdk09) |
| P11 | positive | glass-jar fairy-light lantern | Glass Jar LED Lantern | match | 0.99 | [source](https://apartmentice.com/how-to-make-lanterns-from-jars/) — not stated; not redistributed |
| P12 | positive | cardboard three-tier document sorter | Desktop Document Sorter | match | 0.95 | [source](https://www.homedit.com/diy-desk-organizers/) — not stated; not redistributed |
| P13 | positive | cardboard wall mail holders | Wall-Mounted Mail and Note Holder | match | 0.9 | [source](https://www.hometalk.com/posts/organize/storage-ideas/20-amazing-cardboard-box-ideas-3681960) — not stated; not redistributed |
| P14 | positive | cardboard CD organizer/shelf submitted as desk organizer | Mini Desk Organizer Tray | no_match | 0 | [source](https://commons.wikimedia.org/wiki/File:CreativLaeti_-_CDtheque.jpg) — CC BY-SA 3.0 (Gilboonet) |
| N03 | negative | jar bird feeder submitted as herb planter | Glass Jar Herb Planter | no_match | 0.05 | [source](https://commons.wikimedia.org/wiki/File:DIY_Winter_Bird_Feeder_Jar_20230218.jpg) — CC BY 4.0 (E961) |
| N04 | negative | cardboard cat house submitted as document sorter | Desktop Document Sorter | no_match | 0.1 | [source](https://commons.wikimedia.org/wiki/File:Cat%27s_Cardboard_House.jpg) — CC BY-SA 4.0 (Galact Dragonfly) |

Licence/authenticity limits: Commons images above carry
the stated CC licences. Web-page images had no licence
stated on the source page, were used only for this local
recognition check, and are not committed or redistributed.
Source-page depiction does not prove who made a project,
that it was freshly photographed, or that it came from the
packaging in the scan. This is a small, author-selected
recognition proxy across bottle/can/jar/cardboard projects;
it is not independent validation, genuine completion,
household performance, fresh-capture/anti-fraud evidence,
or release-gate evidence. Gate 4 still has 0 real labelled
staged verdict rows.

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

- Internet DIY recognition: the 2026-12-31 multi-project
  proxy recognised 12/14 matching depictions and rejected
  4/4 mismatches, but it is small/author-selected, several
  web images have no stated licence, and authenticity,
  freshness, and completion remain unproven.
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
