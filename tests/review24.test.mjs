// Review 24 (2026-12-27): stale score, correction persistence,
// order-independent primary, dominant shares, points cap,
// leaderboard fail-closed, threshold checker, backup tables.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

const { decideScanDedupe } = await import('../src/lib/scan-dedupe.ts');
const cleaned = decideScanDedupe(
  { product_name: 'Box', materials: ['cardboard'], material_condition: 'contaminated', recyclability_score: 0 },
  'box', { productName: '', packagingType: '', materials: [], materialCondition: 'clean' }, 95);
assert.equal(cleaned.recyclabilityScore, 95, 'recomputed score, not stale 0');
assert.equal(cleaned.scoreStale, false);
// Recomputed material score repairs a legacy zeroed row even
// with no condition change, and a contaminated route does not
// zero it; a genuine material 0 (plastic film) is not stale.
const legacySame = decideScanDedupe(
  { product_name: 'Box', materials: ['cardboard'], material_condition: 'contaminated', recyclability_score: 0 },
  'box', { productName: '', packagingType: '', materials: [], materialCondition: null }, 95);
assert.equal(legacySame.conditionChanged, false);
assert.equal(legacySame.disposal.recyclable, false);
assert.equal(legacySame.recyclabilityScore, 95);
const film = decideScanDedupe(
  { product_name: 'Bag', materials: ['plastic film'], material_condition: 'clean', recyclability_score: 0 },
  'bag', { productName: '', packagingType: '', materials: [], materialCondition: null });
assert.equal(film.recyclabilityScore, 0, 'genuine material 0 stands');
assert.equal(film.scoreStale, false);
const scanRoute = read('src/app/api/scan/route.ts');
assert.match(scanRoute, /correctionSaved: false/);
assert.match(scanRoute, /status: 503/);

const { derivePrimaryMaterial, dominantShareBreakdown } =
  await import('../src/lib/primary-material.ts');
assert.equal(derivePrimaryMaterial(['paper', 'PET plastic'], 'bottle'), 'PET plastic');
assert.equal(derivePrimaryMaterial(['PET plastic', 'paper'], 'bottle'), 'PET plastic');
assert.equal(derivePrimaryMaterial(['paper', 'aluminium'], 'can'), 'aluminium');
const shares = dominantShareBreakdown(['paper', 'aluminium'], 'can');
assert.equal(shares[0].material, 'aluminium');
assert.equal(shares[0].percentage, 85);
assert.equal(shares.reduce((a, r) => a + r.percentage, 0), 100);

const { estimatePackagingWeight, diyPointsForScan } =
  await import('../src/lib/emission-factors.ts');
const a = estimatePackagingWeight('bottle', ['paper', 'PET plastic']);
const b = estimatePackagingWeight('bottle', ['PET plastic', 'paper']);
assert.equal(a.centralKg, b.centralKg, 'weight order-independent');
// Unverified 5 kg correction cannot mint max points for a can.
const capped = diyPointsForScan(['aluminium'], 'can',
  { weightKg: 5, breakdown: [{ material: 'aluminium', percentage: 100 }] });
assert.ok(capped.points < 30, `points capped, got ${capped.points}`);

const lb = read('src/app/api/leaderboard/route.ts');
assert.match(lb, /Privacy fails closed/);
assert.doesNotMatch(lb, /email\.ilike/);

assert.match(read('src/app/api/backup/route.ts'), /project_checklists/);
assert.match(read('scripts/validate-db-config.mjs'), /DB_VALIDATE_SCRATCH_HOST/);
assert.match(read('src/app/api/version/route.ts'), /VERCEL_GIT_COMMIT_SHA/);

// Threshold checker: no file and incomplete file both refuse.
for (const args of [[], ['eval/thresholds.mjs']]) {
  let code = 0;
  try { execFileSync('node', ['eval/check-thresholds.mjs', ...args], { stdio: 'pipe' }); }
  catch (e) { code = e.status; }
  assert.equal(code, 2);
}
console.log('review24 ok');
