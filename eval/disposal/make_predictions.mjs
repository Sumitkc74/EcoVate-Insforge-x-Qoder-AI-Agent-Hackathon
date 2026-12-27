// Oracle predictions from the PRODUCTION disposal logic
// (src/lib/disposal.ts), fed each row's stated item,
// physical_material, contamination and jurisdiction. This
// isolates disposal routing from vision errors; it is NOT a
// model/vision prediction and NOT gold. Because the production
// rules now encode the same sourced municipal guides the gold
// was derived from, a perfect score here is a consistency /
// regression check, not independent accuracy.
// Run: npx tsx eval/disposal/make_predictions.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { assessDisposal } from "../../src/lib/disposal.ts";
const here = new URL('.', import.meta.url).pathname;
const labels = readFileSync(here + 'labels.jsonl', 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const preds = labels.map(l => {
  const p = assessDisposal(l.physical_material, l.contamination,
    { item: l.item, jurisdiction: l.jurisdiction });
  return { id: l.id, recyclable: p.recyclable, disposal_recommendation: p.disposal_recommendation };
});
writeFileSync(here + 'predictions-assessdisposal-oracle.jsonl',
  preds.map(p => JSON.stringify(p)).join('\n') + '\n');
console.log(`wrote ${preds.length} predictions`);
