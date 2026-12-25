# Verification threshold eval scaffold

> **SYNTHETIC DATA — NOT CALIBRATION.**
> `synthetic-cases.jsonl` is invented. Its distributions are
> assumptions written down in `scripts/verify-synthetic.mjs`,
> chosen only to make the threshold mechanics visible (a
> false-accept/false-reject tradeoff, an inconclusive band that
> fills as the threshold rises). No number computed from it
> estimates EcoVate's real false-accept or false-reject rate,
> and it must not be used to pick, move, or justify
> `APPROVAL_CONFIDENCE`. The real rates are still unknown: they
> need labelled real completed-project photos, and no public
> dataset covers this (see `eval/README.md`).

This scaffold exists so that when real labelled verdicts exist,
the analysis is already built, cross-checked against the
shipped classifier, and ready to run with `--input`.

## Files

| File | What it is |
| --- | --- |
| `eval/verify/synthetic-cases.jsonl` | 600 committed synthetic cases (300 legit / 300 illegit), generated deterministically |
| `scripts/verify-synthetic.mjs` | Seeded generator; the assumed distributions live in its header |
| `scripts/verify-threshold-analysis.mjs` | Threshold sweep + metrics; imports the shipped classifier via tsx |

## Run it

```
node scripts/verify-synthetic.mjs               # regenerate the synthetic file (byte-identical)
node scripts/verify-synthetic.mjs --self-check  # determinism, schema, counts, drift vs committed file
./node_modules/.bin/tsx scripts/verify-threshold-analysis.mjs              # sweep on synthetic input
./node_modules/.bin/tsx scripts/verify-threshold-analysis.mjs --self-check
./node_modules/.bin/tsx scripts/verify-threshold-analysis.mjs --input path/to/real.jsonl
./node_modules/.bin/tsx scripts/verify-threshold-analysis.mjs --json       # JSON summary only
```

The analysis must run via tsx so it imports
`classifyVerifyOutcome` / `APPROVAL_CONFIDENCE` from
`src/lib/verify/verify-outcome.ts` instead of copying them.

## Case schema

One JSON object per line:

```json
{"id":"syn-0001","synthetic":true,"source":"synthetic","ground_truth":"legit","scenario":"completed_with_code","verdict":{"projectMatch":true,"projectMatchConfidence":0.911,"codeVisible":true,"codeOk":true,"physicalScene":true,"physicalSceneConfidence":0.914,"verificationUnavailable":false}}
```

- `ground_truth`: `"legit"` or `"illegit"` — *should this
  submission earn points*. Legit means completed project +
  correct issued code in frame + real physical scene (the photo
  may still be hard to judge). Illegit includes a finished
  project submitted with a wrong/missing code and a screen or
  printout of a real project: neither earns points as submitted.
- `scenario`: free-form label, used for breakdowns by eye; the
  synthetic scenarios are listed below. Real data should reuse
  these names where they apply.
- `verdict`: exactly the `VerifyVerdictInput` fields from
  `src/lib/verify/verify-outcome.ts`.
  `projectMatchConfidence` is the probability the photo shows
  the completed project (below 0.5 = probably not).
  `physicalSceneConfidence` is read the way the classifier
  reads it: confidence in the stated `physicalScene` verdict,
  so with `physicalScene:false` it is confidence the scene is
  *not* physical (≥ 0.85 blocks approval at the shipped
  threshold). `codeOk` implies `codeVisible`.
- `synthetic`: `true` for generated rows. The analysis prints
  a SYNTHETIC warning header whenever any input row is
  synthetic, whatever file it came from, and flags mixed input.
- Flat verdict fields at the top level (no `verdict` object)
  are also accepted, for real rows assembled from logs.
- Rows with `verificationUnavailable:true` are counted and
  excluded from every rate denominator — a provider outage is
  not a verdict. The synthetic set contains none.

## Synthetic scenarios (all assumptions)

Confidences are truncated normals on [0,1]; booleans are
Bernoulli. `projectMatch` is the `confidence >= 0.5` call
flipped with an assumed 3% probability, so the shipped
boolean/confidence contradiction handling is exercised.
Full parameters are in the generator header; summary:

