# Changelog

All notable changes to EcoVate are listed here, newest first.
Dates are when the change landed on `main`.

## Unreleased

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
  leaderboard opt-out toggle (saved in this browser until the
  server supports it).
- Results: correct the estimated weight and material split on the
  Impact tab and see the saving recomputed. Preview only — the
  saved scan and its points do not change.
- Verify: add up to three extra photos for feedback-only checks,
  run one at a time. They never earn points and do not change the
  main photo flow.
- CodeQL scanning and Dependabot updates on GitHub, plus a local
  coverage report (`node scripts/coverage.mjs`).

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
