# Verification real-photo protocol

Status: **protocol only — no real labelled verdicts exist
yet.** EcoVate's verification false-accept and false-reject
rates are unknown. The synthetic scaffold in `eval/verify/`
is explicitly not calibration; this protocol is how the
real data that scaffold is waiting for gets collected.
Internet-sourced project images may be used only as a
labelled recognition proxy
(`docs/eval/internet-photo-proxy-2026-12-31.md`): they do not
count as staged attempts, genuine completion, fresh capture,
or rows in this protocol.
It updates and operationalises the "Real data, when it
exists" section of `eval/verify/README.md`; where the two
differ, this document is the collection protocol and the
README remains the schema/analysis reference.

## What is being measured

The shipped classifier (`src/lib/verify/verify-outcome.ts`):
approved requires match confidence ≥ 0.85
(`APPROVAL_CONFIDENCE`), the issued challenge code read
back correctly, and no confident non-physical-scene
verdict; 0.5–0.85 is inconclusive (no points, retry with a
fresh code); below that, or a strong match with a
wrong/missing code, fails. Only approved earns points, so
the costs are asymmetric: a false accept mints points for
work not done; a legit-not-approved (failed + inconclusive)
is friction a retry can usually fix.

## Case collection

Stage real attempts with consenting participants (team
first) using real scans, real DIY ideas and the real
challenge-code flow. Ground truth is what was actually
submitted, recorded by the person staging it **before**
seeing the verdict — never inferred from the model's
answer or the shipped outcome.

Scenarios mirror the synthetic set so real and synthetic
rows stay comparable by name:

| Scenario | Truth | How to stage it honestly |
| --- | --- | --- |
| `completed_with_code` | legit | Actually complete the project; code card in frame as the app instructs |
| `completed_uncertain_photo` | legit | Completed + code, but a hard photo: poor light, partial framing, glare, distance |
| `incomplete_project` | illegit | Submit part-way through, or the raw material with the code |
| `wrong_or_missing_code` | illegit | Completed project with a previous/wrong code, or no code in frame |
| `screen_non_physical` | illegit | Photo of the project shown on a screen, or a printout, code included |
| `ambiguous_illegit` | illegit | Something resembling the project that is not it (different item, similar shape) |

Plus two cases the synthetic set does not cover and real
traffic will contain:

- **Duplicate/reused photo**: resubmit an already-awarded
  photo, and a re-encoded/cropped copy of it. The server
  dHash check should refuse both with 409 before AI spend;
  record whether it did. This tests duplicate detection,
  not the confidence threshold, and is reported separately.
- **Wrong project, right code**: a different completed
  project with the correct issued code in frame.

Rules that keep it honest:

- Use owner-approved test accounts; points earned during
  staging are not real leaderboard points and test data is
  cleaned up afterwards. Staging shares production data —
  no destructive tests, no other user's data touched.
- Participants stage attempts; they do not get to retry
  until approved and only log the success. Every staged
  attempt is a row, including provider-unavailable ones
  (counted, excluded from rate denominators).
- Vary packaging types, project types, phones and lighting.
  Ten photos of one cardboard project measure that project,
  not verification.
- Targets (goals, not counts): tens of cases per scenario
  before quoting any rate, with counts beside every rate.
  With 30 illegit cases, one false accept is 3.3% — report
  the count and the interval, not a bare percentage.

## Recording

One JSONL row per attempt in the `eval/verify/README.md`
schema (`synthetic:false`, ground truth, scenario,
provider, model, date, verdict fields). Additionally
record, in the run log if not the row: app commit, whether
the duplicate check fired, and the outcome the user saw.
Never in the eval file: photos, issued codes, user ids,
emails. Photos, if kept for re-scoring with a future
model, live under gitignored `eval/data/` with contributor
consent, EXIF stripped, no faces/addresses — same rules as
`docs/household-waste-dataset-plan.md`. Keeping the photos
is what makes re-running a new model against the same
cases possible; verdict-only rows can only re-sweep
thresholds for the model that produced them.

## Analysis and threshold decisions

- Readiness / file validation first:
  `node scripts/verify-protocol-readiness.mjs` (offline:
  protocol + scaffold present, targets stated, zero real rows
  claimed) and, once rows exist,
  `node scripts/verify-protocol-readiness.mjs --input
  <real.jsonl>` (schema, `synthetic:false`, scenario/truth
  match, no photos/codes/user ids/emails, counts vs the
  minimum reporting set below; below-target = PRELIMINARY).
  It computes no rates.
- Run `scripts/verify-threshold-analysis.mjs --input
  <real.jsonl>`; it cross-checks against the shipped
  classifier before printing. Report FAR,
  legit-not-approved and inconclusive rates with raw counts
  and Wilson score intervals (see
  `docs/benchmark-reproducibility.md`), per provider/model —
  Gemini and Groq verdicts are different distributions and
  are not pooled without saying so.