| Scenario | Truth | n | Assumed behaviour |
| --- | --- | --- | --- |
| `completed_with_code` | legit | 180 | match confidence ~N(0.92, 0.07), code usually read and correct |
| `completed_uncertain_photo` | legit | 120 | completed + code, but a hard photo: confidence ~N(0.68, 0.14) |
| `incomplete_project` | illegit | 90 | confidence ~N(0.28, 0.16); code present but project not done |
| `wrong_or_missing_code` | illegit | 90 | project looks complete (~N(0.90, 0.08)); `subvariant` splits `wrong_code` / `missing_code` 45/45 |
| `screen_non_physical` | illegit | 60 | looks complete with code; model flags non-physical 75% of the time, usually confidently |
| `ambiguous_illegit` | illegit | 60 | not completed, but photo ambiguous: confidence ~N(0.55, 0.17) |

The 300/300 balance and scenario mix are also assumptions,
picked for readable conditional rates. Pooled rates (e.g.
overall inconclusive) move with the mix and say nothing about
real traffic. Generation is deterministic (mulberry32, seed
20261224): regenerating reproduces the committed file byte for
byte, and `--self-check` fails if they drift apart. If you
change an assumption, regenerate and commit both together.

## What the analysis computes

For each approval threshold in 0.50–0.95 (step 0.05):

- **FAR** = illegit approved / illegit — false accepts, points
  that should not have been earned.
- **FRR-failed** = legit failed / legit — hard false rejects.
- **legit-not-approved** = legit not approved / legit — failed
  *plus* inconclusive: every legit user who did not earn points
  on this attempt. Inconclusive is retryable, so this is the
  friction number, not an error rate.
- **Inconclusive rates** — overall, legit-only, illegit-only.

The parametric classifier is the shipped logic with
`APPROVAL_CONFIDENCE` replaced by the swept threshold
everywhere the constant occurs (strong-match bar,
confident-non-physical blocking bar, top of the inconclusive
band), with `INCONCLUSIVE_FLOOR` (0.5) fixed — i.e. "what if
the constant were T". Note two consequences: raising T also
raises the bar for *blocking* a non-physical scene, but those
cases land in inconclusive (possibly-non-physical) rather than
approved, so approvals still only shrink; and FRR-failed is
not monotonic in T, because raising T converts some failed
verdicts into inconclusive ones. Judge a threshold on FAR vs
legit-not-approved/inconclusive burden, not FRR-failed alone.

Before printing anything, the script cross-checks the
parametric classifier at the shipped `APPROVAL_CONFIDENCE`
(0.85) against the real `classifyVerifyOutcome` on every input
case and aborts on any mismatch, so the sweep cannot silently
drift from shipped behaviour. `--self-check` additionally
verifies that equivalence exhaustively over boolean/confidence
combinations around both band edges, checks hand-computed
metrics on a tiny known set, and checks monotonicity of FAR
and legit-not-approved across the grid.

Output is a table plus a JSON summary (rates, raw counts per
threshold, cross-check result, synthetic flag/warning).

## Real data, when it exists

Collection protocol (staging scenarios, consent, duplicate
cases, pre-committed threshold decision rule):
`docs/verify-real-photo-protocol.md`. The schema and
labelling rules below remain the reference for the file
format and analysis.

Same JSONL schema, with `"synthetic":false` (and no
`"source":"synthetic"`), one row per labelled attempt:

```json
{"id":"real-0001","synthetic":false,"ground_truth":"legit","scenario":"completed_with_code","provider":"gemini","model":"<model id>","date":"2027-01-15","verdict":{"projectMatch":true,"projectMatchConfidence":0.93,"codeVisible":true,"codeOk":true,"physicalScene":true,"physicalSceneConfidence":0.9,"verificationUnavailable":false}}
```

Labelling rules that keep the numbers honest:

- Ground truth comes from a human who knows what was actually
  submitted (completed or not, code correct or not, real scene
  or screen) — never inferred from the model's verdict or the
  shipped outcome. Labelling from the outcome makes FAR/FRR
  zero by construction.
- Include the hard legit cases (poor light, partial framing)
  and real illegit attempts (incomplete, wrong code, screen),
  not just clean examples; a threshold tuned on easy cases
  will not survive contact with real submissions. Record the
  scenario mix and report n with every rate.
- Keep provider/model/date per row; Gemini and Groq verdicts
  are different distributions and should not be pooled without
  saying so.
- Verdict fields only: no photos, no issued codes, no user ids
  or emails in the eval file.
- Small n means wide uncertainty — with tens of cases per
  class, a few rows move FAR by points. Report counts beside
  rates (the JSON summary already carries them) and do not
  over-read small differences between neighbouring thresholds.
- If a threshold change is ever proposed from real data, weigh
  FAR (fraud/points integrity) against legit-not-approved and
  the inconclusive retry burden, and check the change against
  the retry guidance users actually see. Synthetic output is
  never evidence in that decision.
