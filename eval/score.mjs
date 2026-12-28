// Score packaging/material predictions against human labels.
//
// Usage: node eval/score.mjs [--coarse] [--allow-partial]
//          fixtures.jsonl predictions.jsonl
//
// Strict by default: duplicate prediction rows (same
// id+provider), prediction ids with no labelled fixture, rows
// without an id, duplicate fixture ids, and labelled fixtures
// missing a prediction from any provider present are REJECTED
// (exit 2, no score printed) — a benchmark file must be exactly
// one row per fixture per provider before its numbers are
// quotable. --allow-partial is the explicit escape hatch for a
// run still in progress (e.g. the Groq 300 resume): missing
// rows are then counted and the output is flagged partial, but
// duplicates/unknown ids are still rejected.
//
// Prediction rows may carry provider fields — {"provider",
// "model", "latency_ms"} — written by scripts/provider-compare.mjs
// or scripts/run-deployed-benchmark.mjs; when present, the same
// headline scores are also broken down per provider so Gemini vs
// Groq is one file, not two runs.
//
// Partial runs (--allow-partial) report BOTH denominators:
// completed rows (attempted) and all expected rows (every
// labelled fixture, per provider), with missing rows counted
// as not correct in the all-expected accuracy — a partial
// file can never look better by having fewer rows done.
//
// Outcome categories are kept separate, never pooled into a
// material claim:
//   valid            concrete material answer (correct or not)
//   incorrect        valid answer that is not an exact match
//   uncertain        explicit unknown/uncertain abstention
//   missing_material answered with no material (empty list)
//   provider_failure error row (HTTP failure, quota, timeout)
//   missing          labelled fixture with no prediction row
// Empty/unknown is NOT trash (see eval/coarse.mjs): abstentions
// and failures count as a miss for the gold class (FN, no FP),
// so they cannot earn trash true-positives. Exact match is
// reported over attempted rows and over valid rows, each with a
// Wilson 95% interval. Materials are scored per material (precision/recall/F1
// with support) plus micro/macro averages; macro F1 includes
// zero classes (F1 = 0, never null/excluded) — with --coarse the
// full TrashNet class list is always present. A material
// confusion matrix (gold -> predicted) is included; abstentions
// and failures appear as their own predicted labels.
// Rows still needing labelling are skipped and counted; every
// score reports its n. No labels are invented here.
import { readFileSync } from 'node:fs';
import { coarseMaterialSet, TRASHNET_CLASSES, ABSTENTION_CLASSES } from './coarse.mjs';

const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const coarse = process.argv.includes('--coarse');
const allowPartial = process.argv.includes('--allow-partial');
const unknownFlags = process.argv.slice(2).filter(
  (a) => a.startsWith('--') && !['--coarse', '--allow-partial'].includes(a));
if (unknownFlags.length) {
  console.error(`unknown flags: ${unknownFlags.join(' ')}`);
  process.exit(2);
}
const [fixturesPath, predictionsPath] = positional;
if (!fixturesPath || !predictionsPath) {
  console.error('usage: node eval/score.mjs [--coarse] [--allow-partial] fixtures.jsonl predictions.jsonl');
  process.exit(2);
}
const rows = (p) =>
  readFileSync(p, 'utf8').split('\n')
    .map((l, i) => [l, i + 1]).filter(([l]) => l.trim())
    .map(([l, line]) => {
      try { return JSON.parse(l); } catch {
        console.error(`REJECTED: ${p}:${line} is not valid JSON`);
        process.exit(2);
      }
    });
const fixtures = rows(fixturesPath);

const norm = (s) => String(s ?? '').trim().toLowerCase();
const normSet = (list) => new Set((Array.isArray(list) ? list : []).map(norm).filter(Boolean));
const ratio = (num, den) => (den > 0 ? num / den : null);
// F1 is 0 whenever there are no true positives — a class the
// model never gets right (or never predicts) drags the macro
// average down instead of vanishing from it.
const f1 = (precision, recall, tp) => {
  if (tp === 0) return 0;
  if (precision === null || recall === null || precision + recall === 0) return 0;
  return (2 * precision * recall) / (precision + recall);
};

