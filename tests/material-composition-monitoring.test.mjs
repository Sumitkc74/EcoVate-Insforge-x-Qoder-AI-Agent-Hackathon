// Material composition unification, uncertainty labelling,
// disposal prompt, and provider/disposal failure monitoring.
// No live eval: prompt assertions are text-only by design.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

const { materialComposition, normalizeMaterialShares, materialCompositionNote } =
  await import('../src/lib/primary-material.ts');
const { runResearchAgent } = await import('../src/lib/agents/research-agent.ts');
const { factorSavingForScan, recyclingPotentialForScan, estimateUpcycleCo2e, estimateRecyclingCo2e } =
  await import('../src/lib/emission-factors.ts');

// --- One composition across agents/APIs ---
// Order-independent dominant shares (can body, not its label).
const canA = materialComposition(['paper', 'aluminium'], 'can');
const canB = materialComposition(['aluminium', 'paper'], 'can');
assert.deepEqual(canA.breakdown, canB.breakdown);
assert.deepEqual(canA.breakdown, [
  { material: 'aluminium', percentage: 85 },
  { material: 'paper', percentage: 15 },
]);
assert.equal(canA.basis, 'estimated');
assert.equal(canA.estimated, true);
assert.match(canA.note, /Estimated split, not measured/);
assert.match(canA.note, /real shares may differ/);

// Research agent prices the same split points/recycling price:
// its breakdown equals the shared helper, and the potentials
// recomputed from it match the scan-level helpers.
const research = (await runResearchAgent(['paper', 'aluminium'], 'can')).result;
assert.deepEqual(
  research.material_breakdown.map(({ material, percentage }) => ({ material, percentage })),
  canA.breakdown,
  'research breakdown is the shared composition, not an equal split',
);
assert.equal(research.material_breakdown_basis, 'estimated');
assert.equal(research.material_breakdown_estimated, true);
assert.equal(research.material_breakdown_note, canA.note);
const upcycleFromResearch = estimateUpcycleCo2e(research.material_breakdown, research.estimated_weight_kg);
const upcycleForScan = factorSavingForScan(['paper', 'aluminium'], 'can');
assert.equal(upcycleFromResearch.central, upcycleForScan.central, 'points basis = Impact basis');
const recyclingFromResearch = estimateRecyclingCo2e(research.material_breakdown, research.estimated_weight_kg);
assert.equal(recyclingFromResearch.central, recyclingPotentialForScan(['paper', 'aluminium'], 'can').central);

