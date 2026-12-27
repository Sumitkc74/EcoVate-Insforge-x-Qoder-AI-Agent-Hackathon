// Disposal-recommendation evaluation against independently
// labelled ground truth. No labelled set exists yet — this
// scorer refuses to run without one (never derives gold from
// the app's own rules, which would be circular).
// Usage: node eval/disposal-eval.mjs [--allow-partial] labels.jsonl predictions.jsonl
// labels:      {id, gold_recyclable: bool|null, gold_route, labeller, labelled_at}
// predictions: {id, recyclable, disposal_recommendation}
//
// Strict by default, like eval/score.mjs: duplicate label or
// prediction ids, predictions with no label, and labels with
// no prediction are REJECTED (exit 2, no score). --allow-partial
// scores an in-progress set with missing rows counted and the
// output flagged partial; duplicates/unknown ids still reject.
import { readFileSync } from "node:fs";
const allowPartial = process.argv.includes("--allow-partial");
const [labelsPath, predsPath] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!labelsPath || !predsPath) {
  console.error("usage: node eval/disposal-eval.mjs [--allow-partial] <labels.jsonl> <predictions.jsonl>");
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
}
if (duplicateIds.length) {
  problems.push(`${duplicateIds.length} duplicate prediction row(s): ${[...new Set(duplicateIds)].slice(0, 10).join(", ")}`);
}
if (unknownIds.length) {
  problems.push(`${unknownIds.length} prediction row(s) with no label: ${[...new Set(unknownIds)].slice(0, 10).join(", ")}`);
}
const missingIds = [...labelIds].filter((id) => !preds.has(id));
if (missingIds.length && !allowPartial) {
  problems.push(`${missingIds.length} label(s) missing a prediction: ${missingIds.slice(0, 10).join(", ")}${missingIds.length > 10 ? ", …" : ""}`);
}
if (problems.length) {
  console.error("REJECTED: predictions are not a complete, unambiguous benchmark file:");
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error("Fix the file (one row per label); use --allow-partial only for a set still in progress.");
  process.exit(2);
}
let n = 0, routeOk = 0, recOk = 0, falseRecyclable = 0;
for (const l of labels) {
  const p = preds.get(l.id); if (!p) continue;
  n++;
  if (p.disposal_recommendation === l.gold_route) routeOk++;
  if (p.recyclable === l.gold_recyclable) recOk++;
  if (p.recyclable === true && l.gold_recyclable === false) falseRecyclable++;
}
console.log(JSON.stringify({
  n,
  labels: labels.length,
  missing: missingIds.length,
  partial: missingIds.length > 0,
  routeExact: n ? routeOk / n : null,
  recyclableExact: n ? recOk / n : null,
  falseRecyclable,
}, null, 2));
