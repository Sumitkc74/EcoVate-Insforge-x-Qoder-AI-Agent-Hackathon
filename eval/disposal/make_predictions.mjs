// Oracle-material predictions: EcoVate assessDisposal logic copied
// verbatim in behaviour from src/lib/disposal.ts (review24 worktree,
// read 2026-12-27), fed each row's stated physical_material +
// contamination. This isolates disposal logic from vision errors;
// it is NOT a model/vision prediction and NOT gold.
import { readFileSync, writeFileSync } from "node:fs";
function assessDisposal(material, condition) {
  const physical = material && material !== 'unknown' ? material : null;
  if (!physical) return { recyclable: null, disposal_recommendation: 'unknown' };
  if (physical === 'trash') return { recyclable: false, disposal_recommendation: 'general_waste' };
  const fibrous = /cardboard|paper/i.test(physical);
  if (condition === 'contaminated' && fibrous) return { recyclable: false, disposal_recommendation: 'compost_or_general_waste' };
  if (condition === 'mixed_materials') return { recyclable: false, disposal_recommendation: 'check_local_rules' };
  if (/mixed plastic/i.test(physical)) return { recyclable: null, disposal_recommendation: 'check_local_rules' };
  if (condition === 'contaminated' || condition === 'unknown' || condition === null) return { recyclable: null, disposal_recommendation: 'check_local_rules' };
  return { recyclable: true, disposal_recommendation: 'recycle' };
}
const here = new URL('.', import.meta.url).pathname;
const labels = readFileSync(here + 'labels.jsonl', 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const preds = labels.map(l => ({ id: l.id, ...assessDisposal(l.physical_material, l.contamination) }));
writeFileSync(here + 'predictions-assessdisposal-oracle.jsonl',
  preds.map(p => JSON.stringify(p)).join('\n') + '\n');
console.log(`wrote ${preds.length} predictions`);
