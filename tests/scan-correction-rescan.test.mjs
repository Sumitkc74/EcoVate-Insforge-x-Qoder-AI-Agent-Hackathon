// Scan -> correction -> re-scan (dedupe) + unified metrics:
// preview, saved correction, and DIY reward price one basis
// through environmentalImpactMetrics, and a deduped re-scan
// preserves the user-corrected weight/material shares.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const near = (a, b) => Math.abs(a - b) < 1e-9;

const { validateScanCorrection, correctionFromScanRow, correctionImpact } =
  await import('../src/lib/scan-corrections.ts');
const { decideScanDedupe } = await import('../src/lib/scan-dedupe.ts');
const { runResearchAgent } = await import('../src/lib/agents/research-agent.ts');
const { environmentalImpactMetrics, diyPointsForScan, diyPointsForFactorSaving } =
  await import('../src/lib/emission-factors.ts');

// --- 1. Correction survives a deduped re-scan -----------------
const materials = ['glass', 'PET plastic'];
const validation = validateScanCorrection(
  { weightGrams: 400, shares: [
    { material: 'glass', percentage: 25 },
    { material: 'PET plastic', percentage: 75 },
  ] },
  materials,
);
assert.ok(validation.ok);
const basis = validation.basis;
// The stored row after saving the correction.
const stored = {
  product_name: 'Jar', materials, material_condition: 'clean',
  recyclability_score: 90, carbon_footprint: 0.9,
  corrected_weight_kg: basis.weightKg,
  corrected_material_breakdown: basis.breakdown,
};
const submitted = { productName: '', packagingType: '', materials: [], materialCondition: null };
const rescan = decideScanDedupe(stored, 'jar', submitted);
assert.equal(rescan.invalidate, false);
assert.deepEqual(rescan.corrected, basis, 'dedupe preserves corrected weight/shares');
// A condition change on the re-scan still preserves it.
const dirtyRescan = decideScanDedupe(stored, 'jar', { ...submitted, materialCondition: 'contaminated' });
assert.equal(dirtyRescan.conditionChanged, true);
assert.deepEqual(dirtyRescan.corrected, basis);
// Research priced on the dedupe decision's basis = corrected
// figures, not the assumed jar weight / dominant split.
const { result: research } = await runResearchAgent(materials, 'jar', {
  corrected: rescan.corrected, sizeBand: 'unknown',
});
assert.equal(research.estimated_weight_kg, 0.4);
assert.equal(research.weight_estimate, null);
assert.equal(research.material_breakdown_basis, 'user_corrected');
assert.deepEqual(
  research.material_breakdown.map(({ material, percentage }) => ({ material, percentage })),
  basis.breakdown,
);
const context = { materials, packagingType: 'jar', sizeBand: 'unknown' };
const impact = correctionImpact(basis, context);
assert.ok(near(research.carbon_footprint_kg, impact.carbonFootprintKg),
  'deduped footprint = saved-correction footprint');
// No correction stored -> dedupe basis is null (assumed figures).
assert.equal(decideScanDedupe(
  { product_name: 'Jar', materials }, 'jar', submitted,
).corrected, null);
// Invalid stored correction is not resurrected.
assert.equal(decideScanDedupe(
  { ...stored, corrected_weight_kg: 99 }, 'jar', submitted,
).corrected, null);

// --- 2. Preview = saved = reward ------------------------------
// Share change at the same weight must move the footprint:
// the old preview scaled by weight ratio only (no change here).
const glassHeavy = correctionImpact(
  { weightKg: 0.2, breakdown: [
    { material: 'glass', percentage: 90 }, { material: 'PET plastic', percentage: 10 }] },
  context,
);
const petHeavy = correctionImpact(
  { weightKg: 0.2, breakdown: [
    { material: 'glass', percentage: 10 }, { material: 'PET plastic', percentage: 90 }] },
  context,
);
assert.notEqual(glassHeavy.carbonFootprintKg, petHeavy.carbonFootprintKg,
  'share change moves preview footprint');
