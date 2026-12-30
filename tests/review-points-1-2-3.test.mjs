// Review points 1 (scan dedupe disposal/condition), 2
// (leaderboard opt-out normalized email, DB level) and
// 3/16-code (material-aware weight type x material x size).
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const near = (a, b) => Math.abs(a - b) < 1e-9;

// --- 1: dedupe decision -------------------------------------
const { decideScanDedupe } = await import('../src/lib/scan-dedupe.ts');
const stored = {
  product_name: 'Cereal box', materials: ['cardboard'],
  material_condition: 'clean', disposal_recommendation: 'recycle',
  recyclability_score: 95,
};
const same = decideScanDedupe(stored, 'box', {
  productName: '', packagingType: '', materials: [], materialCondition: null,
});
assert.equal(same.invalidate, false);
assert.equal(same.conditionChanged, false);
assert.equal(same.materialCondition, 'clean');
assert.equal(same.disposal.disposal_recommendation, 'recycle');
assert.equal(same.recyclabilityScore, 95);

// Condition change: no invalidation, disposal recalculated.
// The material score is independent of condition/disposal:
// contaminated cardboard keeps its cardboard score (95), it is
// NOT zeroed because the route here is not recycling.
const dirty = decideScanDedupe(stored, 'box', {
  productName: '', packagingType: '', materials: [],
  materialCondition: 'contaminated',
});
assert.equal(dirty.invalidate, false);
assert.equal(dirty.conditionChanged, true);
assert.equal(dirty.materialCondition, 'contaminated');
assert.equal(dirty.disposal.disposal_recommendation, 'check_local_rules');
assert.equal(dirty.disposal.recyclable, false);
assert.equal(dirty.recyclabilityScore, 95);
assert.equal(dirty.scoreStale, false);
// Same with a recomputed research score supplied.
assert.equal(decideScanDedupe(stored, 'box', {
  productName: '', packagingType: '', materials: [],
  materialCondition: 'contaminated',
}, 95).recyclabilityScore, 95);

// Legacy row zeroed by the old disposal override, no recomputed
// score: the suspect 0 is flagged stale and served as unknown
// (null), never as the material score — whatever the condition.
const cleaned = decideScanDedupe(
  { ...stored, material_condition: 'contaminated', recyclability_score: 0 },
  'box',
  { productName: '', packagingType: '', materials: [], materialCondition: 'clean' },
);
assert.equal(cleaned.disposal.disposal_recommendation, 'recycle');
assert.equal(cleaned.recyclabilityScore, null);
assert.equal(cleaned.scoreStale, true);
// No disposal-based score override anywhere in the scan paths.
for (const f of ['src/lib/agents/coordinator-agent.ts', 'src/lib/scan-dedupe.ts',
  'src/app/api/scan/route.ts', 'src/app/api/scan/retry/route.ts',
  'src/app/api/scan-corrections/route.ts', 'src/lib/results-scan.ts']) {
  assert.doesNotMatch(read(f), /recyclable === false[^\n]*recyclability_?[Ss]core\s*=\s*0|recyclability_?[Ss]core[^\n]*\?\s*0\s*:/,
    `${f} must not zero the material score from disposal`);
}
// Stored-scan mapping prefers the recomputed material score
// over a legacy disposal-zeroed stored score.
const { scanResultFromStored } = await import('../src/lib/results-scan.ts');
assert.equal(scanResultFromStored({
  scan: { product_name: 'Box', materials: ['cardboard'], recyclability_score: 0, material_condition: 'contaminated' },
  packagingType: 'box', diyIdeas: [],
  research: { recyclability_score: 95, material_breakdown: [{ material: 'cardboard', percentage: 100 }] },
}).recyclability_score, 95);

// Missing stored disposal (pre-0016 row) is recalculated, not dropped.
const legacy = decideScanDedupe(
  { product_name: 'Jar', materials: ['glass'], recyclability_score: 95 },
  'jar',
  { productName: '', packagingType: '', materials: [], materialCondition: 'clean' },
);
assert.equal(legacy.disposal.disposal_recommendation, 'recycle');
assert.equal(legacy.conditionChanged, true);

