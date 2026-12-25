# Verification real-photo protocol

Status: **protocol only — no real labelled verdicts exist
yet.** EcoVate's verification false-accept and false-reject
rates are unknown. The synthetic scaffold in `eval/verify/`
is explicitly not calibration; this protocol is how the
real data that scaffold is waiting for gets collected.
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
