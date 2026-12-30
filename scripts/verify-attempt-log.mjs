#!/usr/bin/env node
// Verify a provider attempt log's hash chain.
//   node scripts/verify-attempt-log.mjs <out>.attempts.jsonl
//     [--manifest <out>.manifest.json]
// Prints {ok, attempts, head_hash, outcomes, problems}.
// Exit 0 chain intact (and matching the manifest anchor when
// given), 2 broken/unreadable/truncated. Tail truncation is
// detectable only against an external anchor: the run
// manifest's head_hash/attempts, or the pair recorded in
// eval/RESULTS.md.
import { readFileSync } from "node:fs";
import { readAttemptLog, verifyAttemptLog } from "./attempt-log.mjs";

const path = process.argv[2];
const manifestIdx = process.argv.indexOf("--manifest");
const manifestPath = manifestIdx >= 0 ? process.argv[manifestIdx + 1] : null;
if (!path) {
  console.error("usage: node scripts/verify-attempt-log.mjs <attempts.jsonl> [--manifest <manifest.json>]");
  process.exit(2);
}
let anchor = {};
if (manifestPath) {
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    anchor = {
      anchorHeadHash: manifest.attempt_log?.head_hash ?? null,
      anchorAttempts: manifest.attempt_log?.attempts ?? null,
    };
  } catch (err) {
    console.error(`REJECTED: cannot read manifest: ${err.message}`);
    process.exit(2);
  }
}
let entries;
try {
  entries = readAttemptLog(path);
} catch (err) {
  console.error(`REJECTED: ${err.message}`);
  process.exit(2);
}
const result = verifyAttemptLog(path, anchor);
const outcomes = {};
const providers = {};
for (const e of entries) {
  outcomes[e.outcome] = (outcomes[e.outcome] ?? 0) + 1;
  providers[e.provider] = (providers[e.provider] ?? 0) + 1;
}
console.log(JSON.stringify({ path, ...result, outcomes, providers }, null, 2));
process.exit(result.ok ? 0 : 2);
