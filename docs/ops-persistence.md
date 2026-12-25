# Ops persistence: verify outcomes, provider circuit, metrics

One optional SQL file, `docs/ops-persistence.sql`, run once in
the Supabase SQL editor (safe to re-run). Until it runs, every
piece below degrades to the previous behaviour — nothing breaks,
the data just is not durable across server instances.

## Verify outcome + reason

`/api/verify` stores the classifier's precise outcome
(`approved` / `inconclusive` / `failed` / `unavailable`) and
machine-readable reason (`code_mismatch`, `match_uncertain`, …;
null when approved) in `user_actions.verify_outcome` /
`verify_reason`, via a new top insert tier
(`src/lib/verify/outcome-store.ts`). Before the columns exist
that insert fails on the missing column and the existing tiers
save exactly as before. `action_type` alone could not tell an
inconclusive attempt from an outage — both are `diy_pending`.

## Provider circuit breaker

Gemini (30 min) and Groq (60 s) quota-429 backoffs now share
`src/lib/vision/provider-circuit.ts`: in-memory for the existing
synchronous reads, persisted to `public.provider_circuit` so a
second instance (or a cold start, after its first background
refresh) skips the dead provider too. Writes and refreshes are
fire-and-forget and throttled; a missing table or DB failure
falls back to pure in-memory with a 10-minute retry pause. The
breaker stays an optimisation, never a gate: worst case is the
old behaviour, one wasted attempt. `isGeminiBackedOffAsync()` /
`isGroqBackedOffAsync()` await the persisted state for callers
that can.

## ai_metric summary

Every `recordAiMetric` call now also inserts into
`public.ai_metrics` (route/outcome/provider/latency only, pruned
after 90 days) when the table exists; before that it stays
console-log + `alert_events` failures as before.

Owner-only summary, same `X-Backup-Token` auth as
`/api/alerts/test` (unset `BACKUP_TOKEN` refuses everyone):

```
curl -H "X-Backup-Token: $BACKUP_TOKEN" \
  "https://ecovate.sumitkc74.com.np/api/metrics?hours=24"
```

`hours` is 1–720 (default 24). The response carries counts by
route/outcome/provider, latency avg/p50/p95, verify outcome and
reason counts, and provider circuit state. `source` says where
the numbers came from: `ai_metrics`, or
`alert_events_failures_only` before the SQL has run (failures
only — never read that total as all traffic). Aggregates only:
no user ids, emails, photos, or codes. Rows are capped at
20,000 per window with `truncated: true` when hit.

## Cross-account isolation check (staging)

`tests/cross-account-isolation.mjs` proves account B cannot see
account A's seeded scan in History or Dashboard, cannot open
A's signed photo URL (nor can an anonymous request), and cannot
delete A's scan. Staging-guarded like
`tests/staging-regression.mjs` (`ECOVATE_STAGING_HOSTS`
allowlist + `ECOVATE_STAGING_CONFIRM=staging`); never point it
at production. Fixtures: `ECOVATE_STAGING_URL`,
`ECOVATE_TOKEN_A`, `ECOVATE_TOKEN_B`, `ECOVATE_SCAN_ID` (A's
seeded scan, with photo, in A's first History page). Optional
`ECOVATE_PHOTO_URL`, and `ECOVATE_COOKIE_A`/`ECOVATE_COOKIE_B`
session cookies — the image proxy proves ownership by cookie,
so the owner-opens-photo assertion only runs with
`ECOVATE_COOKIE_A` set. Missing fixtures skip locally and fail
in CI, same as the staging regression.

## Provider comparison (eval)

See `eval/README.md`: `scripts/provider-compare.mjs` is a dry
run by default (plan only, no calls, no quota); a live run
needs `--live` plus `ECOVATE_PROVIDER_COMPARE_CONFIRM=spend`.
`eval/score.mjs` reports per-material precision/recall/F1 and a
per-provider breakdown when prediction rows carry
provider/model/latency fields.