// Wilson score interval for a binomial proportion (exact match).
export function wilsonInterval(successes, n, z = 1.96) {
  if (!n) return null;
  const p = successes / n;
  const den = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / den;
  return {
    successes,
    n,
    rate: p,
    low: Math.max(0, centre - half),
    high: Math.min(1, centre + half),
    z,
  };
}

// Completeness validation. Duplicates and unknown ids are
// always rejected; missing rows are rejected unless
// --allow-partial was passed explicitly for an in-progress run.
const predRows = rows(predictionsPath);
const labelledForCheck = fixtures.filter(
  (f) => !f.needs_labelling && (f.label?.packaging_type || f.label?.materials?.length),
);
const reject = (problems) => {
  console.error('REJECTED: predictions are not a complete, unambiguous benchmark file:');
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('Fix the file (one row per labelled fixture per provider); ' +
    'use --allow-partial only to score a run still in progress.');
  process.exit(2);
};
const problems = [];
const fixtureIds = new Set();
for (const f of fixtures) {
  if (!f || typeof f.id !== 'string' || !f.id) problems.push('fixture row without a string id');
  else if (fixtureIds.has(f.id)) problems.push(`duplicate fixture id: ${f.id}`);
  else fixtureIds.add(f.id);
}
const labelledIds = new Set(labelledForCheck.map((f) => f.id));
const seenPredKeys = new Map();
const duplicateIds = [];
const unknownIds = [];
const providersPresent = new Set();
for (const [i, r] of predRows.entries()) {
  if (!r || typeof r.id !== 'string' || !r.id) {
    problems.push(`prediction row ${i + 1} without a string id`);
    continue;
  }
  const provider = norm(r.provider) || '(none)';
  providersPresent.add(provider);
  const key = `${r.id}\u0000${provider}`;
  if (seenPredKeys.has(key)) duplicateIds.push(`${r.id} (${provider})`);
  else seenPredKeys.set(key, r);
  if (!labelledIds.has(r.id)) unknownIds.push(r.id);
}
if (duplicateIds.length) {
  problems.push(`${duplicateIds.length} duplicate prediction row(s) for the same id+provider: ` +
    `${[...new Set(duplicateIds)].slice(0, 10).join(', ')}${duplicateIds.length > 10 ? ', …' : ''}`);
}
if (unknownIds.length) {
  problems.push(`${unknownIds.length} prediction row(s) with no labelled fixture: ` +
    `${[...new Set(unknownIds)].slice(0, 10).join(', ')}${unknownIds.length > 10 ? ', …' : ''}`);
}
// Missing = labelled fixture with no row from a provider that
// is present in the file (each provider must cover the set).
const missingByProvider = {};
for (const provider of providersPresent) {
  const covered = new Set(predRows
    .filter((r) => (norm(r.provider) || '(none)') === provider)
    .map((r) => r.id));
  const missing = [...labelledIds].filter((id) => !covered.has(id));
  if (missing.length) missingByProvider[provider] = missing;
}
if (!providersPresent.size && labelledIds.size) {
  missingByProvider['(none)'] = [...labelledIds];
}
const missingTotal = Object.values(missingByProvider).reduce((n, ids) => n + ids.length, 0);
if (missingTotal && !allowPartial) {
  for (const [provider, ids] of Object.entries(missingByProvider)) {
    problems.push(`${ids.length} labelled fixture(s) missing a prediction from ${provider}: ` +
      `${ids.slice(0, 10).join(', ')}${ids.length > 10 ? ', …' : ''}`);
  }
}
if (problems.length) reject(problems);
const deduped = seenPredKeys;
const duplicateRows = 0;
const preds = new Map();
for (const r of deduped.values()) {
  if (!preds.has(r.id)) preds.set(r.id, []);
  preds.get(r.id).push(r);
}