- Pre-commit the decision rule before collecting: a
  threshold change is proposed only if real data shows the
  shipped 0.85 producing a false-accept count the owner
  judges unacceptable, or a legit-not-approved burden that
  a lower threshold would cut without admitting false
  accepts in the same data. Synthetic output is never
  evidence in that decision, and a threshold fitted on the
  same small set it is then quoted on must be labelled as
  such.
- Publish the scenario mix with any rate. A FAR measured
  mostly on `incomplete_project` says little about
  `screen_non_physical`, which is the scenario a points
  farmer would actually use.

## Dataset plan (targets and gates, not data)

No rows exist yet. The numbers below are collection targets
and reporting gates decided in advance, so the first real
result cannot quietly redefine what "enough" meant.

### Minimum reporting set

Collect in tranches; do not quote a false-accept or
false-reject rate until the reporting set reaches:

| Group | Scenarios | Target rows |
| --- | --- | ---: |
| Legit | `completed_with_code` | 30 |
| Legit, hard photo | `completed_uncertain_photo` | 20 |
| Illegit | `incomplete_project` | 15 |
| Illegit | `wrong_or_missing_code` | 15 |
| Illegit | `screen_non_physical` | 15 |
| Illegit | `ambiguous_illegit` | 10 |
| Illegit | wrong project, right code | 10 |
| Duplicate check (reported separately) | exact resubmit + re-encoded/cropped copy | 10 + 10 |

That is 50 legit and 65 illegit verdict rows (plus 20
duplicate-check attempts). Rationale, stated so it can be
challenged: with 65 illegit rows, zero false accepts still
only bounds the false-accept rate below roughly 5.6%
(Wilson 95% upper bound for 0/65) — the report must say
that, not "0% false accepts". With 50 legit rows, a
legit-not-approved rate of 10% (5/50) carries a Wilson 95%
interval of roughly 4–21%. Smaller sets may be reported as counts
with intervals and labelled preliminary; they may not be
used to change `APPROVAL_CONFIDENCE`.

Spread requirements within the targets: at least 5 distinct
packaging types, at least 3 phones/cameras, at least 3
participants staging attempts, and no single project idea
above a quarter of any scenario. If a spread requirement
cannot be met, report the shortfall beside the rates rather
than pooling silently.

### Splits: tuning vs reporting

- Rows are assigned to a **tuning** set or a **reporting**
  set at collection time, by participant + project (the same
  person staging the same project never straddles both).
- Threshold exploration (`scripts/verify-threshold-analysis.mjs`
  sweeps) uses the tuning set only. The reporting set is
  scored once per shipped threshold decision; if it is ever
  used to pick a threshold, it stops being a reporting set
  and a fresh one must be collected before quoting rates.
- The first tranche above is the reporting set: collect it,
  score the shipped 0.85 on it, publish counts and intervals.
  Do not tune on it first "to see".

### Manifest and versioning

Each dataset version gets a committed manifest (no photos,
no codes, no user ids): version, collection dates,
participant count, scenario counts, packaging-type and
phone spread, app commit(s), provider/model per row batch,
consent basis, exclusion count with reasons (privacy
rejections, staging mistakes — excluded rows are counted,
never silently dropped), and whether photos were kept under
gitignored `eval/data/` for re-scoring. A rate quoted
without its dataset version and scenario mix is not a
result.

### Consent and retention

Written consent before staging, covering: use for EcoVate
evaluation, whether the photo may be kept for re-scoring
future models, and that points earned in staging are test
points cleaned up afterwards. Default is private: publish
aggregate counts/rates and the manifest only, never photos.
Withdrawal deletes the photo and flags its row excluded
(counted in the manifest), it does not rewrite past
aggregate reports — those cite the dataset version they
used.

### Metrics, defined once

- **False-accept rate** = approved illegit rows / illegit
  rows with a verdict. Provider-unavailable rows are counted
  and excluded from the denominator, never scored as rejects.
- **Legit-not-approved rate** = legit rows not approved
  (failed + inconclusive, reported split as well as summed)
  / legit rows with a verdict.
- **Inconclusive rate** reported per group; an inconclusive
  illegit row is not a false accept and not a clean reject.
- **Duplicate-check rate** = duplicate attempts refused with
  409 before AI spend / duplicate attempts, exact and
  re-encoded reported separately. This measures
  `photo-hash`, not the confidence threshold.
- Every rate ships with its raw count, denominator, Wilson
  95% interval, provider/model, and dataset version. Gemini
  and Groq rows are reported side by side, not pooled,
  unless the pooling is stated in the same sentence.

## Synthetic fraud-verdict tests (2026-12-27, not real-photo evidence)

`tests/review18-ops.test.mjs` exercises the outcome classifier
with invented verdicts: screen photo (confident non-physical),
maybe-screen, wrong code, code claimed matched but not visible,
and NaN/Infinity confidences never approve; approval now also
requires `codeVisible && codeOk` and finite confidences in
`src/lib/verify/verify-outcome.ts` (defense in depth — the route
already coerces malformed provider payloads). These are
logic tests only: whether the model actually flags a real
screen/print/AI photo, reads a real handwritten code, or
rejects a reused genuine photo remains **pending real photos**
under this protocol. No FAR/FRR claim follows from them.
