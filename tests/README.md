# Tests — functional map

Historical filenames (`slice-*`, `reviewNN`, `items-*`, `points-*`)
are kept as-is: CI lists and `package.json` reference them by
name, so renaming would break those lists. This file maps each
file to the functional area it covers instead. New tests should
use a functional name (e.g. `disposal-verify-safety.test.mjs`)
and be added to the `test` script in `package.json` and to the
table below.

Run everything offline with `npm test` (35 files, chained in
`package.json`; most run via `tsx` because they import TS
modules, a few via plain `node`). Files marked † are **not** in
`npm test`: they need staging/live env, a database, or are
superseded round-1 suites kept for reference — run them
explicitly as noted in their headers.

## Disposal routing & scan

| File | Covers |
|---|---|
| `disposal.test.mjs` | Jurisdiction-aware disposal routing oracle (sourced label cases) |
| `disposal-verify-safety.test.mjs` | Compostable/contamination tightening, crop-duplicate hash + 0022 crop-band indexing, DIY safety, clarification extraction, rule-engine perf/concurrency |
| `disposal-metrics-provenance-attempt-log.test.mjs` | False-recyclable denominators, provenance checks, provider attempt log |
| `material-composition-monitoring.test.mjs` | Material composition unification, uncertainty labels, disposal prompt, failure monitoring |
| `paper-item-form.test.mjs` | Physical item-form prompting/parsing; paper forms vs tissue |
| `scan-correction-rescan.test.mjs` | Scan correction → re-scan dedupe, unified impact metrics |
| `scan-persistence.test.mjs` | Missing-optional-column fallback for scan persistence (0020 family) |
| `scan-stream.test.mjs` | Scan stream reader: step events, final event, truncation |
| `review-points-1-2-3.test.mjs` | Scan dedupe disposal/condition, leaderboard opt-out (DB), weight type × material × size |
| `review16.test.mjs` | Clarification replay without sending place, structured dimensions |
| `review18.test.mjs` | Physical-vs-disposal separation, disposal schema validation, scorer denominators |
| `review19.test.mjs` | Atomic persistence, persisted clarification, original-photo-required, attempt log |
| `slice-b-env.test.mjs` † | Environmental/analytics checks (round 1; superseded by slice-b2) |

## Verify / duplicate-photo / points

| File | Covers |
|---|---|
| `duplicate-trigger-0015-sim.test.mjs` | Migration 0015 fail-closed duplicate trigger, simulated concurrency |
| `items-6-7-11.test.mjs` | Duplicate-photo robustness (0013 exact SHA + band trigger, audit script), WebP fail-closed hashing, alerting |
| `verify-confidence.test.mjs` | Strict photo-verification confidence validation |
| `slice-b2.test.mjs` | Lifespan scenarios, WebP fail-closed hashing, ai-metrics cache/cost |
| `slice-c2.test.mjs` | Leaderboard cache invalidation, duplicate-photo band lookup, alert rules, WebP verify |
| `slice-b.test.mjs` † | Verify outcome store, provider circuit, ai-metrics summary (round 1) |
| `slice-c.test.mjs` † | DIY safety, municipal rules, contamination guidance (round 1) |
| `review17-core.test.mjs` | Provider response contract, disposal, verify award fields, server photo hash |

## Leaderboard, auth, accounts

| File | Covers |
|---|---|
| `leaderboard-equivalence.test.mjs` | TS fallback ↔ SQL leaderboard equivalence (0014) |
| `auth-relink-plan.test.mjs` | Auth relink planner: verified-email-only mapping, dry-run/prod guards |
| `cross-account-isolation.mjs` † | Staging-only: account B must not see account A's data |
| `review-fix-first.test.mjs` | Verify title/packaging from DB, RLS no-self-update (0021), guest token expiry, orphan sweep |
| `review24.test.mjs` | Stale score, correction persistence, points cap, leaderboard fail-closed, backup tables |

## Ops, migrations, backup/DR, staging

| File | Covers |
|---|---|
| `maintenance.test.mjs` | Maintenance script: orphan selection fail-safe, retention bounds |
| `backup-photos-restore.test.mjs` | Photo-backup restore dry run: manifest/CRC, age-encrypted refusal |
| `db-integration.mjs` | DB integration, mock by default (`npm run test:db`); live staging only with env |
| `staging-dr-prep.test.mjs` | Photo-restore DR prep plan, isolation + multi-auth prep, prod-target refusal |
| `staging-guard.mjs` † | Shared staging-target allowlist guard (helper, imported by staging suites) |
| `staging-regression.mjs` † | Staging regression (`npm run test:staging`); needs staging URL + two test accounts |
| `rollback-check.mjs` † | Post-rollback staging check; needs previous-build URL + tokens |
| `release-db-check.mjs` † | Release gate: unique completed-verification index; needs `DATABASE_URL` + psql |
| `points-7-8-9-10-15.test.mjs` † | Verify-protocol readiness, migration verification coverage, DR doc, staging dry-run defaults |
| `review17-ops.test.mjs` | Migration 0015 verification coverage, maintenance/alert config, municipality registry |
| `review18-ops.test.mjs` | Ops feasible-subset checks (offline, synthetic) |
| `slice-a.test.mjs` | Analytics completion-ranking parity, privacy fail-closed, durable rate limiting |
| `slice-b-ops.test.mjs` | DB validator classifiers, offline migration analysis, backup-restore simulation, benchmark resume |
| `latency.test.mjs` | Cap counts must not fetch payloads; parallel post-claim counts |
| `collection-kit.test.mjs` | Household + weights collection kit tooling (synthetic rows never pass as real) |

## Eval tooling (offline; no live eval)

| File | Covers |
|---|---|
| `eval-run-record.test.mjs` | Benchmark run-record sidecar: commit/row-count provenance, no silent overwrite |
| `eval-strict-backup.test.mjs` | Strict benchmark completeness, threshold/provenance validation, backup export |

## General regression

| File | Covers |
|---|---|
| `regression.test.mjs` | Broad local regression suite (simulated provider, no AI quota) |

## End-to-end (Playwright, `npm run test:e2e`)

| File | Covers |
|---|---|
| `e2e/public-pages.spec.ts` | Public pages load/render |
| `e2e/slice-c.spec.ts` | Slice C browser flows |
