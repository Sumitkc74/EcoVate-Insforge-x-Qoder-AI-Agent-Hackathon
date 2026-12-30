#!/usr/bin/env node
// Verify a provider attempt log's hash chain.
//   node scripts/verify-attempt-log.mjs <out>.attempts.jsonl
// Prints {ok, attempts, head_hash, outcomes, problems}.
// Exit 0 chain intact, 2 broken/unreadable. Tail truncation is
// detectable only by comparing head_hash/attempts with the
// anchor recorded in eval/RESULTS.md or the run manifest.
import { readAttemptLog, verifyAttemptEntries } from "./attempt-log.mjs";

const path = process.argv[2];
if (!path) {
  console.error("usage: node scripts/verify-attempt-log.mjs <attempts.jsonl>");
  process.exit(2);
}
let entries;
try {
  entries = readAttemptLog(path);
} catch (err) {
  console.error(`REJECTED: ${err.message}`);
  process.exit(2);
}
const result = verifyAttemptEntries(entries);
const outcomes = {};
const providers = {};
for (const e of entries) {
  outcomes[e.outcome] = (outcomes[e.outcome] ?? 0) + 1;
  providers[e.provider] = (providers[e.provider] ?? 0) + 1;
}
console.log(JSON.stringify({ path, ...result, outcomes, providers }, null, 2));
process.exit(result.ok ? 0 : 2);
