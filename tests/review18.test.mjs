// Review 18 items 2, 6, 9, 10, 11, 16 (2026-12-27):
// physical-vs-disposal separation, e2e disposal photo harness,
// partial scorer denominators, disposal schema validation,
// threshold recompute/release-cert, benchmark doc sync.
// Offline; run via tsx (imports TS modules):
//   npx tsx tests/review18.test.mjs
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
const check = (name, cond) => {
  assert(cond, name); passed += 1; console.log(`ok - ${name}`);
};
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'ecovate-review18-'));
const write = (name, content) => {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
};
const writeJsonl = (name, rows) =>
  write(name, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const run = (args) => {
  try {
    return { code: 0, out: execFileSync('node', args, { encoding: 'utf8', stdio: 'pipe' }) };
  } catch (e) {
    return { code: e.status, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
};
const runTsx = (args) => {
  try {
    return { code: 0, out: execFileSync('npx', ['tsx', ...args], { encoding: 'utf8', stdio: 'pipe' }) };
  } catch (e) {
    return { code: e.status, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
};

// --- Item 2: physical material vs disposal separation ---
const {
  buildMaterialGuessPrompt, buildPackagingVisionPrompt,
  parsePhysicalObservation, benchmarkMaterialForObservation,
  MATERIAL_PROMPT_VERSION,
} = await import('../src/lib/vision/material-prompt.ts');
const guessPrompt = buildMaterialGuessPrompt(
  ['glass', 'PET plastic', 'paper', 'trash'], ['bottle', 'wrapper']);
check('prompt asks physical fields, not disposal',
  ['primary_material', 'secondary_materials', 'item', 'construction',
   'condition', 'separability'].every((f) => guessPrompt.includes(f))
  && !guessPrompt.includes('"recyclable":'));
check('prompt offers no trash material choice',
  !guessPrompt.includes('paper, trash') && guessPrompt.includes('metallised film')
  && guessPrompt.includes('plastic film'));
check('no trash-for-laminated instruction; laminated is physical',
  !/laminated[^.]*"trash"/.test(guessPrompt)
  && guessPrompt.includes('laminated snack pouch')
  && guessPrompt.includes('inseparable_composite'));
const fullPrompt = buildPackagingVisionPrompt();
check('full prompt same physical schema, never ["trash"]',
  fullPrompt.includes('primary_material')
  && fullPrompt.includes('construction')
  && !fullPrompt.includes('["trash"]'));

const MATERIALS = ['glass', 'PET plastic', 'paper', 'cardboard', 'trash'];
const PACKAGING = ['bottle', 'wrapper', 'box'];
const laminated = parsePhysicalObservation({
  primary_material: 'paper', secondary_materials: ['plastic film'],
  item: 'laminated snack pouch', packaging_type: 'wrapper',
  construction: 'inseparable_composite', condition: 'clean',
  separability: 'unknown',
}, MATERIALS, PACKAGING);
check('laminated pouch parses physical, fields made consistent',
  laminated.primary_material === 'paper'
  && laminated.secondary_materials[0] === 'plastic film'
  && laminated.separability === 'inseparable'
  && laminated.condition === 'mixed_materials');
check('benchmark mapping: inseparable composite -> trash (explicit)',
  benchmarkMaterialForObservation(laminated) === 'trash');
const soiled = parsePhysicalObservation({
  primary_material: 'cardboard', item: 'grease-soaked pizza box',
  packaging_type: 'box', construction: 'single_material',
  condition: 'contaminated', separability: 'separable',
}, MATERIALS, PACKAGING);
check('soiled cardboard stays cardboard physically, trash in benchmark',
  soiled.primary_material === 'cardboard'
  && benchmarkMaterialForObservation(soiled) === 'trash');
const bottle = parsePhysicalObservation({
  primary_material: 'PET plastic', secondary_materials: ['paper'],
  item: 'drinks bottle', packaging_type: 'bottle',
  construction: 'separable_parts', condition: 'clean',
  separability: 'separable',
}, MATERIALS, PACKAGING);
check('separable bottle maps to its primary material',
  benchmarkMaterialForObservation(bottle) === 'PET plastic');
const unknown = parsePhysicalObservation(
  { primary_material: 'unknown', packaging_type: 'bottle' },
  MATERIALS, PACKAGING);
check('unknown primary abstains, never trash',
  unknown.primary_material === null && unknown.uncertain === true
  && benchmarkMaterialForObservation(unknown) === null);
const legacyTrash = parsePhysicalObservation(
  { material: 'trash', packaging_type: 'wrapper', condition: 'mixed_materials' },
  MATERIALS, PACKAGING);
check('legacy "trash" answer is not a physical material',
  legacyTrash.primary_material === null && legacyTrash.uncertain === true);

const { materialGuessResponse } =
  await import('../src/lib/material-guess-response.ts');
const laminatedResponse = materialGuessResponse({
  material: laminated.primary_material, packaging: 'wrapper',
  condition: laminated.condition, uncertain: false,
  observation: laminated, raw: 'x', source: 'gemini', note: 'n',
});
check('guess response: physical fields + engine disposal, no trash material',
  laminatedResponse.material === 'paper'
  && laminatedResponse.primary_material === 'paper'
  && laminatedResponse.construction === 'inseparable_composite'
  && laminatedResponse.recyclable === false
  && laminatedResponse.disposal_recommendation !== 'recycle'
  && laminatedResponse.prompt_version === MATERIAL_PROMPT_VERSION);
const filmResponse = materialGuessResponse({
  material: 'metallised film', packaging: 'wrapper',
  condition: 'mixed_materials', uncertain: false,
  observation: parsePhysicalObservation({
    primary_material: 'metallised film', item: 'chip wrapper',
    packaging_type: 'wrapper', construction: 'inseparable_composite',
    condition: 'mixed_materials', separability: 'inseparable',
  }, MATERIALS, PACKAGING),
  raw: 'x', source: 'groq', note: 'n',
});
check('metallised wrapper not recyclable, routed by engine',
  filmResponse.disposal_recommendation !== 'recycle'
  && filmResponse.recyclable !== true);

// --- Item 10: route enum + recyclable bool/null schema ---
const { DISPOSAL_ROUTES, validateDisposalOutput, checkedDisposal } =
  await import('../src/lib/disposal-output.ts');
const { DISPOSAL_ROUTES: EVAL_ROUTES } =
  await import('../eval/disposal-schema.mjs');
check('eval and src route enums identical',
  JSON.stringify([...DISPOSAL_ROUTES]) === JSON.stringify(EVAL_ROUTES));
check('valid disposal output passes',
  validateDisposalOutput({ disposal_recommendation: 'recycle', recyclable: true }).length === 0
  && validateDisposalOutput({ disposal_recommendation: 'check_local_rules', recyclable: null }).length === 0);
check('route outside enum rejected',
  validateDisposalOutput({ disposal_recommendation: 'landfill', recyclable: false }).length > 0);
check('recyclable non-bool/null rejected',
  validateDisposalOutput({ disposal_recommendation: 'general_waste', recyclable: 'false' }).length > 0
  && validateDisposalOutput({ disposal_recommendation: 'general_waste', recyclable: 0 }).length > 0);
check('recyclable true off recycle route rejected',
  validateDisposalOutput({ disposal_recommendation: 'general_waste', recyclable: true }).length > 0);
const failedSafe = checkedDisposal({
  physical_material: 'glass', contamination: 'clean',
  recyclable: 'yes', disposal_recommendation: 'recycle',
  local_acceptance: 'varies_by_program', disposal_note: 'x',
});
check('checkedDisposal fails safe to unknown/null',
  failedSafe.disposal_recommendation === 'unknown'
  && failedSafe.recyclable === null);

// Disposal scorer enforces the schema on labels + predictions.
const labels = writeJsonl('labels.jsonl', [
  { id: 'a', gold_recyclable: true, gold_route: 'recycle', labeller: 'x', labelled_at: '2026-12-27' },
  { id: 'b', gold_recyclable: false, gold_route: 'general_waste', labeller: 'x', labelled_at: '2026-12-27' },
]);
let r = run(['eval/disposal-eval.mjs', labels, writeJsonl('bad-route.jsonl', [
  { id: 'a', recyclable: true, disposal_recommendation: 'curbside' },
  { id: 'b', recyclable: false, disposal_recommendation: 'general_waste' },
])]);
check('disposal scorer rejects route outside enum',
  r.code === 2 && /not one of/.test(r.out));
r = run(['eval/disposal-eval.mjs', labels, writeJsonl('bad-rec.jsonl', [
  { id: 'a', recyclable: 'yes', disposal_recommendation: 'recycle' },
  { id: 'b', recyclable: false, disposal_recommendation: 'general_waste' },
])]);
check('disposal scorer rejects recyclable "yes"',
  r.code === 2 && /not boolean or null/.test(r.out));

// --- Item 9: partial scorer completed + all-expected ---
r = run(['eval/disposal-eval.mjs', '--allow-partial', labels,
  writeJsonl('partial-disp.jsonl', [
    { id: 'a', recyclable: true, disposal_recommendation: 'recycle' },
  ])]);
const partialDisp = JSON.parse(r.out);
check('disposal partial: completed/all-expected, missing counted',
  partialDisp.completed === 1 && partialDisp.expected === 2
  && partialDisp.missing === 1 && partialDisp.routeExact === 1
  && partialDisp.routeExactAllExpected === 0.5
  && partialDisp.recyclableExactAllExpected === 0.5);

const fixtures = writeJsonl('fixtures.jsonl',
  ['glass', 'paper', 'trash', 'metal'].map((m, i) => ({
    id: `f${i}`, needs_labelling: false,
    label: { packaging_type: null, materials: [m] },
  })));
const pred = (id, materials) => ({
  id, packaging_type: null, materials, provider: 'gemini', model: 'm',
});
r = run(['eval/score.mjs', '--coarse', '--allow-partial', fixtures,
  writeJsonl('partial-preds.jsonl', [pred('f0', ['glass']), pred('f1', ['glass'])])]);
const partialScore = JSON.parse(r.out);
check('material partial: completed/expected/all-expected accuracy',
  partialScore.completed === 2 && partialScore.expected === 4
  && partialScore.missing === 2
  && partialScore.materials_exact_match === 0.5
  && partialScore.materials_exact_match_all_expected === 0.25
  && partialScore.by_provider.gemini.completed === 2
  && partialScore.by_provider.gemini.expected === 4
  && partialScore.by_provider.gemini.materials_exact_match_all_expected === 0.25);

// --- Item 6: e2e disposal photo harness (online proxy) ---
const e2eFixtures = writeJsonl('e2e-fixtures.jsonl', [
  { id: 'p1', coarse_class: 'glass', label: { materials: ['glass'] } },
  { id: 'p2', coarse_class: 'trash', label: { materials: ['trash'] } },
  { id: 'p3', coarse_class: 'paper', label: { materials: ['paper'] } },
]);
const e2ePreds = writeJsonl('e2e-preds.jsonl', [
  { id: 'p1', primary_material: 'glass', item: 'glass jar',
    packaging_type: 'jar', construction: 'single_material',
    condition: 'clean', separability: 'separable' },
  { id: 'p2', primary_material: 'metallised film', item: 'chip wrapper',
    packaging_type: 'wrapper', construction: 'inseparable_composite',
    condition: 'mixed_materials', separability: 'inseparable' },
]);
r = runTsx(['eval/disposal-photo-e2e.mjs', '--fixtures', e2eFixtures,
  '--predictions', e2ePreds]);
check('e2e harness strict rejects missing prediction', r.code === 2);
r = runTsx(['eval/disposal-photo-e2e.mjs', '--fixtures', e2eFixtures,
  '--predictions', e2ePreds, '--allow-partial']);
const e2e = JSON.parse(r.out);
check('e2e harness: proxy gold labelled, denominators honest',
  e2e.gold_kind === 'coarse-label-proxy'
  && /NOT independent disposal accuracy/.test(e2e.gold_note)
  && e2e.completed === 2 && e2e.expected === 3 && e2e.missing === 1
  && e2e.route_exact_completed >= 0.5
  && Math.abs(e2e.route_exact_all_expected
       - e2e.route_exact_completed * 2 / 3) < 1e-9
  && e2e.false_recyclable === 0);

// --- Item 11: threshold recompute + release cert ---
const classes = ['cardboard', 'glass', 'metal', 'paper', 'plastic', 'trash'];
const certFixtures = writeJsonl('cert-fixtures.jsonl',
  classes.flatMap((c) => Array.from({ length: 50 }, (_, i) => ({
    id: `${c}-${i}`, coarse_class: c,
    label: { packaging_type: null, materials: [c] },
  }))));
const certPreds = writeJsonl('cert-preds.jsonl',
  classes.flatMap((c) => Array.from({ length: 50 }, (_, i) => ({
    id: `${c}-${i}`, packaging_type: null, materials: [c],
    provider: 'gemini', model: 'gemini-3.5-flash-lite', latency_ms: 100,
  }))));
const sha256 = (path) =>
  createHash('sha256').update(readFileSync(path)).digest('hex');
const certMetrics = {
  attempted: 300, correct: 300, exact: 1,
  valid: 300, validRate: 1,
  providerFailures: 0, providerFailureRate: 0,
  macroF1: 1, trashRecall: 1, latencyP95Ms: 100,
  completeness: { labelledFixtures: 300, missing: 0, duplicateRows: 0, unknownRows: 0 },
  perClass: Object.fromEntries(classes.map((c) => [c, { support: 50, recall: 1 }])),
  provenance: {
    provider: 'gemini', model: 'gemini-3.5-flash-lite',
    dataset: 'synthetic-cert-test', datasetIndependent: true,
    promptVersion: MATERIAL_PROMPT_VERSION, date: '2026-12-27',
    deployedCommit: 'a'.repeat(40),
    fixturesSha256: sha256(certFixtures),
    predictionsSha256: sha256(certPreds),
    fixturesPath: certFixtures, predictionsPath: certPreds,
  },
};
const metricsPath = (obj, name) => write(name, JSON.stringify(obj));
r = run(['eval/check-thresholds.mjs', metricsPath(certMetrics, 'cert.json'),
  '--release-cert']);
check('release cert passes with recompute + deployed commit + prompt match',
  r.code === 0 && /proposed gates/.test(r.out));
const certVariant = (mutate, name, extra = ['--release-cert']) => {
  const obj = JSON.parse(JSON.stringify(certMetrics));
  mutate(obj);
  return run(['eval/check-thresholds.mjs', metricsPath(obj, name), ...extra]);
};
check('release cert rejects null deployed commit',
  certVariant((o) => {
    o.provenance.deployedCommit = null;
    o.provenance.deployedCommitNote = 'not recorded';
  }, 'cert-null.json').code === 2);
check('release cert rejects stale prompt version',
  certVariant((o) => { o.provenance.promptVersion = 'old-prompt'; },
    'cert-prompt.json').code === 2);
check('recompute rejects recorded metric disagreeing with predictions',
  certVariant((o) => { o.correct = 299; o.exact = 0.997; },
    'cert-stale.json').code === 2);
check('recompute rejects hash disagreeing with file on disk',
  certVariant((o) => { o.provenance.predictionsSha256 = 'b'.repeat(64); },
    'cert-hash.json').code === 2);
check('release cert requires recompute paths',
  certVariant((o) => {
    delete o.provenance.fixturesPath;
    delete o.provenance.predictionsPath;
  }, 'cert-nopaths.json').code === 2);

// --- Item 16: benchmark numbers synced in docs ---
const results = read('eval/RESULTS.md');
check('RESULTS summary carries every completed run',
  ['0.777 (233/300)', '0.913 (274/300)', '0.887 (266/300)',
   '0.927 (89/96)', '0.767 (184/240)', '0.833 (50/60)']
    .every((n) => results.includes(n)));
check('RESULTS records e2e proxy + new prompt unmeasured',
  results.includes('coarse-label proxy')
  && results.includes(MATERIAL_PROMPT_VERSION)
  && /not\s+yet measured/.test(results));
check('no stale Groq completion claim in RESULTS summary',
  /Groq 300 \(\*\*partial/.test(results));

console.log(`review18: ${passed} checks passed`);
