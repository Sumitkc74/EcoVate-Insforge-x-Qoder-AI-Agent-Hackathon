// Jurisdiction-aware, item-level disposal routing (P0).
// Gold rows: eval/disposal/labels.jsonl (rule-derived from the
// official Seattle/Bellevue/Portland/King County guides). The
// oracle run below is a consistency/regression check that the
// production logic encodes those sourced rules when item +
// jurisdiction are known — not independent accuracy, and not a
// vision score.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
const { assessDisposal, disposalJurisdictionForPlace } = await import('../src/lib/disposal.ts');
const route = (material, condition, context) =>
  assessDisposal(material, condition, context).disposal_recommendation;

// --- Oracle: all 117 sourced cases, item + jurisdiction given ---
const labels = readFileSync(new URL('../eval/disposal/labels.jsonl', import.meta.url), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));
assert.equal(labels.length, 117);
let routeOk = 0, recOk = 0, falseRecyclable = 0;
for (const row of labels) {
  const pred = assessDisposal(row.physical_material, row.contamination,
    { item: row.item, jurisdiction: row.jurisdiction });
  if (pred.disposal_recommendation === row.gold_route) routeOk++;
  if (pred.recyclable === row.gold_recyclable) recOk++;
  if (pred.recyclable === true && row.gold_recyclable === false) falseRecyclable++;
}
assert.equal(routeOk, 117, `oracle route exact ${routeOk}/117`);
assert.equal(recOk, 117, `oracle recyclable exact ${recOk}/117`);
assert.equal(falseRecyclable, 0);

// --- Same item, different jurisdiction, different route ---
assert.equal(route('cardboard', 'contaminated', { item: 'empty pizza delivery box, grease on cardboard, no food left', jurisdiction: 'portland' }), 'recycle');
assert.equal(route('cardboard', 'contaminated', { item: 'pizza box, food-soiled', jurisdiction: 'seattle' }), 'compost_or_general_waste');
assert.equal(route('plastic film', 'clean', { item: 'plastic bag, clean', jurisdiction: 'seattle' }), 'general_waste');
assert.equal(route('plastic film', 'clean', { item: 'plastic bag, clean', jurisdiction: 'king-county' }), 'specialist_collection');
assert.equal(route('poly-coated paper', 'clean', { item: 'empty paper coffee cup', jurisdiction: 'bellevue' }), 'recycle');
assert.equal(route('poly-coated paper', 'clean', { item: 'empty paper coffee cup', jurisdiction: 'seattle' }), 'check_local_rules');
assert.equal(route('steel', 'clean', { item: 'aerosol can, totally empty', jurisdiction: 'portland' }), 'recycle');
assert.equal(assessDisposal('steel', 'clean', { item: 'aerosol can, completely emptied', jurisdiction: 'king-county' }).recyclable, null);

// --- Hazardous / specialist detection, any jurisdiction ---
for (const [material, item] of [
  ['battery', 'household batteries'],
  ['fluorescent bulb', 'fluorescent light bulb'],
  ['electronics', 'television, end of life'],
  ['chemicals', 'household cleaners/chemicals'],
  ['sharps', 'medical sharps in hard rigid container'],
  [null, 'small propane canister'],
]) {
  assert.equal(route(material, 'clean', { item }), 'specialist_collection', item);
  assert.equal(route(material, null, { item, place: 'Seattle' }), 'specialist_collection', item);
}
assert.equal(route('steel', 'clean', { item: 'aerosol can' }), 'specialist_collection');

// --- Separate compost / general / specialist routes ---
assert.equal(route('paper', 'contaminated', { item: 'napkin, food-soiled', jurisdiction: 'seattle' }), 'compost_or_general_waste');
assert.equal(route('polystyrene foam', 'clean', { item: 'foam tray', jurisdiction: 'seattle' }), 'general_waste');
assert.equal(route('plastic', 'contaminated', { item: 'dirty plastic food container, food residue inside', jurisdiction: 'seattle' }), 'general_waste');
assert.equal(route('plastic', 'contaminated', { item: 'plastic tub with food residue, not rinsed', jurisdiction: 'bellevue' }), 'check_local_rules');

// --- Fail-safe: uncertain/unsupported never recycles ---
for (const [material, condition, context] of [
  ['glass', 'clean', {}],                       // no item form
  ['plastic', 'clean', {}],
  ['paper', 'clean', {}],
  ['cardboard', 'clean', {}],
  ['glass', 'unknown', { item: 'glass bottle' }],
  ['glass', null, { item: 'glass bottle' }],
  ['plastic', 'clean', { item: 'plastic container' }],   // generic form, no jurisdiction
  ['plastic', 'clean', { item: 'plastic bag' }],
  ['ceramic', 'clean', { item: 'ceramic mug' }],
  ['bioplastic', 'clean', { item: 'compostable packaging' }],
  ['mixed plastic', 'clean', {}],
  [null, 'clean', { item: 'mystery object' }],
]) {
  const pred = assessDisposal(material, condition, context);
  assert.notEqual(pred.disposal_recommendation, 'recycle', JSON.stringify([material, condition, context]));
  assert.notEqual(pred.recyclable, true, JSON.stringify([material, condition, context]));
}
// Positively identified clean forms still recycle jurisdiction-blind.
assert.equal(route('glass', 'clean', { item: 'glass jar', packagingType: 'jar' }), 'recycle');
assert.equal(route('cardboard', 'clean', { item: 'Cereal box', packagingType: 'box' }), 'recycle');
assert.equal(route('aluminum', 'clean', { packagingType: 'can' }), 'recycle');
assert.equal(route('plastic', 'clean', { packagingType: 'bottle' }), 'recycle');
assert.equal(route('plastic', 'clean', { packagingType: 'bag' }), 'check_local_rules');
assert.equal(route('plastic', 'clean', { packagingType: 'wrapper' }), 'check_local_rules');

// --- Place resolution through the municipal registry ---
assert.equal(disposalJurisdictionForPlace('Seattle'), 'seattle');
assert.equal(disposalJurisdictionForPlace('98101'), 'seattle');
assert.equal(disposalJurisdictionForPlace('Bellevue, King County'), 'bellevue');
assert.equal(disposalJurisdictionForPlace('King County'), 'king-county');
assert.equal(disposalJurisdictionForPlace('Portland, OR'), 'portland');
assert.equal(disposalJurisdictionForPlace('Portland, Maine'), null);
assert.equal(disposalJurisdictionForPlace('Bellevue, Nebraska'), null);
assert.equal(disposalJurisdictionForPlace('Austin, TX'), null);
assert.equal(route('plastic film', 'clean', { item: 'plastic bag', place: 'King County' }), 'specialist_collection');

// --- Production wiring: callers pass item/packaging; the
// results page passes the browser-only place ---
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
assert.match(read('src/lib/agents/coordinator-agent.ts'), /item: partialData\.product_name, packagingType: partialData\.packaging_type/);
assert.match(read('src/lib/results-scan.ts'), /item: scan\.product_name, packagingType: result\.packagingType/);
assert.match(read('src/lib/scan-dedupe.ts'), /packagingType: storedPackagingType/);
assert.match(read('src/app/results/page.tsx'), /place: recycleCity/);
assert.match(read('src/app/results/page.tsx'), /effectiveDisposal/);

console.log('disposal: all passed (oracle 117/117 route, 117/117 recyclable, 0 false-recyclable)');
