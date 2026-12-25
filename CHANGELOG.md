# Changelog

All notable changes to EcoVate are listed here, newest first.
Dates are when the change landed on `main`.

## Unreleased

### 1.0.0 — DRAFT, NOT RELEASED

Prepared 2026-12-24. `package.json` stays `0.2.0` and no
`v1.0.0` tag exists until the blockers in
`docs/release-notes-v1.0.0.md` are cleared: the 300-fixture
TrashNet benchmark has not been run (only n=20/provider so
far), Groq answered only 3/20 calls in that run (17 HTTP 503,
no valid accuracy), and verification thresholds are still
calibrated on synthetic cases only, with no real labelled
completed-project photos. Draft notes and the full blockers
checklist: `docs/release-notes-v1.0.0.md`. When released, this
section becomes `## 1.0.0 — <date>` with the measured numbers
filled in; do not date or quote it before then.

## 0.2.0 — 2026-12-24

Minor release (pre-1.0): a large feature and hardening batch
since 0.1.0 with no breaking API or data changes — new
capabilities, not a patch, and not yet 1.0 while staging
isolation, labelled evaluation, and a real restore drill are
still being proven. See `docs/release-tagging.md`.

- Landing: sample text no longer shows literal `\u2014` escapes,
  the sample recyclability score uses the same 0–100% scale as
  results/history, and the guest/Google buttons open the matching
  login mode (`/login?mode=guest` / `?mode=google`).
- Keyboard/accessibility: arrow/Home/End keys on landing and
  results tabs (roving tabindex), visible focus ring, reduced
  motion honoured, recyclability bar exposed as a meter.
- DIY safety warnings (text) on the results selection and the
  project page, matched to the idea's actual hazards.
- Recycle tab: contamination and mixed-material guidance, plus
  King County and Portland rule panels curated from the official
  guides (source + checked date shown, name match only).
- Tests/ops: e2e for mocked results, barcode failure, login
  modes, keyboard tabs, and a11y basics; lint added to CI;
  coverage snapshot published to `docs/coverage.md`;
  `supabase/migrations/` consolidates all SQL with a drift-check
  script; cache-hit and provider-cost fields in AI metrics;
  uptime, backup-restore (dry), load-test (dry), and limitations
  docs (`docs/ops-monitoring.md`, `docs/limitations.md`).

- Landing page: the example scan is now three switchable samples
  (bottle, cardboard box, aluminium can). Still static examples —
  no AI is run.
- Dashboard: weekly and monthly activity, badges, what is left of
  today's allowances, CSV/JSON export of your history, and a
  leaderboard opt-out toggle, stored server-side
  (`users.leaderboard_opt_out` via `PATCH /api/profile`) and
  honoured by every leaderboard path, not just this browser.
- Results: correct the estimated weight and material split on the
  Impact tab and see the saving recomputed. Preview only — the
  saved scan and its points do not change.
- Verify: add up to three extra photos for feedback-only checks,
  run one at a time. They never earn points and do not change the
  main photo flow.
- CodeQL scanning and Dependabot updates on GitHub, plus a local
  coverage report (`node scripts/coverage.mjs`).
- Staging now has its own Supabase project
  (`ppdtwqmpnrvstnksmdkb`), separate from production; staging
  checks are guarded to that project (see
  `docs/staging-isolation.md`).
- DB integration checks (`npm run test:db`,
  `tests/db-integration.mjs`): mock mode by default, live mode
  read-only and refused for any host but the staging project.
- Demo video recorded following `docs/demo-video-script.md`
  (the README GIF remains a screenshot slideshow, not the video).
- Backup-restore dry run and a local load run recorded in
  `docs/ops-monitoring.md` (2026-12-24).

## 2026-12-23

- CI workflow on GitHub (typecheck, tests, build, e2e), tests run
  through `tsx` so they work on Node 20.
- Demo GIF added to the README.
- Factor-based DIY points from published emission factors,
  barcode scanning, local recycling guidance, e2e tests, and an
  evaluation scaffold.
- Emission-factor ranges with a methodology note, signed-out
  landing page with a labelled sample, inconclusive verification
  outcomes, row-level-security fixes, and prompt-injection guards
  on AI inputs.
- Leaderboard top 20 computed in the database with a fallback,
  with deterministic tie-breaking.

## Earlier

- Dashboard score, history thumbnails, and preserved chosen
  projects fixed; missing photos skipped in History and Dashboard.
- Custom domain: the app is served at
  [ecovate.sumitkc74.com.np](https://ecovate.sumitkc74.com.np/).
- Accessibility: main landmark and heading order.
