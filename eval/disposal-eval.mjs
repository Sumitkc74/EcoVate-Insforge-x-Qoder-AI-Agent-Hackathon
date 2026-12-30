// Disposal-recommendation evaluation against independently
// labelled ground truth. No labelled set exists yet — this
// scorer refuses to run without one (never derives gold from
// the app's own rules, which would be circular).
// Usage: node eval/disposal-eval.mjs [--allow-partial] labels.jsonl predictions.jsonl
// labels:      {id, gold_recyclable: bool|null, gold_route, labeller, labelled_at}
// predictions: {id, recyclable, disposal_recommendation}
//
// Schema (item 10): gold_route/disposal_recommendation must
// be in the route enum and gold_recyclable/recyclable exactly
// boolean|null (eval/disposal-schema.mjs); a malformed row is
// REJECTED, never scored as a miss. Partial runs report
// completed and all-expected accuracy, missing counted as
// not correct in the all-expected figure (item 9).
//
// Strict by default, like eval/score.mjs: duplicate label or
// prediction ids, predictions with no label, and labels with
// no prediction are REJECTED (exit 2, no score). --allow-partial
// scores an in-progress set with missing rows counted and the
// output flagged partial; duplicates/unknown ids still reject.
import { readFileSync } from "node:fs";
import { disposalRowProblems } from "./disposal-schema.mjs";
import { falseRecyclableMetrics } from "./disposal-metrics.mjs";
import { independentSetProblems } from "./disposal-provenance.mjs";
const allowPartial = process.argv.includes("--allow-partial");
// --require-independent: every label must carry full independent
// provenance (eval/disposal-provenance.mjs) or the file is
// REJECTED. Without it this scorer also scores oracle/proxy
// labels, which must never be described as independent.
const requireIndependent = process.argv.includes("--require-independent");
const [labelsPath, predsPath] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!labelsPath || !predsPath) {
  console.error("usage: node eval/disposal-eval.mjs [--allow-partial] [--require-independent] <labels.jsonl> <predictions.jsonl>");
  process.exit(2);
}
const read = (p) => readFileSync(p, "utf8").split("\n")
  .map((l, i) => [l, i + 1]).filter(([l]) => l.trim())
  .map(([l, line]) => {
    try { return JSON.parse(l); } catch {
      console.error(`REJECTED: ${p}:${line} is not valid JSON`);
      process.exit(2);
    }
  });
const labels = read(labelsPath);
const predRows = read(predsPath);
const problems = [];
const labelIds = new Set();
for (const l of labels) {
  if (!l || typeof l.id !== "string" || !l.id) problems.push("label row without a string id");
  else if (labelIds.has(l.id)) problems.push(`duplicate label id: ${l.id}`);
  else labelIds.add(l.id);
  if (!l?.labeller || !l?.labelled_at || !("gold_recyclable" in l) || !l?.gold_route) {
    console.error(`label ${l?.id} missing labeller/labelled_at/gold fields — independent labelling required`);
    process.exit(2);
  }
  for (const problem of disposalRowProblems(l, "gold_route", "gold_recyclable")) {
    problems.push(`label ${l.id}: ${problem}`);
  }
}
const preds = new Map();
const duplicateIds = [];
const unknownIds = [];
for (const [i, r] of predRows.entries()) {
  if (!r || typeof r.id !== "string" || !r.id) {
    problems.push(`prediction row ${i + 1} without a string id`);
    continue;
  }
  if (preds.has(r.id)) duplicateIds.push(r.id);
  else preds.set(r.id, r);
  if (!labelIds.has(r.id)) unknownIds.push(r.id);
  for (const problem of disposalRowProblems(r, "disposal_recommendation", "recyclable")) {
    problems.push(`prediction ${r.id}: ${problem}`);
  }
}
if (duplicateIds.length) {
  problems.push(`${duplicateIds.length} duplicate prediction row(s): ${[...new Set(duplicateIds)].slice(0, 10).join(", ")}`);
}
if (unknownIds.length) {
  problems.push(`${unknownIds.length} prediction row(s) with no label: ${[...new Set(unknownIds)].slice(0, 10).join(", ")}`);
}
if (requireIndependent) problems.push(...independentSetProblems(labels));
const missingIds = [...labelIds].filter((id) => !preds.has(id));
if (missingIds.length && !allowPartial) {
  problems.push(`${missingIds.length} label(s) missing a prediction: ${missingIds.slice(0, 10).join(", ")}${missingIds.length > 10 ? ", …" : ""}`);
}
if (problems.length) {
  console.error("REJECTED: predictions are not a complete, unambiguous benchmark file:");
  for (const problem of problems.slice(0, 20)) console.error(`  - ${problem}`);
  if (problems.length > 20) console.error(`  - … and ${problems.length - 20} more problem(s)`);
  console.error("Fix the file (one row per label); use --allow-partial only for a set still in progress.");
  process.exit(2);
}
let n = 0, routeOk = 0, recOk = 0, falseRecyclable = 0;
let goldNonRecyclableCompleted = 0;
const goldNonRecyclableExpected =
  labels.filter((l) => l.gold_recyclable === false).length;
// Per-route support/recall and gold->predicted confusion, so
// compost vs general_waste vs retail_drop_off errors are
// visible separately instead of hiding in one exact figure.
const perRoute = {};
const confusion = {};
for (const l of labels) {
  const p = preds.get(l.id); if (!p) continue;
  n++;
  if (p.disposal_recommendation === l.gold_route) routeOk++;
  if (p.recyclable === l.gold_recyclable) recOk++;
  if (l.gold_recyclable === false) goldNonRecyclableCompleted++;
  if (p.recyclable === true && l.gold_recyclable === false) falseRecyclable++;
  perRoute[l.gold_route] ??= { support: 0, correct: 0 };
  perRoute[l.gold_route].support++;
  if (p.disposal_recommendation === l.gold_route) perRoute[l.gold_route].correct++;
  if (p.disposal_recommendation !== l.gold_route) {
    const key = `${l.gold_route}->${p.disposal_recommendation}`;
    confusion[key] = (confusion[key] ?? 0) + 1;
  }
}
for (const r of Object.values(perRoute)) {
  r.recall = r.support ? r.correct / r.support : null;
}
console.log(JSON.stringify({
  n,
  // Completed vs all-expected: missing rows count as not
  // correct in the all-expected figures.
  completed: n,
  expected: labels.length,
  labels: labels.length,
  missing: missingIds.length,
  partial: missingIds.length > 0,
  routeExact: n ? routeOk / n : null,
  routeExactAllExpected: labels.length ? routeOk / labels.length : null,
  recyclableExact: n ? recOk / n : null,
  recyclableExactAllExpected: labels.length ? recOk / labels.length : null,
  // Count plus BOTH denominators (all items; gold
  // non-recyclable items) — see eval/disposal-metrics.mjs.
  ...falseRecyclableMetrics({
    falseRecyclable, completed: n, expected: labels.length,
    goldNonRecyclableCompleted, goldNonRecyclableExpected,
  }),
  perRoute,
  confusion,
}, null, 2));