assert.ok(Math.abs(glassHeavy.production.central - glassHeavy.carbonFootprintKg) < 5e-4,
  'production range central = stored footprint (rounding aside)');
// Heavy unverified correction: preview/saved points carry the
// reward cap, identical to the award calculation.
const heavy = { weightKg: 5, breakdown: [{ material: 'aluminium', percentage: 100 }] };
const heavyImpact = correctionImpact(heavy, {
  materials: ['aluminium'], packagingType: 'can', sizeBand: 'unknown',
});
const reward = diyPointsForScan(['aluminium'], 'can', heavy, 'unknown');
assert.equal(heavyImpact.pointsIfVerified, reward.points, 'preview/saved points = reward points');
assert.ok(heavyImpact.pointsIfVerified < diyPointsForFactorSaving(heavyImpact.upcycle.central),
  'cap actually binds (uncapped preview would over-promise)');
assert.ok(near(heavyImpact.upcycle.central, reward.saving.central),
  'displayed saving still on the corrected basis');
// The unified function itself agrees across entry points.
const metrics = environmentalImpactMetrics({
  materials: ['aluminium'], packagingType: 'can', corrected: heavy,
});
assert.equal(metrics.pointsIfVerified, reward.points);
assert.equal(metrics.carbonFootprintKg, heavyImpact.carbonFootprintKg);
assert.deepEqual(metrics.recycling, heavyImpact.recycling);
assert.deepEqual(metrics.upcycle, heavyImpact.upcycle);
// Uncorrected display basis: points still match the reward.
const assumed = environmentalImpactMetrics({
  materials: ['PET plastic'], packagingType: 'bottle',
  breakdown: [{ material: 'PET plastic', percentage: 100 }],
  weightKg: 0.0145,
});
assert.equal(assumed.pointsIfVerified,
  diyPointsForScan(['PET plastic'], 'bottle').points);
// Stored correction re-reads to the same basis the preview used.
assert.deepEqual(correctionFromScanRow(stored), basis);

// --- 3. Wiring: every surface calls the same calculation ------
const scanRoute = read('src/app/api/scan/route.ts');
assert.match(scanRoute, /corrected_weight_kg'?, '?corrected_material_breakdown/);
assert.match(scanRoute, /corrected: decision\.corrected/);
assert.match(scanRoute, /corrected_weight_kg: decision\.corrected/);
const correctionsRoute = read('src/app/api/scan-corrections/route.ts');
assert.match(correctionsRoute, /correctionImpact\(basis, \{ materials, packagingType, sizeBand \}\)/);
assert.match(correctionsRoute, /recyclability_score: research\?\.recyclability_score/);
assert.match(correctionsRoute, /verifyUsesCorrection: true/);
for (const f of ['src/app/api/actions/route.ts', 'src/app/api/verify/route.ts']) {
  assert.match(read(f), /environmentalImpactMetrics\(/, `${f} reward via unified metrics`);
  assert.doesNotMatch(read(f), /diyPointsForScan\(/, `${f} no separate reward calc`);
}
const results = read('src/app/results/page.tsx');
assert.match(results, /correctionImpact\(/, 'preview via correctionImpact');
assert.match(results, /environmentalImpactMetrics\(/, 'Impact figures via unified metrics');
assert.doesNotMatch(results, /carbon_footprint_kg \* \(parsedWeightG/,
  'no weight-ratio footprint preview');
for (const field of ['weight_estimate: null', 'corrected_weight_kg: result.correctedWeightKg',
  'corrected_material_breakdown: result.correctedMaterialBreakdown',
  "recyclability_score: 'recyclabilityScore' in result ? result.recyclabilityScore"]) {
  assert.ok(results.includes(field), `save refreshes ${field}`);
}
for (const f of ['src/app/verify/page.tsx', 'src/app/project/page.tsx']) {
  assert.match(read(f), /environmentalImpactMetrics\(/, `${f} points preview via unified metrics`);
  assert.match(read(f), /setFactorPoints\(metrics\.pointsIfVerified\)/);
}
console.log('scan-correction-rescan ok');
