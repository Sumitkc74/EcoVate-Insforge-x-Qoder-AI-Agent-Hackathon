// Score packaging/material predictions against human labels.
//
// Usage: node eval/score.mjs fixtures.jsonl predictions.jsonl
//
// Prediction rows may carry provider fields — {"provider",
// "model", "latency_ms"} — written by scripts/provider-compare.mjs;
// when present, the same headline scores are also broken down
// per provider so Gemini vs Groq is one file, not two runs.
// Materials are scored per material (precision/recall/F1 with
// support) plus micro/macro averages, because exact-match alone
// hides which material is being missed or over-claimed.
// Rows still needing labelling are skipped and counted; every
// score reports its n. No labels are invented here.
import { readFileSync } from 'node:fs';
import { coarseMaterialSet } from './coarse.mjs';

const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const coarse = process.argv.includes('--coarse');
const [fixturesPath, predictionsPath] = positional;
if (!fixturesPath || !predictionsPath) {
  console.error('usage: node eval/score.mjs [--coarse] fixtures.jsonl predictions.jsonl');
  process.exit(2);
}
const rows = (p) =>
  readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const fixtures = rows(fixturesPath);
// Multiple rows per id are allowed (one per provider): every row
// is scored, headline numbers pool all rows, by_provider splits.
const preds = new Map();
for (const r of rows(predictionsPath)) {
  if (!preds.has(r.id)) preds.set(r.id, []);
  preds.get(r.id).push(r);
}

const norm = (s) => String(s ?? '').trim().toLowerCase();
const normSet = (list) => new Set((Array.isArray(list) ? list : []).map(norm).filter(Boolean));
const ratio = (num, den) => (den > 0 ? num / den : null);
const f1 = (precision, recall) =>
  precision === null || recall === null || precision + recall === 0
    ? null
    : (2 * precision * recall) / (precision + recall);

function newBucket() {
  return {
    labelled: 0,
    packagingLabelled: 0,
    packagingCorrect: 0,
    materialExact: 0,
    latencyMs: [],
    // material -> {tp, fp, fn} (support = tp + fn)
    materials: new Map(),
    confusion: {},
  };
}

function scoreInto(bucket, fixture, pred) {
  bucket.labelled += 1;
  // Packaging accuracy only over rows that carry a packaging
  // label (TrashNet fixtures have materials only).
  const gold = norm(fixture.label.packaging_type);
  const got = norm(pred.packaging_type);
  if (gold) {
    bucket.packagingLabelled += 1;
    if (gold === got) bucket.packagingCorrect += 1;
    bucket.confusion[`${gold} -> ${got}`] = (bucket.confusion[`${gold} -> ${got}`] || 0) + 1;
  }

  const goldMaterials = coarse ? coarseMaterialSet(fixture.label.materials) : normSet(fixture.label.materials);
  const predMaterials = coarse ? coarseMaterialSet(pred.materials) : normSet(pred.materials);
  if (
    goldMaterials.size === predMaterials.size &&
    [...goldMaterials].every((m) => predMaterials.has(m))
  ) {
    bucket.materialExact += 1;
  }
  for (const m of new Set([...goldMaterials, ...predMaterials])) {
    const cell = bucket.materials.get(m) || { tp: 0, fp: 0, fn: 0 };
    if (goldMaterials.has(m) && predMaterials.has(m)) cell.tp += 1;
    else if (predMaterials.has(m)) cell.fp += 1;
    else cell.fn += 1;
    bucket.materials.set(m, cell);
  }
  if (typeof pred.latency_ms === 'number' && Number.isFinite(pred.latency_ms)) {
    bucket.latencyMs.push(pred.latency_ms);
  }
}

function summarize(bucket) {
  const perMaterial = {};
  let microTp = 0, microFp = 0, microFn = 0;
  const f1s = [];
  for (const [material, cell] of [...bucket.materials.entries()].sort()) {
    const precision = ratio(cell.tp, cell.tp + cell.fp);
    const recall = ratio(cell.tp, cell.tp + cell.fn);
    const score = f1(precision, recall);
    if (score !== null) f1s.push(score);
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
  const latencies = [...bucket.latencyMs].sort((a, b) => a - b);
  return {
    labelled: bucket.labelled,
    packaging_accuracy: ratio(bucket.packagingCorrect, bucket.packagingLabelled),
    packaging_labelled: bucket.packagingLabelled,
    materials_exact_match: ratio(bucket.materialExact, bucket.labelled),
    materials_micro: {
      precision: microPrecision,
      recall: microRecall,
      f1: f1(microPrecision, microRecall),
    },
    materials_macro_f1: f1s.length ? f1s.reduce((s, v) => s + v, 0) / f1s.length : null,
    per_material: perMaterial,
    confusion: bucket.confusion,
    latency_ms: latencies.length
      ? {
          n: latencies.length,
          avg: Math.round(latencies.reduce((s, v) => s + v, 0) / latencies.length),
          p50: latencies[Math.floor((latencies.length - 1) / 2)],
          p95: latencies[Math.min(latencies.length - 1, Math.ceil(0.95 * latencies.length) - 1)],
        }
      : null,
  };
}

const overall = newBucket();
const byProvider = new Map();
let skipped = 0;
for (const fixture of fixtures) {
  if (fixture.needs_labelling || !(fixture.label?.packaging_type || fixture.label?.materials?.length)) { skipped += 1; continue; }
  const predRows = preds.get(fixture.id);
  if (!predRows?.length) { skipped += 1; continue; }
  for (const pred of predRows) {
    scoreInto(overall, fixture, pred);
    const provider = norm(pred.provider) || null;
    if (provider) {
      const key = pred.model ? `${provider}:${pred.model}` : provider;
      if (!byProvider.has(key)) byProvider.set(key, newBucket());
      scoreInto(byProvider.get(key), fixture, pred);
    }
  }
}

console.log(JSON.stringify({
  coarse_materials: coarse,
  ...summarize(overall),
  skipped_needs_labelling_or_prediction: skipped,
  ...(byProvider.size
    ? { by_provider: Object.fromEntries([...byProvider.entries()].sort().map(([k, b]) => [k, summarize(b)])) }
    : {}),
}, null, 2));
