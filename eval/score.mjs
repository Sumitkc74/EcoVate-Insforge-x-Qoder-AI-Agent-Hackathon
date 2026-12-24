import { readFileSync } from 'node:fs';
const [fixturesPath, predictionsPath] = process.argv.slice(2);
if (!fixturesPath || !predictionsPath) { console.error('usage: node eval/score.mjs fixtures.jsonl predictions.jsonl'); process.exit(2); }
const rows = (p) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const fixtures = rows(fixturesPath);
const preds = new Map(rows(predictionsPath).map((r) => [r.id, r]));
let labelled = 0, skipped = 0, packagingCorrect = 0, materialExact = 0;
const confusion = {};
for (const f of fixtures) {
  if (f.needs_labelling || !f.label?.packaging_type) { skipped++; continue; }
  const p = preds.get(f.id); if (!p) { skipped++; continue; }
  labelled++;
  const gold = String(f.label.packaging_type).toLowerCase();
  const got = String(p.packaging_type || '').toLowerCase();
  if (gold === got) packagingCorrect++;
  confusion[`${gold} -> ${got}`] = (confusion[`${gold} -> ${got}`] || 0) + 1;
  const gm = [...(f.label.materials || [])].map((s) => s.toLowerCase()).sort().join('|');
  const pm = [...(p.materials || [])].map((s) => s.toLowerCase()).sort().join('|');
  if (gm === pm) materialExact++;
}
console.log(JSON.stringify({ labelled, skipped_needs_labelling_or_prediction: skipped,
  packaging_accuracy: labelled ? packagingCorrect / labelled : null,
  materials_exact_match: labelled ? materialExact / labelled : null, confusion }, null, 2));