// No second split implementation left in src.
for (const f of ['src/lib/agents/research-agent.ts', 'src/lib/emission-factors.ts']) {
  assert.doesNotMatch(read(f), /equalShare|shareBase|100 \/ detectedMaterials/, f);
}
assert.match(read('src/lib/emission-factors.ts'), /materialComposition\(materials, packagingType\)/);
assert.match(read('src/lib/agents/research-agent.ts'), /materialComposition\(/);

// --- Uncertainty: single, corrected, unknown ---
const single = materialComposition(['glass'], 'jar');
assert.deepEqual(single.breakdown, [{ material: 'glass', percentage: 100 }]);
assert.match(single.note, /counted as 100%; small parts may be missing/);

const corrected = materialComposition(['paper', 'aluminium'], 'can', [
  { material: 'aluminium', percentage: 60 },
  { material: 'paper', percentage: 60 },
]);
assert.equal(corrected.basis, 'user_corrected');
assert.equal(corrected.estimated, false);
assert.deepEqual(corrected.breakdown.map((r) => r.percentage), [50, 50], 'corrected shares normalized');
assert.match(corrected.note, /your correction/);
// A partial correction is not mixed with the estimate.
assert.equal(
  materialComposition(['paper', 'aluminium'], 'can', [{ material: 'paper', percentage: 10 }]).basis,
  'estimated',
);
const unknown = (await runResearchAgent(['mixed plastic'], 'bottle', { materialUnknown: true })).result;
assert.deepEqual(unknown.material_breakdown, []);
assert.equal(unknown.material_breakdown_basis, 'unknown');
assert.equal(unknown.material_breakdown_estimated, false);
assert.match(unknown.material_breakdown_note, /unknown/);
assert.equal(materialCompositionNote('unknown'), unknown.material_breakdown_note);

// Shared normalizer: preview (results page) = saved (server).
assert.deepEqual(normalizeMaterialShares([
  { material: 'a', percentage: 1 }, { material: 'b', percentage: 1 }, { material: 'c', percentage: 1 },
]).map((r) => r.percentage), [33.34, 33.33, 33.33]);
assert.deepEqual(normalizeMaterialShares([{ material: 'a', percentage: -1 }]), []);
assert.match(read('src/app/results/page.tsx'), /normalizeMaterialShares\(breakdown\.map/);
assert.match(read('src/lib/scan-corrections.ts'), /normalizeMaterialShares\(materials\.map/);

// Uncertainty reaches API + UI text (plain, no equal-split claim).
for (const f of ['src/app/api/scan/route.ts', 'src/app/api/diy-ideas/route.ts']) {
  assert.match(read(f), /material_breakdown_basis/, f);
  assert.match(read(f), /material_breakdown_note/, f);
}
assert.match(read('src/app/api/scan-corrections/route.ts'), /materialBreakdownBasis: 'user_corrected'/);
assert.match(read('src/app/results/page.tsx'), /material_breakdown_note/);
assert.doesNotMatch(read('src/app/results/page.tsx'), /equal weight per material/);
assert.match(read('src/lib/agents/coordinator-agent.ts'), /material_breakdown_note = researchResult/);

// --- Disposal prompt: disposal second, material accuracy first ---
const { buildMaterialGuessPrompt, buildPackagingVisionPrompt, DISPOSAL_GUIDANCE } =
  await import('../src/lib/vision/material-prompt.ts');
for (const prompt of [
  buildMaterialGuessPrompt(['glass', 'trash'], ['bottle']),
  buildPackagingVisionPrompt(),
]) {
  assert.ok(prompt.includes(DISPOSAL_GUIDANCE), 'both vision prompts carry disposal guidance');
  // Material is never renamed to fit disposal/local rules.
  assert.match(prompt, /never rename the material to match a disposal answer/);
  assert.match(prompt, /local acceptance.*not visible/);
  assert.match(prompt, /do not call an identifiable material "trash" only because it is small/);
  // Rinsable rigid container is not trash; soaked paper is.
  assert.match(prompt, /rinsed or emptied from a rigid glass, metal, or plastic container does not make it trash/);
  assert.match(prompt, /paper\/cardboard soaked through/);
  // Separable parts vs inseparable layers; foil vs metallised film.
  assert.match(prompt, /Caps, lids, labels, and sleeves are separate parts/);
  assert.match(prompt, /metallised film is glossy/);
  // Existing material-accuracy guards stay.
  assert.match(prompt, /Unknown is not trash/);
  assert.match(prompt, /never as a default/);
}

// --- Monitoring: provider failures + disposal errors ---
const { alertSignalsForMetric, alertThresholdsFromEnv, disposalErrorAlertSignal } =
  await import('../src/lib/alert-rules.ts');
const { summarizeAiMetrics, isAiMetricFailure } = await import('../src/lib/ai-metrics.ts');

// Provider failure still alerts as the provider.
assert.deepEqual(
  alertSignalsForMetric('benchmark', 'error', { provider: 'Gemini' }).map((s) => s.key),
  ['benchmark', 'provider:gemini'],
);
// Disposal error: own signal, tighter threshold, no double count.
const disposalSignals = alertSignalsForMetric('disposal', 'error', { where: 'coordinator' });
assert.deepEqual(disposalSignals.map((s) => s.key), ['disposal:coordinator']);
assert.equal(disposalSignals[0].kind, 'disposal_error');
assert.equal(disposalSignals[0].threshold, 3);
assert.match(disposalSignals[0].describe(3), /disposal assessment failed 3 times/);
assert.equal(alertThresholdsFromEnv({ ALERT_DISPOSAL_ERRORS: '2' }).disposalErrors, 2);
assert.equal(alertThresholdsFromEnv({ ALERT_DISPOSAL_ERRORS: 'x' }).disposalErrors, 3);
assert.equal(disposalErrorAlertSignal('Scan Route!').key, 'disposal:scan-route');
// Success is not a disposal signal.
assert.equal(alertSignalsForMetric('disposal', 'ok', { where: 'coordinator' }).length, 0);

// Summary: provider failure rates + disposal count, no invented
// provider for rows that never named one.
const summary = summarizeAiMetrics([
  { route: 'benchmark', outcome: 'ok', provider: 'gemini' },
  { route: 'benchmark', outcome: 'error', provider: 'gemini', unavailable: true },
  { route: 'benchmark', outcome: 'error', provider: 'groq' },
  { route: 'scan', outcome: 'error', provider: null },
  { route: 'disposal', outcome: 'error', provider: null },
  { route: 'guest_limit', outcome: 'hit', provider: null },
]);
assert.equal(summary.failures.total, 4, 'guest-limit hit is not a failure');
assert.equal(summary.failures.disposalErrors, 1);
assert.deepEqual(summary.failures.byProvider.gemini, { total: 2, failures: 1, failureRate: 0.5 });
assert.deepEqual(summary.failures.byProvider.groq, { total: 1, failures: 1, failureRate: 1 });
assert.equal(summary.failures.byProvider.unknown, undefined);
assert.equal(summary.byRoute.disposal.failures, 1);
assert.equal(summary.providerSummary.gemini.failureRate, 0.5);
assert.equal(isAiMetricFailure({ outcome: 'hit' }), false);
assert.equal(summarizeAiMetrics([]).failures.rate, null);

// Wiring: coordinator records disposal errors; recorder persists
// an ai_metric row (countable) as well as alerting.
assert.match(read('src/lib/agents/coordinator-agent.ts'), /recordDisposalErrorAlert\('coordinator'\)/);
assert.match(read('src/lib/alerts.ts'), /export function recordDisposalErrorAlert/);
assert.match(read('src/lib/alerts.ts'), /recordAiMetric\('disposal', 'error'/);

console.log('material-composition-monitoring ok');
