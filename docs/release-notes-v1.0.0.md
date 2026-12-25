# EcoVate 1.0.0 — release notes (DRAFT, NOT RELEASED)

> **Status: not released.** `package.json` remains `0.2.0`, no
> `v1.0.0` tag exists, and nothing in this file may be quoted as
> a 1.0.0 announcement until every blocker below is cleared and
> the owner explicitly approves the bump, tag, and push.
> Prepared 2026-12-24 as readiness prep only.

## Why not 1.0.0 yet — honest assessment

1.0.0 should mean the headline claims are measured, not just
built. The app surface is broad (scan, DIY, verify, dashboard,
leaderboard, recycle guidance, export, staging isolation,
e2e/coverage/CI), but the three measurements that back its
core promises are not done:

1. **300-fixture TrashNet benchmark not run.** Fixtures were
   expanded to 300 rows (50/class, seed 42) on 2026-12-24, but
   the only live run is n=20/provider from the earlier 150-row
   sample (`eval/RESULTS.md`). Gemini scored 18/20 coarse exact
   (0.90, macro F1 0.883) — a smoke result with wide
   uncertainty, not a 1.0 accuracy claim. Note the deployed
   benchmark route caps at 40 calls/day, so a 300-per-provider
   run needs either several days at the cap or a deliberate,
   owner-approved cap change for the run — decide that before
   starting, and record cap use in `eval/RESULTS.md`.
2. **Groq provider still blocked.** In the 2026-12-24 run only
   3 of 20 Groq calls answered; 17 returned HTTP 503
   (quota/backoff). That is a reliability result, not accuracy,
   and no Gemini-vs-Groq comparison can be quoted until Groq
   completes a valid run on a day its quota is clear. Since
   Groq is the fallback when Gemini quota is out, 1.0.0 should
   not ship while the fallback is unmeasured.
3. **No real verification photos.** Verify false-accept /
   false-reject rates are unknown. `eval/verify/` is a
   synthetic scaffold (600 invented cases) that explicitly must
   not be used to pick or justify `APPROVAL_CONFIDENCE`. Real
   labelled completed-project photos (legit and illegit,
   including wrong/missing code and screen/printout cases) are
   required, then `scripts/verify-threshold-analysis.mjs
   --input <real.jsonl>` run and the threshold decision
   recorded.

Carried over from the 0.2.0 notes, also confirm before 1.0.0:

4. Staging isolation proven live (separate Supabase project
   `ppdtwqmpnrvstnksmdkb`; a green live staging-isolation run
   on the release commit, not just the guard code).
5. A real backup restore into a scratch project — so far only
   a dry run is recorded (`docs/ops-monitoring.md`).

## Blockers checklist (all must be checked to release)

- [ ] 300-fixture TrashNet run completed for Gemini (or a
      smaller n explicitly agreed and justified in
      `eval/RESULTS.md`), with per-class P/R/F1, latency, date,
      model, and cap use recorded; predictions files kept.
- [ ] Groq completes a valid run (failures counted and
      reported separately, not scored as accuracy); provider
      comparison quoted only from that run.
- [ ] Real labelled verify photos collected; threshold
      analysis run on them; `APPROVAL_CONFIDENCE` confirmed or
      changed with the evidence recorded in `eval/verify/`.
- [ ] Live staging-isolation check green on the release commit.
- [ ] Real restore drill done and dated in
      `docs/ops-monitoring.md`.
- [ ] CI green on the release commit (typecheck, tests, build,
      e2e, lint, CodeQL).
- [ ] `docs/limitations.md` updated so no accuracy number is
      quoted beyond what the runs above support.
- [ ] Owner approves: bump `package.json` to `1.0.0`, date the
      CHANGELOG section, tag `v1.0.0`, push (see
      `docs/release-tagging.md`).

## Draft release notes (fill in bracketed numbers at release)

EcoVate 1.0.0 — first stable release.

- Scan a packaging photo for material identification,
  recyclability score, and carbon-saving estimate with ranges
  and a published methodology (`docs/environmental-methodology.md`).
  Coarse-material accuracy on the TrashNet benchmark:
  [n=…, exact …, macro F1 …, model …, date …] — coarse
  material only, no packaging-type or weight claim.
- DIY reuse ideas with safety warnings, and photo verification
  with an inconclusive band that earns no points rather than
  guessing. Verification error rates on real labelled photos:
  [false-accept …, false-reject …, n=…].
- Recycle guidance: Seattle, King County, and Portland panels
  curated from official guides with source and checked date;
  general guidance elsewhere.
- Dashboard with activity, badges, allowances, CSV/JSON
  export, and server-side leaderboard opt-out; leaderboard
  top 20 computed in the database.
- Guest and Google sign-in, daily AI caps, Gemini with Groq
  fallback [Groq benchmark: n=…, exact …, date …].
- Known limits are stated in `docs/limitations.md`; read them
  before quoting any number from this release.
