# Benchmark cap restore (prepared, not yet executed)

Status 2026-12-29: **blocked until the Groq 300 benchmark
finishes** (219/300 non-error, 220 recorded, 81 remain;
cap 145/1000 at last success). Production
`BENCHMARK_DAILY_CAP` is still raised to 1000 in Vercel
for that run. Do not restore early: the runner
would stop at the 429 with fixtures unrun. Nothing in this
document changes production by itself.

## Gate — all must hold before restoring

1. `eval/predictions-groq-300.jsonl` holds 300 non-error rows
   (the runner prints `recorded_valid=300/300`), and the Groq
   result is recorded in `eval/RESULTS.md` from that exact file.
2. No other benchmark run is in flight or planned that day
   (Gemini disposal / deployed runs share the same cap).

## Exact steps (owner, Vercel dashboard)

1. Vercel → EcoVate project → Settings → Environment Variables.
2. Delete `BENCHMARK_DAILY_CAP` from **Production** (only that
   variable; leave `BACKUP_TOKEN` / `BENCHMARK_TOKEN` and every
   other variable untouched). Removing it restores the code
   default of 40/day (`BENCHMARK_DAILY_CAP_DEFAULT`,
   `src/lib/benchmark-cap.ts`; unset/invalid → 40, clamped
   1..1000 — covered in `tests/review18-ops.test.mjs`).
3. Redeploy Production (Deployments → latest → Redeploy, or
   push any commit). Env changes do not apply to the running
   deployment until a redeploy.
4. Verify with one owner benchmark call (it counts against the
   cap): the response `daily_cap.limit` must read **40**, not
   1000. If it still reads 1000, the redeploy did not pick up
   the env change — check the variable is gone from Production
   (not just Preview/Development) and redeploy again.
5. Record the restore date in `docs/release-notes-v1.0.0.md`
   gate 3 and `CHANGELOG.md`. Only then is the release gate met.

## If a future run needs the cap raised again

Set `BENCHMARK_DAILY_CAP` in Production to the run size plus
that day's earlier claims (max 1000), redeploy, run, then
repeat the restore above the same day the run finishes. The
raised cap spends real AI quota through an owner-token route;
it is a temporary state, never the resting one.
