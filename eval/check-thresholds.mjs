// Proposed-gate checker. Requires a real metrics artifact:
//   node eval/check-thresholds.mjs <metrics.json> [--enforce]
// No file / incomplete fields = exit 2 (never falls back to
// historical numbers). --enforce exits 1 on gate failure; use
// only after owner adoption (docs/eval/acceptance-thresholds.md).
import { PROPOSED_ACCEPTANCE_GATES as G, wilson95Lower } from "./thresholds.mjs";
import fs from "node:fs";

const enforce = process.argv.includes("--enforce");
const file = process.argv.find((a) => a.endsWith(".json"));
if (!file) {
  console.error("usage: node eval/check-thresholds.mjs <metrics.json> [--enforce]");
  process.exit(2);
}
const m = JSON.parse(fs.readFileSync(file, "utf8"));
const required = ["attempted", "correct", "exact", "macroF1", "validRate",
  "trashRecall", "perClass", "providerFailureRate", "latencyP95Ms", "provenance"];
const missing = required.filter((k) => m[k] === undefined || m[k] === null);
if (m.provenance) {
  for (const k of ["model", "dataset", "datasetIndependent", "deployedCommit"]) {
    if (m.provenance[k] === undefined) missing.push(`provenance.${k}`);
  }
}
if (missing.length) {
  console.error(`incomplete metrics artifact, missing: ${missing.join(", ")}`);
  process.exit(2);
}
const g = G.trashnetHeldout;
const checks = [
  ["attempted", m.attempted, ">=", g.minAttempted],
  ["exact", m.exact, ">=", g.minExactAttempted],
  ["wilsonLower", wilson95Lower(m.correct, m.attempted), ">=", g.minExactAttemptedWilson95Lower],
  ["macroF1", m.macroF1, ">=", g.minMacroF1],
  ["validRate", m.validRate, ">=", g.minValidRate],
  ["trashRecall", m.trashRecall, ">=", g.minTrashRecall],
  ["providerFailureRate", m.providerFailureRate, "<=", g.maxProviderFailureRateFinalFile],
  ["latencyP95Ms", m.latencyP95Ms, "<=", g.maxValidLatencyP95Ms],
  ["datasetIndependent", m.provenance.datasetIndependent === true ? 1 : 0, ">=", 1],
];
for (const [cls, v] of Object.entries(m.perClass)) {
  checks.push([`support:${cls}`, v.support, ">=", g.minPerClass]);
  checks.push([`recall:${cls}`, v.recall, ">=", g.minPerClassRecall]);
}
let fail = 0;
for (const [n, v, op, t] of checks) {
  const ok = typeof v === "number" && (op === ">=" ? v >= t : v <= t);
  if (!ok) fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${n} ${v} ${op} ${t}`);
}
console.log(`proposed gates (${G.status}): ${checks.length - fail}/${checks.length}`);
if (enforce && fail) process.exit(1);