function classify(pred, predMaterials) {
  const status = norm(pred.status);
  if (
    pred.error ||
    pred.provider_failure === true ||
    (typeof pred.http_status === 'number' && pred.http_status >= 400) ||
    ['error', 'failed', 'failure', 'unavailable', 'provider_failure'].includes(status)
  ) {
    return 'provider_failure';
  }
  if (
    pred.uncertain === true ||
    norm(pred.material) === 'unknown' ||
    norm(pred.material) === 'uncertain' ||
    (predMaterials.size > 0 &&
      [...predMaterials].every((m) => ABSTENTION_CLASSES.includes(m)))
  ) {
    return 'uncertain';
  }
  if (predMaterials.size === 0) return 'missing_material';
  return 'valid';
}

function newBucket() {
  return {
    attempted: 0,
    valid: 0,
    correct: 0,
    incorrect: 0,
    uncertain: 0,
    missingMaterial: 0,
    providerFailure: 0,
    missing: 0,
    packagingLabelled: 0,
    packagingCorrect: 0,
    materialExact: 0,
    latencyMs: [],
    latencyValidMs: [],
    models: new Set(),
    // material -> {tp, fp, fn} (support = tp + fn)
    materials: new Map(),
    confusion: {},
    materialConfusion: {},
  };
}

function materialSet(list) {
  return coarse ? coarseMaterialSet(list) : normSet(list);
}

function scoreInto(bucket, fixture, pred) {
  bucket.attempted += 1;
  const gold = norm(fixture.label.packaging_type);
  const got = norm(pred.packaging_type);
  if (gold) {
    bucket.packagingLabelled += 1;
    if (gold === got) bucket.packagingCorrect += 1;
    bucket.confusion[`${gold} -> ${got}`] = (bucket.confusion[`${gold} -> ${got}`] || 0) + 1;
  }

  const goldMaterials = materialSet(fixture.label.materials);
  const rawPredMaterials = materialSet(pred.materials);
  const outcome = classify(pred, rawPredMaterials);
  // Only a valid concrete answer makes material claims.
  // Abstentions/failures claim nothing: FN for each gold
  // material, FP for none — in particular never a trash claim.
  const predMaterials = outcome === 'valid' ? rawPredMaterials : new Set();
  const exact =
    outcome === 'valid' &&
    goldMaterials.size === predMaterials.size &&
    [...goldMaterials].every((m) => predMaterials.has(m));
  if (outcome === 'valid') {
    bucket.valid += 1;
    if (exact) {
      bucket.correct += 1;
      bucket.materialExact += 1;
    } else {
      bucket.incorrect += 1;
    }
  } else if (outcome === 'uncertain') bucket.uncertain += 1;
  else if (outcome === 'missing_material') bucket.missingMaterial += 1;
  else bucket.providerFailure += 1;

  // Confusion matrix: gold label(s) -> predicted label(s), with
  // abstention/failure as distinct predicted labels.
  const goldLabel = [...goldMaterials].sort().join('+') || '(none)';
  const predLabel =
    outcome === 'valid'
      ? [...predMaterials].sort().join('+')
      : outcome === 'uncertain'
        ? [...rawPredMaterials].sort().join('+') || 'unknown'
        : outcome === 'missing_material'
          ? 'missing_material'
          : 'provider_failure';
  if (!bucket.materialConfusion[goldLabel]) bucket.materialConfusion[goldLabel] = {};
  bucket.materialConfusion[goldLabel][predLabel] =
    (bucket.materialConfusion[goldLabel][predLabel] || 0) + 1;

  for (const m of new Set([...goldMaterials, ...predMaterials])) {
    const cell = bucket.materials.get(m) || { tp: 0, fp: 0, fn: 0 };
    if (goldMaterials.has(m) && predMaterials.has(m)) cell.tp += 1;
    else if (predMaterials.has(m)) cell.fp += 1;
    else cell.fn += 1;
    bucket.materials.set(m, cell);
  }
  if (pred.model) bucket.models.add(String(pred.model));
  if (typeof pred.latency_ms === 'number' && Number.isFinite(pred.latency_ms)) {
    bucket.latencyMs.push(pred.latency_ms);
    if (outcome === 'valid') bucket.latencyValidMs.push(pred.latency_ms);
  }
}

