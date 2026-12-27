// Disposal-recommendation evaluation against independently
// labelled ground truth. No labelled set exists yet — this
// scorer refuses to run without one (never derives gold from
// the app's own rules, which would be circular).
// Usage: node eval/disposal-eval.mjs labels.jsonl predictions.jsonl
// labels:      {id, gold_recyclable: bool|null, gold_route, labeller, labelled_at}
// predictions: {id, recyclable, disposal_recommendation}
import { readFileSync } from "node:fs";
const [labelsPath, predsPath] = process.argv.slice(2);
if (!labelsPath || !predsPath) {
  console.error("usage: node eval/disposal-eval.mjs <labels.jsonl> <predictions.jsonl>");
  process.exit(2);
}
const read = (p) => readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const labels = read(labelsPath), preds = new Map(read(predsPath).map((r) => [r.id, r]));
let n = 0, routeOk = 0, recOk = 0, falseRecyclable = 0;
for (const l of labels) {
  if (!l.labeller || !l.labelled_at || !("gold_recyclable" in l) || !l.gold_route) {
    console.error(`label ${l.id} missing labeller/labelled_at/gold fields — independent labelling required`);
    process.exit(2);
  }
  const p = preds.get(l.id); if (!p) continue;
  n++;
  if (p.disposal_recommendation === l.gold_route) routeOk++;
  if (p.recyclable === l.gold_recyclable) recOk++;
  if (p.recyclable === true && l.gold_recyclable === false) falseRecyclable++;
}
console.log(JSON.stringify({ n, routeExact: n ? routeOk / n : null,
  recyclableExact: n ? recOk / n : null, falseRecyclable }, null, 2));
