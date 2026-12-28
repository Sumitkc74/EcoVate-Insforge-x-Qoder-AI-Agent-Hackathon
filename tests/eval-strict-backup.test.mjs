// Strict benchmark completeness, threshold/provenance
// validation, paired prompt comparison, and paginated
// count-verified backup export. Offline; run via tsx (imports
// the TS backup helper): tsx tests/eval-strict-backup.test.mjs
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const dir = mkdtempSync(join(tmpdir(), 'ecovate-strict-'));
const write = (name, rows) => {
  const path = join(dir, name);
  writeFileSync(path, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return path;
};
const run = (args) => {
  try {
    return { code: 0, out: execFileSync('node', args, { encoding: 'utf8', stdio: 'pipe' }) };
  } catch (e) {
    return { code: e.status, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
};

const fixtures = write('fixtures.jsonl', ['glass', 'paper', 'trash'].map((m, i) => ({
  id: `f${i}`, needs_labelling: false, label: { packaging_type: null, materials: [m] },
})));
const pred = (id, materials, extra = {}) => ({
  id, packaging_type: null, materials, provider: 'gemini', model: 'm', ...extra,
});
const complete = write('complete.jsonl', [
  pred('f0', ['glass']), pred('f1', ['paper']), pred('f2', ['unknown']),
]);
let r = run(['eval/score.mjs', '--coarse', fixtures, complete]);
check('scorer accepts a complete file', r.code === 0 && JSON.parse(r.out).completeness.partial === false);

const missing = write('missing.jsonl', [pred('f0', ['glass'])]);
r = run(['eval/score.mjs', '--coarse', fixtures, missing]);
check('scorer rejects missing predictions (exit 2, no score)',
  r.code === 2 && /missing a prediction/.test(r.out) && !r.out.includes('materials_exact_match'));
r = run(['eval/score.mjs', '--coarse', '--allow-partial', fixtures, missing]);
check('scorer --allow-partial scores flagged partial',
  r.code === 0 && JSON.parse(r.out).completeness.partial === true);

const dup = write('dup.jsonl', [
  pred('f0', ['glass']), pred('f0', ['paper']), pred('f1', ['paper']), pred('f2', ['trash']),
]);
r = run(['eval/score.mjs', '--coarse', '--allow-partial', fixtures, dup]);
check('scorer rejects duplicates even with --allow-partial',
  r.code === 2 && /duplicate prediction/.test(r.out));

const unknown = write('unknown.jsonl', [
  pred('f0', ['glass']), pred('f1', ['paper']), pred('nope', ['trash']),
]);
r = run(['eval/score.mjs', '--coarse', '--allow-partial', fixtures, unknown]);
check('scorer rejects unknown prediction ids', r.code === 2 && /no labelled fixture/.test(r.out));

// Per-provider completeness: one complete + one partial provider
// in a concatenated file is still rejected strict.
const twoProviders = write('two.jsonl', [
  pred('f0', ['glass']), pred('f1', ['paper']), pred('f2', ['trash']),
  pred('f0', ['glass'], { provider: 'groq' }),
]);
r = run(['eval/score.mjs', '--coarse', fixtures, twoProviders]);
check('scorer requires every provider present to cover the set',
  r.code === 2 && /missing a prediction from groq/.test(r.out));

// --- Disposal scorer strictness
const labels = write('labels.jsonl', [
  { id: 'a', gold_recyclable: true, gold_route: 'recycle', labeller: 'x', labelled_at: '2026-12-27' },
  { id: 'b', gold_recyclable: false, gold_route: 'general_waste', labeller: 'x', labelled_at: '2026-12-27' },
]);
const disposalPreds = write('disposal-preds.jsonl', [
  { id: 'a', recyclable: true, disposal_recommendation: 'recycle' },
]);
r = run(['eval/disposal-eval.mjs', labels, disposalPreds]);
check('disposal scorer rejects missing predictions', r.code === 2 && /missing a prediction/.test(r.out));
r = run(['eval/disposal-eval.mjs', '--allow-partial', labels, disposalPreds]);
check('disposal scorer --allow-partial flags partial',
  r.code === 0 && JSON.parse(r.out).partial === true && JSON.parse(r.out).missing === 1);
const disposalDup = write('disposal-dup.jsonl', [
  { id: 'a', recyclable: true, disposal_recommendation: 'recycle' },
  { id: 'a', recyclable: false, disposal_recommendation: 'general_waste' },
  { id: 'b', recyclable: false, disposal_recommendation: 'general_waste' },
]);
r = run(['eval/disposal-eval.mjs', labels, disposalDup]);
check('disposal scorer rejects duplicates', r.code === 2 && /duplicate/.test(r.out));

// --- Threshold checker: consistent artifact passes validation,
// inconsistent / incomplete / partial artifacts are rejected.
const goodMetrics = {
  attempted: 300, correct: 274, exact: 0.913,
  valid: 291, validRate: 0.97,
  providerFailures: 0, providerFailureRate: 0,
  macroF1: 0.928, trashRecall: 0.92, latencyP95Ms: 4467,
  completeness: { labelledFixtures: 300, missing: 0, duplicateRows: 0, unknownRows: 0 },
  perClass: Object.fromEntries(
    ['cardboard', 'glass', 'metal', 'paper', 'plastic', 'trash']
      .map((c) => [c, { support: 50, recall: c === 'trash' ? 0.92 : 0.9 }])),
  provenance: {
    provider: 'gemini', model: 'gemini-3.5-flash-lite',
    dataset: 'trashnet-heldout', datasetIndependent: true,
    promptVersion: 'pre-disposal', date: '2026-12-25',
    deployedCommit: null, deployedCommitNote: 'not recorded at run time',
    fixturesSha256: 'a'.repeat(64), predictionsSha256: 'b'.repeat(64),
  },
};
const metricsPath = (obj, name) => {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(obj));
  return path;
};
r = run(['eval/check-thresholds.mjs', metricsPath(goodMetrics, 'good.json')]);
check('threshold checker accepts a consistent artifact',
  r.code === 0 && /proposed gates/.test(r.out));
const variant = (mutate, name) => {
  const obj = JSON.parse(JSON.stringify(goodMetrics));
  mutate(obj);
  return run(['eval/check-thresholds.mjs', metricsPath(obj, name)]);
};
check('threshold checker rejects exact contradicting correct/attempted',
  variant((o) => { o.exact = 0.99; }, 'v1.json').code === 2);
check('threshold checker rejects a partial file (missing > 0)',
  variant((o) => { o.completeness.missing = 12; }, 'v2.json').code === 2);
check('threshold checker rejects duplicate rows',
  variant((o) => { o.completeness.duplicateRows = 1; }, 'v3.json').code === 2);
check('threshold checker rejects perClass supports not summing to attempted',
  variant((o) => { o.perClass.glass.support = 49; }, 'v4.json').code === 2);
check('threshold checker rejects a missing class',
  variant((o) => { delete o.perClass.trash; }, 'v5.json').code === 2);
check('threshold checker rejects trashRecall contradicting perClass',
  variant((o) => { o.trashRecall = 0.5; }, 'v6.json').code === 2);
check('threshold checker rejects missing promptVersion provenance',
  variant((o) => { delete o.provenance.promptVersion; }, 'v7.json').code === 2);
check('threshold checker rejects a short/guessed deployed commit',
  variant((o) => { o.provenance.deployedCommit = '469485d'; }, 'v8.json').code === 2);
check('threshold checker rejects null commit without a note',
  variant((o) => { delete o.provenance.deployedCommitNote; }, 'v9.json').code === 2);
check('threshold checker rejects non-hash fixture provenance',
  variant((o) => { o.provenance.fixturesSha256 = 'abc'; }, 'v10.json').code === 2);
check('threshold checker rejects correct > valid',
  variant((o) => { o.valid = 200; o.validRate = 0.667; }, 'v11.json').code === 2);

// --- Paired prompt comparison
const baseline = write('baseline.jsonl', [
  pred('f0', ['glass']), pred('f1', ['paper']), pred('f2', ['trash']),
]);
const candidate = write('candidate.jsonl', [
  pred('f0', ['glass']), pred('f1', ['glass']), pred('f2', ['trash']),
]);
r = run(['eval/compare-prompt-versions.mjs', '--coarse', fixtures, baseline, candidate]);
const compared = r.code === 0 ? JSON.parse(r.out) : null;
check('compare: paired table and regression id',
  compared?.paired.both_correct === 2 && compared?.paired.baseline_only_correct === 1
  && compared?.paired.candidate_only_correct === 0
  && compared?.regressions[0] === 'f1'
  && Math.abs(compared.exact_difference_candidate_minus_baseline + 1 / 3) < 1e-9);
check('compare: missing prompt_version sidecars warn',
  compared?.warnings.some((w) => /prompt_version missing/.test(w)));
r = run(['eval/compare-prompt-versions.mjs', '--coarse', '--require-provenance',
  fixtures, baseline, candidate]);
check('compare: --require-provenance rejects missing prompt versions', r.code === 2);
r = run(['eval/compare-prompt-versions.mjs', '--coarse', fixtures, baseline, missing]);
check('compare: rejects an incomplete candidate file', r.code === 2 && /missing a prediction/.test(r.out));
r = run(['eval/compare-prompt-versions.mjs', '--coarse', fixtures, baseline, dup]);
check('compare: rejects duplicate rows', r.code === 2 && /duplicate/.test(r.out));

// --- Paginated count-verified backup export
const { fetchAllRowsVerified } = await import('../src/lib/backup/paginated-export.ts');
const pageOf = (rows, total) => async (from, to) => ({
  data: rows.slice(from, to + 1), count: total ?? rows.length, error: null,
});
{
  const rows = Array.from({ length: 1200 }, (_, i) => ({ id: `id-${i}` }));
  const got = await fetchAllRowsVerified('scans', pageOf(rows), (row) => row.id, 500);
  check('backup export pages past the 1000-row cap, count verified', got.length === 1200);
  const empty = await fetchAllRowsVerified('scans', pageOf([]), (row) => row.id, 500);
  check('backup export handles an empty table', empty.length === 0);
  const rejects = async (fetchPage, pattern) => {
    try { await fetchAllRowsVerified('scans', fetchPage, (row) => row.id, 2); return false; }
    catch (e) { return pattern.test(e.message); }
  };
  check('backup export rejects a truncated page set',
    await rejects(async (from) => ({
      data: from === 0 ? [{ id: 'a' }, { id: 'b' }] : [], count: 5, error: null,
    }), /empty page|collected/));
  check('backup export rejects a missing exact count',
    await rejects(async () => ({ data: [], count: null, error: null }), /exact count missing/));
  check('backup export rejects a count changing mid-export',
    await rejects(async (from) => ({
      data: [{ id: `x${from}` }, { id: `y${from}` }],
      count: from === 0 ? 4 : 5, error: null,
    }), /changed mid-export/));
  check('backup export rejects duplicate keys across pages',
    await rejects(async () => ({
      data: [{ id: 'a' }, { id: 'b' }], count: 4, error: null,
    }), /duplicate primary key/));
}

// --- Backup validator: extra tables, unknown tables, counts
const { validateBackup } = await import('../scripts/backup-restore-test.mjs');
const baseBackup = {
  exported_at: '2026-12-27T00:00:00.000Z',
  counts: { users: 1, scans: 1, user_actions: 0, usage_attempts: 0,
    project_checklists: 1, user_supplies: 1, diy_idea_cache: 2 },
  pagination: { page_size: 500, counts_verified: true },
  tables: {
    users: [{ id: 'u1' }], scans: [{ id: 's1', user_id: 'u1' }],
    user_actions: [], usage_attempts: [],
    project_checklists: [{ user_id: 'u1', scan_id: 's1', project_title: 'P' }],
    user_supplies: [{ user_id: 'u1', supplies: [] }],
    diy_idea_cache: [{ cache_key: 'k1' }, { cache_key: 'k2' }],
  },
};
check('validator accepts all seven exported tables (no id on extras)',
  validateBackup(baseBackup).failures.length === 0);
check('validator rejects a duplicate diy_idea_cache key',
  validateBackup({ ...baseBackup,
    tables: { ...baseBackup.tables, diy_idea_cache: [{ cache_key: 'k1' }, { cache_key: 'k1' }] },
  }).failures.some((f) => /duplicate primary key/.test(f)));
check('validator rejects an unknown table the restore plan would drop',
  validateBackup({ ...baseBackup,
    tables: { ...baseBackup.tables, mystery: [] },
  }).failures.some((f) => /not a known backup table/.test(f)));
check('validator rejects counts_verified=false',
  validateBackup({ ...baseBackup, pagination: { counts_verified: false } })
    .failures.some((f) => /counts_verified/.test(f)));
check('validator still accepts an older four-table backup',
  validateBackup({
    exported_at: baseBackup.exported_at,
    counts: { users: 1, scans: 0, user_actions: 0, usage_attempts: 0 },
    tables: { users: [{ id: 'u1' }], scans: [], user_actions: [], usage_attempts: [] },
  }).failures.length === 0);

console.log(`eval-strict-backup: ${passed} checks passed`);
