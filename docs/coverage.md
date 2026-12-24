# Test coverage

Snapshot from `node scripts/coverage.mjs` on 2026-12-24.
Function coverage only, for the `src/` files the regression
suite (`tests/regression.test.mjs`) actually loaded. Files it
never imports are not listed and are not covered by this
number; line coverage is not reported (see the script header
for why). Re-run the script to refresh this file.

| File | Functions covered | % |
| --- | --- | --- |
| `src/lib/agents/research-agent.ts` | 17/19 | 89.5% |
| `src/lib/backup/backup-auth.ts` | 13/13 | 100.0% |
| `src/lib/barcode.ts` | 22/22 | 100.0% |
| `src/lib/benchmark-cap.ts` | 16/16 | 100.0% |
| `src/lib/diy-filters.ts` | 29/55 | 52.7% |
| `src/lib/diy-inflight.ts` | 15/16 | 93.8% |
| `src/lib/emission-factors.ts` | 46/48 | 95.8% |
| `src/lib/image-metadata.ts` | 36/36 | 100.0% |
| `src/lib/inflight-lock.ts` | 12/13 | 92.3% |
| `src/lib/leaderboard.ts` | 31/34 | 91.2% |
| `src/lib/local-recycling.ts` | 10/10 | 100.0% |
| `src/lib/migration-status.ts` | 11/22 | 50.0% |
| `src/lib/pagination.ts` | 12/12 | 100.0% |
| `src/lib/prompt-guard.ts` | 13/13 | 100.0% |
| `src/lib/rate-limit.ts` | 14/15 | 93.3% |
| `src/lib/recycling-guidance.ts` | 16/20 | 80.0% |
| `src/lib/seattle-recycling.ts` | 14/14 | 100.0% |
| `src/lib/verify/photo-hash.ts` | 20/20 | 100.0% |
| `src/lib/verify/server-photo-hash.ts` | 15/21 | 71.4% |
| `src/lib/verify/verify-outcome.ts` | 13/13 | 100.0% |

**Total: 375/432 functions (86.8%)** in the loaded files.
