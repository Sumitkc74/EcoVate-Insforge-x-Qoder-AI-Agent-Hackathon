# Limitations

What EcoVate does not do, stated plainly so nobody has to
guess from the UI.

## Identification and scores

- Material identification is an AI estimate from one photo.
  Look-alike materials (e.g. some plastics, coated paper) can
  be misread, and the app says so when confidence is low.
- The recyclability score is a 0–100% guide: a share-weighted
  average of how recyclable each detected material usually is.
  It is not a promise that any local program accepts the item.
  When there is not enough evidence, no score is shown.
- Carbon figures are estimates from published emission factors
  and an estimated weight, shown as ranges. They are potential
  savings, not measurements, and count only if the item is
  actually recycled or the project is verified.

## Recycling rules

- Curbside rules are local. Built-in panels cover Seattle,
  King County, and Portland only, curated from official guides
  with the source and checked date shown. Everywhere else, the
  app gives general guidance and links out — it does not state
  your city's rules.
- Rules change. A panel is only as current as its checked
  date; your hauler's current list wins.

## DIY projects

- Ideas are AI-generated and feasibility-filtered, but not
  professionally reviewed. Safety warnings are keyword-based
  text, not a substitute for judgement: skip any step that
  feels unsafe, and never reuse chemical/fuel/medicine
  packaging for food, drink, or growing food.
- Verification compares photos; it can be inconclusive, and an
  inconclusive result earns no points rather than guessing.

## Accounts and data

- Guest accounts live in one browser: clearing site data or
  switching browsers loses the guest history. Google sign-in
  is the durable option.
- Daily caps (guests lower than signed-in) exist because AI
  calls cost quota; when a provider is down or capped, scans
  degrade to plainer results or a retry message instead of
  failing silently.
- Photos and history are stored in Supabase; backups are
  weekly, so a restore can lose up to a week of activity.
- Points-mode verification needs a JPEG or PNG photo. The
  server checks each awarded photo against earlier ones by
  decoding it itself, and there is no WebP decoder in the
  declared dependencies, so a WebP photo is refused for
  points (with a plain message) instead of being waved
  through on a browser-supplied hash. Feedback-only
  verification still accepts WebP. The camera flow in the UI
  already produces JPEG; the server cannot tell a camera photo
  from a gallery upload, so the handwritten one-time code in
  the photo is the fresh-evidence check, not the capture source.
- Signing/ops state (2026-12-30): the dedicated
  `ECOVATE_SIGNING_SECRET` is configured in Vercel
  Production and Preview and production was redeployed,
  so production guest-token signing no longer falls back
  to the service key. Migrations 0020 and 0021 have both
  run in production and staging (2026-12-29). Neither
  changes any accuracy or release-gate claim below.
- Leaderboard scores can lag a new completion by up to a
  minute (the board is cached). Privacy changes do not lag:
  opting out, renaming, changing your avatar, or deleting
  your account is checked on the next board read.

## Evaluation

