// Proposed-gate checker. Requires a real metrics artifact:
//   node eval/check-thresholds.mjs <metrics.json> [--enforce]
// No file / incomplete or internally inconsistent fields =
// exit 2 (never falls back to historical numbers). --enforce
// exits 1 on gate failure; use only after owner adoption
// (docs/eval/acceptance-thresholds.md).
//
// Artifact schema (all fields required; rates are recomputed
// from counts and must agree within rounding, so a hand-typed
// rate cannot contradict its own denominator):
// {
//   "attempted": 300, "correct": 274, "exact": 0.913,
//   "valid": 291, "validRate": 0.97,
//   "providerFailures": 0, "providerFailureRate": 0,
//   "macroF1": 0.928, "trashRecall": 0.92, "latencyP95Ms": 4467,
//   "completeness": {"labelledFixtures": 300, "missing": 0,
//     "duplicateRows": 0, "unknownRows": 0},
//   "perClass": {"glass": {"support": 50, "recall": 0.98}, ...},
//   "provenance": {"provider": "gemini", "model": "...",
//     "dataset": "trashnet-heldout", "datasetIndependent": true,
//     "promptVersion": "...", "date": "2026-12-25",
//     "deployedCommit": "<40-hex>" (or null + deployedCommitNote),
//     "fixturesSha256": "<64-hex>", "predictionsSha256": "<64-hex>"}
// }
// perClass must be exactly the six TrashNet classes and its
// supports must sum to attempted (single-label coarse set).
// Missing/duplicate/unknown predictions are rejected here too,
// not just in eval/score.mjs: a partial file is never gate-scored.
import { PROPOSED_ACCEPTANCE_GATES as G, wilson95Lower } from "./thresholds.mjs";
import fs from "node:fs";