function summarize(bucket, labelledFixtures, expected = labelledFixtures) {
  const perMaterial = {};
  let microTp = 0, microFp = 0, microFn = 0;
  const f1s = [];
  // With --coarse every TrashNet class is reported even at zero
  // support/predictions, and its F1 (0) counts in the macro.
  const materialNames = new Set(bucket.materials.keys());
  if (coarse) for (const c of TRASHNET_CLASSES) materialNames.add(c);
  for (const material of [...materialNames].sort()) {
    const cell = bucket.materials.get(material) || { tp: 0, fp: 0, fn: 0 };
    const precision = ratio(cell.tp, cell.tp + cell.fp);
    const recall = ratio(cell.tp, cell.tp + cell.fn);
    const score = f1(precision, recall, cell.tp);
    f1s.push(score);
    microTp += cell.tp; microFp += cell.fp; microFn += cell.fn;
    perMaterial[material] = {
      support: cell.tp + cell.fn,
      predicted: cell.tp + cell.fp,
      tp: cell.tp, fp: cell.fp, fn: cell.fn,
      precision, recall, f1: score,
    };
  }
  const microPrecision = ratio(microTp, microTp + microFp);
  const microRecall = ratio(microTp, microTp + microFn);
  const latencySummary = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length
      ? {
          n: sorted.length,
          avg: Math.round(sorted.reduce((sum, v) => sum + v, 0) / sorted.length),
          p50: sorted[Math.floor((sorted.length - 1) / 2)],
          p95: sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)],
        }
      : null;
  };
  // Zero-fill the coarse confusion matrix so absent cells are
  // visibly 0, not missing.
  const materialConfusion = {};
  const goldLabels = coarse
    ? [...new Set([...TRASHNET_CLASSES, ...Object.keys(bucket.materialConfusion)])]
    : Object.keys(bucket.materialConfusion).sort();
  for (const goldLabel of goldLabels) {
    const row = { ...(bucket.materialConfusion[goldLabel] || {}) };
    if (coarse) {
      for (const c of [...TRASHNET_CLASSES, 'unknown', 'uncertain', 'missing_material', 'provider_failure']) {
        if (!(c in row)) row[c] = 0;
      }
    }
    materialConfusion[goldLabel] = Object.fromEntries(
      Object.entries(row).sort(([a], [b]) => a.localeCompare(b)),
    );
  }
  return {
    labelled_fixtures: labelledFixtures,
    // Back-compat: `labelled` used to mean scored rows.
    labelled: bucket.attempted,
    attempted: bucket.attempted,
    // Completed vs all-expected (item 9): completed = rows
    // actually scored; expected = every labelled fixture this
    // bucket should cover; missing = expected - completed.
    completed: bucket.attempted,
    expected,
    missing: Math.max(0, expected - bucket.attempted),
    coverage: ratio(bucket.attempted, expected),
    outcomes: {
      valid: bucket.valid,
      correct: bucket.correct,
      incorrect: bucket.incorrect,
      uncertain: bucket.uncertain,
      missing_material: bucket.missingMaterial,
      provider_failure: bucket.providerFailure,
      missing: Math.max(0, expected - bucket.attempted),
    },
    packaging_accuracy: ratio(bucket.packagingCorrect, bucket.packagingLabelled),
    packaging_labelled: bucket.packagingLabelled,
    // Exact match over every attempted row (abstentions and
    // failures are not exact) and over valid answers only.
    materials_exact_match: ratio(bucket.materialExact, bucket.attempted),
    materials_exact_match_wilson95: wilsonInterval(bucket.materialExact, bucket.attempted),
    // All-expected accuracy: missing rows count as not
    // correct, so a partial run's headline cannot exceed its
    // completion share. Equals materials_exact_match when
    // the file is complete.
    materials_exact_match_all_expected: ratio(bucket.materialExact, expected),
    materials_exact_match_all_expected_wilson95:
      wilsonInterval(bucket.materialExact, expected),
    materials_exact_match_valid: ratio(bucket.materialExact, bucket.valid),
    materials_exact_match_valid_wilson95: wilsonInterval(bucket.materialExact, bucket.valid),
    materials_micro: {
      precision: microPrecision,
      recall: microRecall,
      f1: f1(microPrecision, microRecall, microTp),
    },
    materials_macro_f1: f1s.length ? f1s.reduce((s, v) => s + v, 0) / f1s.length : null,
    materials_macro_classes: f1s.length,
    per_material: perMaterial,
    confusion: bucket.confusion,
    material_confusion: materialConfusion,
    models: [...bucket.models].sort(),
    latency_ms: latencySummary(bucket.latencyMs),
    latency_valid_ms: latencySummary(bucket.latencyValidMs),
  };
}