// Product/packaging/materials changes still invalidate.
for (const sub of [
  { productName: 'Other', packagingType: '', materials: [], materialCondition: null },
  { productName: '', packagingType: 'bag', materials: [], materialCondition: null },
  { productName: '', packagingType: '', materials: ['paper'], materialCondition: null },
]) {
  assert.equal(decideScanDedupe(stored, 'box', sub).invalidate, true);
}
// Route wiring: disposal fields selected + returned, update persisted.
const scanRoute = read('src/app/api/scan/route.ts');
assert.match(scanRoute, /'material_condition',\s*'disposal_recommendation', 'packaging_size_band', 'disposal_input',\s*'corrected_weight_kg', 'corrected_material_breakdown'/);
assert.match(scanRoute, /disposal: decision\.disposal/);
assert.match(scanRoute, /decision\.conditionChanged \|\| sizeChanged/);

// --- 2: normalized-email opt-out ----------------------------
const { normalizeEmail, optedOutRpcArgs, filterOptedOut } =
  await import('../src/lib/leaderboard.ts');
assert.equal(normalizeEmail(' Foo@Example.COM '), 'foo@example.com');
assert.equal(normalizeEmail('   '), '');
assert.equal(normalizeEmail(null), '');
assert.deepEqual(
  optedOutRpcArgs(['a', 'a', ''], [' Foo@x.com ', 'foo@x.com', 'a_b%c@x.com', '']),
  { p_ids: ['a'], p_emails: ['foo@x.com', 'a_b%c@x.com'] },
);
// Wildcard/case/space variants match by normalized email.
const board = [
  { id: '1', email: 'Foo@Example.com' },
  { id: '2', email: 'a_b%c@example.com' },
  { id: '3', email: 'keep@example.com' },
  { id: '4', email: null },
];
assert.deepEqual(
  filterOptedOut(board, [
    { id: '9', email: ' foo@example.COM ' },
    { id: '8', email: 'A_B%C@example.com' },
    { id: '4', email: null },
  ]).map((u) => u.id),
  ['3'],
);
const lbRoute = read('src/app/api/leaderboard/route.ts');
assert.match(lbRoute, /rpc\('leaderboard_opted_out', args\)/);
assert.match(lbRoute, /0017_normalized_email_opt_out/);
assert.match(lbRoute, /filterOptedOut\(rankedUsers, optedOut\)/);
const mig = read('supabase/migrations/0017_normalized_email_opt_out.sql');
assert.match(mig, /email_normalized TEXT\s+GENERATED ALWAYS AS \(NULLIF\(LOWER\(BTRIM\(email\)\), ''\)\) STORED/);
assert.match(mig, /CREATE OR REPLACE FUNCTION public\.leaderboard_opted_out\(\s+p_ids uuid\[\],\s+p_emails text\[\]/);
assert.match(mig, /u\.email_normalized = ANY/);
assert.match(mig, /GRANT EXECUTE ON FUNCTION public\.leaderboard_opted_out\(uuid\[\], text\[\]\) TO service_role/);
assert.match(mig, /packaging_size_band IN \('small', 'standard', 'large'\)/);
assert.match(read('src/lib/migration-status.ts'), /leaderboard_opted_out/);

// --- 3: material-aware weight -------------------------------
const {
  estimatePackagingWeight, assumedWeightKg, parsePackagingSizeBand,
  diyPointsForScan, recyclingPotentialForScan, estimateProductionCo2e,
  formatWeightEstimate,
} = await import('../src/lib/emission-factors.ts');

// Material dominates type (published examples, not measured).
const pet = estimatePackagingWeight('bottle', ['PET plastic']);
assert.ok(near(pet.centralKg, 0.0145) && pet.source === 'published_range');
assert.match(pet.basis, /not measured/);
const glassBottle = estimatePackagingWeight('bottle', ['glass']);
assert.ok(near(glassBottle.lowKg, 0.25) && near(glassBottle.highKg, 0.32));
assert.ok(glassBottle.centralKg > pet.centralKg * 10);
assert.ok(near(estimatePackagingWeight('can', ['aluminum']).centralKg, 0.013));
assert.ok(near(estimatePackagingWeight('can', ['steel']).centralKg, 0.05));
assert.ok(near(estimatePackagingWeight('bag', ['HDPE plastic']).centralKg, 0.00812));
assert.ok(near(estimatePackagingWeight('bag', ['paper']).centralKg, 0.0552));
assert.ok(near(estimatePackagingWeight('container', ['mixed plastic']).centralKg, 0.01));
assert.ok(near(estimatePackagingWeight('carton', ['tetra pak']).centralKg, 0.035));
assert.ok(near(estimatePackagingWeight('wrapper', ['mixed plastic']).centralKg, 0.0125));

// Size bands with published examples.
assert.ok(near(estimatePackagingWeight('box', ['cardboard'], 'small').centralKg, 0.086));
assert.ok(near(estimatePackagingWeight('box', ['cardboard'], 'large').centralKg, 0.445));
assert.ok(near(estimatePackagingWeight('jar', ['glass'], 'small').centralKg, 0.115));
// Unknown size: standard central, range spans published sizes.
const boxUnknown = estimatePackagingWeight('box', ['cardboard']);
assert.ok(near(boxUnknown.centralKg, 0.1));
assert.ok(near(boxUnknown.lowKg, 0.064) && near(boxUnknown.highKg, 0.49));
// Size scaling without a published example is disclosed.
const bigPet = estimatePackagingWeight('bottle', ['PET plastic'], 'large');
assert.ok(near(bigPet.centralKg, 0.0145 * 1.8));
assert.match(bigPet.basis, /size adjustment is an assumption/);
// No published example: assumed fallback, wide range, labelled.
const fallback = estimatePackagingWeight('jar', ['PET plastic']);
assert.equal(fallback.source, 'assumed_type');
assert.ok(near(fallback.centralKg, 0.08));
assert.ok(fallback.highKg / fallback.lowKg > 6);
assert.equal(estimatePackagingWeight(null, ['glass']), null);
assert.equal(parsePackagingSizeBand('large'), 'large');
assert.equal(parsePackagingSizeBand('huge'), 'unknown');
assert.ok(near(assumedWeightKg('bottle', ['glass']), 0.285));
assert.ok(near(assumedWeightKg('bottle'), 0.05)); // type-only legacy
assert.match(formatWeightEstimate(pet), /about 15 g \(roughly 10–22 g\)/);
// Every estimate is ordered low <= central <= high.
for (const type of ['bottle', 'box', 'bag', 'jar', 'can', 'wrapper', 'container', 'carton']) {
  for (const mat of ['PET plastic', 'glass', 'aluminum', 'steel', 'paper', 'cardboard', 'mixed plastic', 'unknown']) {
    for (const size of ['small', 'standard', 'large', 'unknown']) {
      const w = estimatePackagingWeight(type, [mat], size);
      assert.ok(w.lowKg <= w.centralKg && w.centralKg <= w.highKg, `${type}/${mat}/${size}`);
    }
  }
}

// Points/CO2e use the material-aware central; range widens CO2e.
assert.equal(diyPointsForScan(['PET plastic'], 'bottle').points, 11);
assert.equal(diyPointsForScan(['glass'], 'bottle').points, 14); // 0.285 x 0.5 x 1.4
assert.equal(diyPointsForScan(['cardboard'], 'box', null, 'large').points, 15);
const corrected = diyPointsForScan(['PET plastic'], 'bottle', {
  weightKg: 0.05, breakdown: [{ material: 'PET plastic', percentage: 100 }],
});
assert.equal(corrected.points, 11); // correction shown, points capped at assumed high (review 24)
assert.equal(corrected.weight, null);
const rec = recyclingPotentialForScan(['cardboard'], 'box');
assert.ok(rec.high > rec.central * 3, 'unknown-size box range widens CO2e');
const prod = estimateProductionCo2e(
  [{ material: 'cardboard', percentage: 100 }], 0.1,
  { low: 0.064, central: 0.1, high: 0.49 },
);
assert.ok(near(prod.central, 0.12) && prod.high > 0.5 && prod.low < 0.12);

// Research agent + UI wiring.
const research = read('src/lib/agents/research-agent.ts');
assert.match(research, /estimatePackagingWeight\(packagingType, detectedMaterials, sizeBand\)/);
assert.match(read('src/app/scan/page.tsx'), /packaging_size: packagingSize/);
assert.match(read('src/app/results/page.tsx'), /formatWeightEstimate\(scanData\.weight_estimate\)/);
assert.match(read('src/app/api/verify/route.ts'), /packaging_size_band/);

console.log('review-points-1-2-3: all passed');