const TRASHNET_CLASSES = ["cardboard", "glass", "metal", "paper", "plastic", "trash"];
const enforce = process.argv.includes("--enforce");
const file = process.argv.slice(2).find((a) => a.endsWith(".json"));
if (!file) {
  console.error("usage: node eval/check-thresholds.mjs <metrics.json> [--enforce]");
  process.exit(2);
}
let m;
try {
  m = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (e) {
  console.error(`unreadable metrics artifact: ${e.message}`);
  process.exit(2);
}
const problems = [];
const bad = (msg) => problems.push(msg);
const isInt = (v) => Number.isInteger(v);
const isRate = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
const rateAgrees = (rate, num, den) =>
  isRate(rate) && den > 0 && Math.abs(rate - num / den) <= 0.0015;

for (const k of ["attempted", "correct", "valid", "providerFailures"]) {
  if (!isInt(m[k]) || m[k] < 0) bad(`${k} must be a non-negative integer`);
}
if (isInt(m.attempted) && m.attempted <= 0) bad("attempted must be > 0");
for (const k of ["correct", "valid", "providerFailures"]) {
  if (isInt(m[k]) && isInt(m.attempted) && m[k] > m.attempted) {
    bad(`${k} (${m[k]}) exceeds attempted (${m.attempted})`);
  }
}
if (isInt(m.correct) && isInt(m.valid) && m.correct > m.valid) {
  bad(`correct (${m.correct}) exceeds valid (${m.valid})`);
}
if (!rateAgrees(m.exact, m.correct, m.attempted)) {
  bad(`exact (${m.exact}) does not agree with correct/attempted (${m.correct}/${m.attempted})`);
}
if (!rateAgrees(m.validRate, m.valid, m.attempted)) {
  bad(`validRate (${m.validRate}) does not agree with valid/attempted (${m.valid}/${m.attempted})`);
}
if (!rateAgrees(m.providerFailureRate, m.providerFailures, m.attempted)) {
  bad(`providerFailureRate (${m.providerFailureRate}) does not agree with providerFailures/attempted`);
}
if (!isRate(m.macroF1)) bad("macroF1 must be a number in [0, 1]");
if (!isRate(m.trashRecall)) bad("trashRecall must be a number in [0, 1]");
if (typeof m.latencyP95Ms !== "number" || !Number.isFinite(m.latencyP95Ms) || m.latencyP95Ms < 0) {
  bad("latencyP95Ms must be a non-negative number");
}

// Completeness: the gate set is a complete file or nothing.
const c = m.completeness;
if (!c || typeof c !== "object") {
  bad("completeness is required {labelledFixtures, missing, duplicateRows, unknownRows}");
} else {
  for (const k of ["labelledFixtures", "missing", "duplicateRows", "unknownRows"]) {
    if (!isInt(c[k]) || c[k] < 0) bad(`completeness.${k} must be a non-negative integer`);
  }
  if (c.missing > 0) bad(`completeness.missing=${c.missing}: partial files are not gate-scored`);
  if (c.duplicateRows > 0) bad(`completeness.duplicateRows=${c.duplicateRows}: duplicate predictions rejected`);
  if (c.unknownRows > 0) bad(`completeness.unknownRows=${c.unknownRows}: unknown prediction ids rejected`);
  if (isInt(c.labelledFixtures) && isInt(m.attempted) && c.labelledFixtures !== m.attempted) {
    bad(`attempted (${m.attempted}) != labelledFixtures (${c.labelledFixtures})`);
  }
}

// Per-class: exactly the six classes, supports sum to attempted.
if (!m.perClass || typeof m.perClass !== "object" || Array.isArray(m.perClass)) {
  bad("perClass is required");
} else {
  const classes = Object.keys(m.perClass).sort();
  if (JSON.stringify(classes) !== JSON.stringify(TRASHNET_CLASSES)) {
    bad(`perClass must be exactly the six TrashNet classes (${TRASHNET_CLASSES.join(", ")}), got ${classes.join(", ")}`);
  }
  let supportSum = 0;
  for (const cls of TRASHNET_CLASSES) {
    const v = m.perClass[cls];
    if (!v || typeof v !== "object") continue;
    if (!isInt(v.support) || v.support < 0) bad(`perClass.${cls}.support must be a non-negative integer`);
    else supportSum += v.support;
    if (!isRate(v.recall)) bad(`perClass.${cls}.recall must be a number in [0, 1]`);
  }
  if (isInt(m.attempted) && supportSum !== m.attempted) {
    bad(`perClass supports sum to ${supportSum}, not attempted (${m.attempted})`);
  }
  const trash = m.perClass.trash;
  if (trash && isRate(trash.recall) && isRate(m.trashRecall) &&
      Math.abs(trash.recall - m.trashRecall) > 0.0015) {
    bad(`trashRecall (${m.trashRecall}) != perClass.trash.recall (${trash.recall})`);
  }
}

// Provenance: who/what/when, hashes pinning the exact files,
// and a deployed commit that is a real 40-hex SHA or an
// explicit null with a note (never a guessed short hash).
const p = m.provenance;
if (!p || typeof p !== "object") {
  bad("provenance is required");
} else {
  for (const k of ["provider", "model", "dataset", "promptVersion"]) {
    if (typeof p[k] !== "string" || !p[k].trim()) bad(`provenance.${k} must be a non-empty string`);
  }
  if (typeof p.datasetIndependent !== "boolean") {
    bad("provenance.datasetIndependent must be a boolean");
  }
  if (typeof p.date !== "string" || !/^\d{4}-\d{2}-\d{2}(\/\d{2})?$/.test(p.date)) {
    bad("provenance.date must be YYYY-MM-DD (or YYYY-MM-DD/DD)");
  }
  if (p.deployedCommit === null) {
    if (typeof p.deployedCommitNote !== "string" || !p.deployedCommitNote.trim()) {
      bad("provenance.deployedCommit null requires deployedCommitNote (why it was not recorded)");
    }
  } else if (typeof p.deployedCommit !== "string" || !/^[0-9a-f]{40}$/.test(p.deployedCommit)) {
    bad("provenance.deployedCommit must be a 40-hex SHA or explicit null with a note");
  }
  for (const k of ["fixturesSha256", "predictionsSha256"]) {
    if (typeof p[k] !== "string" || !/^[0-9a-f]{64}$/.test(p[k])) {
      bad(`provenance.${k} must be a 64-hex SHA-256`);
    }
  }
}
if (problems.length) {
  console.error("REJECTED: incomplete or inconsistent metrics artifact:");
  for (const problem of problems) console.error(`  - ${problem}`);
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
for (const cls of TRASHNET_CLASSES) {
  checks.push([`support:${cls}`, m.perClass[cls].support, ">=", g.minPerClass]);
  checks.push([`recall:${cls}`, m.perClass[cls].recall, ">=", g.minPerClassRecall]);
}
let fail = 0;
for (const [n, v, op, t] of checks) {
  const ok = typeof v === "number" && (op === ">=" ? v >= t : v <= t);
  if (!ok) fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${n} ${v} ${op} ${t}`);
}
console.log(`proposed gates (${G.status}): ${checks.length - fail}/${checks.length}`);
if (enforce && fail) process.exit(1);