const labelledFixtures = fixtures.filter(
  (f) => !f.needs_labelling && (f.label?.packaging_type || f.label?.materials?.length),
);
const skipped = fixtures.length - labelledFixtures.length;
const overall = newBucket();
const byProvider = new Map();
// Bucket by provider, not provider:model: provider-failure rows
// carry no model tag, and splitting them into a model-less bucket
// would hide the failures from the provider that made them. The
// models seen are listed in each bucket's summary instead.
const providerKey = (pred) => norm(pred.provider) || null;
// Pre-create provider buckets so `missing` can be counted per
// provider (labelled fixtures that provider never attempted).
for (const pred of deduped.values()) {
  const key = providerKey(pred);
  if (key && !byProvider.has(key)) byProvider.set(key, newBucket());
}
for (const fixture of labelledFixtures) {
  const predRowsForFixture = preds.get(fixture.id);
  if (!predRowsForFixture?.length) {
    overall.missing += 1;
    for (const bucket of byProvider.values()) bucket.missing += 1;
    continue;
  }
  const seenProviders = new Set();
  for (const pred of predRowsForFixture) {
    scoreInto(overall, fixture, pred);
    const key = providerKey(pred);
    if (key) {
      seenProviders.add(key);
      scoreInto(byProvider.get(key), fixture, pred);
    }
  }
  for (const [key, bucket] of byProvider.entries()) {
    if (!seenProviders.has(key)) bucket.missing += 1;
  }
}

console.log(JSON.stringify({
  coarse_materials: coarse,
  prediction_rows: predRows.length,
  duplicate_rows_dropped: duplicateRows,
  completeness: {
    strict: !allowPartial,
    partial: missingTotal > 0,
    labelled_fixtures: labelledIds.size,
    providers: [...providersPresent].sort(),
    missing_by_provider: Object.fromEntries(
      Object.entries(missingByProvider).map(([k, ids]) => [k, ids.length])),
    duplicate_rows: duplicateIds.length,
    unknown_rows: unknownIds.length,
  },
  ...summarize(overall, labelledFixtures.length,
    labelledFixtures.length * Math.max(1, providersPresent.size)),
  skipped_needs_labelling: skipped,
  // Back-compat name; missing predictions are now reported
  // separately above instead of pooled into this count.
  skipped_needs_labelling_or_prediction: skipped,
  ...(byProvider.size
    ? { by_provider: Object.fromEntries([...byProvider.entries()].sort().map(([k, b]) => [k, summarize(b, labelledFixtures.length)])) }
    : {}),
}, null, 2));