- Accuracy numbers come from the evaluation scaffold in
  `eval/` (results in `eval/RESULTS.md`, coarse material
  only): Gemini held-out TrashNet exact 0.913 (274/300,
  2026-12-25), the disposal-prompt re-run on the same held-out
  fixtures exact 0.887 (266/300, 2026-12-26/27; paired
  difference not significant, McNemar p = 0.134), Garbage
  Dataset v2 indoor-filtered exact 0.767 (184/240,
  2026-12-26), RealWaste residential-waste exact 0.833
  (50/60, 2026-12-27, external online — not household),
  disposal-guidance paired sample exact 0.927 (89/96,
  2026-12-27, p = 1.0 vs previous prompt on the same ids),
  end-to-end disposal on online photos scored only against a
  coarse-label proxy (route exact 0.640 on TrashNet held-out
  predictions, false-recyclable 0; not independent disposal
  accuracy — `docs/eval/disposal-photo-protocol.md`), and
  disposal routes on 117 rule-derived
  oracle-material cases route exact 0.581 before the
  jurisdiction-aware routing change and 1.000 after it — a
  consistency check against the same sourced guides, not
  independent or photo accuracy.
  Groq has no completed 300 run (237/300 non-error, 238
  recorded, 63 remain, exact 0.835 partial,
  availability-confounded, still in progress 2027-01-01),
  so no provider comparison is quoted. The paper
  item-form prompt (`disposal-guidance-v2-item-form`,
  2026-12-30) measured paired-96 exact 0.906 (87/96) vs
  baseline 0.927 (89/96) on the same held-out ids
  (McNemar p = 0.6875, no measurable regression; paper
  11/16 recycle with a usable item form on all 16) —
  tuning-adjacent regression check, not a fresh
  generalization or independent disposal claim. The
  `physical-observation-v1` prompt (2026-12-27) measured
  paired-96 exact 0.844 on 2026-12-28, below the prior
  prompt's 0.927 on the same ids (McNemar p=0.039), and was
  reverted the same day to that prior prompt
  (`disposal-guidance-v1-revert`); tuning-adjacent, no
  full-300 run of either wording at this version. Assumed packaging weights are unvalidated
  (`docs/weights-validation.md`), verification
  false-accept/reject rates are unknown
  (`docs/verify-real-photo-protocol.md`), and no household
  dataset exists yet (`docs/household-waste-dataset-plan.md`).
  How runs are recorded is in
  `docs/benchmark-reproducibility.md`; location coverage and
  its expansion rules are in `docs/location-guidance-plan.md`.
- Independent disposal accuracy is a mandatory v1.0.0 gate
  (thresholds adopted 2026-12-28,
  `docs/eval/acceptance-thresholds.md`) and it is **unmet**:
  no independent human-labelled disposal dataset exists yet,
  and no fresh untouched dataset has been collected for the
  shipped prompt. An online search on 2026-12-28
  (`eval/disposal-reserve/README.md`) found no downloadable
  photo dataset with a clear licence, per-photo
  jurisdiction-based disposal-route labels, and labelling
  independent of EcoVate — the closest candidate, a
  Seattle-guideline-based recycle/trash/compost/specialized
  model card, publishes no licensed dataset and its labels
  are class-level remappings without condition. A fresh
  frozen TrashNet reserve (150 images, 25/class,
  coarse-label proxy only) in `eval/disposal-reserve/`
  was evaluated once on 2026-12-29: material exact 0.880
  (132/150), proxy route exact 0.667 recorded (100/150;
  0.673 recomputed), false-recyclable 1/150. It is a
  proxy regression check with no jurisdiction and only
  recycle/general-waste routes, not independent disposal
  accuracy, and it is now tuning-adjacent — it must not
  be re-tuned on. The 117-case oracle result and the
  coarse-label photo proxy above are consistency/proxy
  checks, not substitutes. Verification false-accept/reject
  rates on real photos and physical weighings are likewise
  still unmeasured (0 real labelled verify rows, 0 physical
  weighings). Internet household/DIY images are only a
  labelled recognition proxy (2026-12-31 multi-project
  check: 12/14 matching depictions recognised, 4/4
  mismatches rejected)
  (`docs/eval/internet-photo-proxy-2026-12-31.md`), not
  genuine completion or household performance.
- Restore proof is partial: staging holds restored
  production rows and the owner account was relinked and
  signed in there (2026-12-27), but staging photo files have
  not been restored or opened through the app, and
  other restored users' relink is unproven; signed-in
  Dashboard/History isolation on restored staging data
  was proven live 2026-12-31 (A 35 points, B 0, B's
  History empty), but the scripted live run (direct
  RLS, photo proxy, delete-refused) and a green run on
  a release commit are still owed.
  The JSON backup export is sequential across tables, not a
  point-in-time snapshot, so snapshot consistency is not
  guaranteed by it (`docs/backup-restore.md`).
- Latency is a small-sample baseline, not a guarantee:
  the 2026-12-30 live re-probe (n=18 Gemini calls,
  deployed `125cd0e`) measured provider p50 1.33s /
  p95 4.78s, claim p50 616 ms / p95 1.15s, and wall
  p50 2.79s / p95 6.18s. The provider tail dominates
  p95; n=18 across different legs is not a controlled
  before/after comparison (`docs/benchmark-reproducibility.md`).
