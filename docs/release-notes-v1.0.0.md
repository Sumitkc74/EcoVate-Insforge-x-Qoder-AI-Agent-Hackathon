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

1. **Trash/unknown prompt fix unmeasured.** The 300-fixture
   TrashNet Gemini run completed 2026-12-24/25 and was
   re-scored 2026-12-25 after fixing the scorer (empty/unknown
   had been counted as trash): exact match 0.777 (233/300,
   Wilson 95% CI 0.726–0.820; valid-only 0.823), macro F1
   0.737, trash precision — / recall 0.00 / F1 0.00 (trash was
   never predicted — the run-time prompt had no trash option).
   The temporary 340/day benchmark cap was restored to the
   default 40/day after the run. The vision prompt now offers
   trash distinct from unknown with contaminated/mixed
   detection, but that change has no measured number yet, and
   the seed-42 fixtures informed it, so it needs a held-out
   run on disjoint images before any improvement is quoted
   (`eval/RESULTS.md`, `eval/README.md`).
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

- [x] 300-fixture TrashNet run completed for Gemini, with
      per-class P/R/F1, latency, date, model, and cap use
      recorded in `eval/RESULTS.md` (corrected scoring,
      2026-12-25); predictions files kept.
- [ ] Held-out run of the fixed trash/unknown prompt on
      disjoint TrashNet images (excluding the seed-42 fixture
      ids), with trash precision/recall reported; no accuracy
      improvement quoted before then.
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
  n=300, exact 0.777 (233/300, Wilson 95% CI 0.726–0.820;
  valid-only 0.823), macro F1 0.737, trash recall 0.00,
  `gemini-3.5-flash-lite`, 2026-12-24/25 (corrected scoring)
  — coarse material only, no packaging-type or weight claim.
  [Held-out result for the fixed trash/unknown prompt: …]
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
