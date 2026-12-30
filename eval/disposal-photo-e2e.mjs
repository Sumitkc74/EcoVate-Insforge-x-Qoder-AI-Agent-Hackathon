// End-to-end disposal photo benchmark harness (item 6).
//
// What exists today, honestly: online labelled photo sets
// (TrashNet held-out, Garbage v2 indoor, RealWaste) with
// deployed-vision prediction files, but NO independently
// labelled disposal gold per photo and no household photos.
// This harness is the feasible substitute, labelled as such:
//
//   photo -> deployed vision prediction (recorded file)
//         -> production disposal engine (src/lib/disposal.ts,
//            run locally at the current head)
//         -> route/recyclable, schema-validated
//   gold  = coarse-label proxy only: "trash" class ->
//           general_waste/false, other classes ->
//           recycle/true.
//
// The proxy is NOT independent disposal accuracy: it assumes
// every non-trash photo is a clean accepted form and every
// trash photo is general waste (some are specialist/compost),
// and it has no jurisdiction. It measures whether the
// photo->vision->engine chain produces sane, schema-valid
// routes that agree with the coarse label, and it is the
// exact harness an independently labelled set plugs into:
// give --labels a disposal-eval labels file (id,
// gold_route, gold_recyclable, labeller, labelled_at) and the
// same predictions are scored against real gold instead.
//
// Usage (tsx: imports the production TS engine):
//   npx tsx eval/disposal-photo-e2e.mjs \
//     --fixtures eval/fixtures-trashnet-heldout.jsonl \
//     --predictions eval/predictions-gemini-disposal-20261226.jsonl \
//     [--labels eval/disposal-photo/labels.jsonl] \
//     [--jurisdiction seattle] [--allow-partial] \
//     [--out predictions.jsonl]
//
// Prediction rows may carry the physical observation
// (primary_material/secondary_materials/item/construction/
// separability, new prompt) or the legacy materials[] +
// condition; either way disposal is recomputed by the current
// engine, never copied from a recorded route. Provider
// failures / abstentions stay in the denominator: completed
// and all-expected accuracy are both reported, missing and
// failed rows count as not correct all-expected.
import { readFileSync, writeFileSync } from 'node:fs';
import { assessDisposal } from '../src/lib/disposal.ts';
import { validateDisposalOutput } from '../src/lib/disposal-output.ts';
import { disposalRowProblems } from './disposal-schema.mjs';
import { falseRecyclableMetrics } from './disposal-metrics.mjs';
import { independentSetProblems } from './disposal-provenance.mjs';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const fixturesPath = opt('--fixtures');
const predictionsPath = opt('--predictions');
const labelsPath = opt('--labels');
const jurisdiction = opt('--jurisdiction');
const outPath = opt('--out');
const allowPartial = args.includes('--allow-partial');
if (!fixturesPath || !predictionsPath) {
  console.error('usage: npx tsx eval/disposal-photo-e2e.mjs --fixtures <fixtures.jsonl> --predictions <predictions.jsonl> [--labels <labels.jsonl>] [--jurisdiction <id>] [--allow-partial] [--out <file>]');
  process.exit(2);
}
const readJsonl = (path) => readFileSync(path, 'utf8').split('\n')
  .filter((l) => l.trim()).map((l, i) => {
    try { return JSON.parse(l); } catch {
      console.error(`REJECTED: ${path}:${i + 1} is not valid JSON`);
      process.exit(2);
    }
  });

const fixtures = readJsonl(fixturesPath)
  .filter((f) => !f.needs_labelling && f.label?.materials?.length);
const predRows = readJsonl(predictionsPath);
const problems = [];
const preds = new Map();
for (const r of predRows) {
  if (!r || typeof r.id !== 'string' || !r.id) {
    problems.push('prediction row without a string id');
    continue;
  }
  if (preds.has(r.id)) problems.push(`duplicate prediction row: ${r.id}`);
  else preds.set(r.id, r);
}
const fixtureIds = new Set(fixtures.map((f) => f.id));
for (const id of preds.keys()) {
  if (!fixtureIds.has(id)) problems.push(`prediction with no labelled fixture: ${id}`);
}
const missingIds = fixtures.filter((f) => !preds.has(f.id)).map((f) => f.id);
if (missingIds.length && !allowPartial) {
  problems.push(`${missingIds.length} labelled fixture(s) missing a prediction: ${missingIds.slice(0, 10).join(', ')}`);
}

// Gold: independent labels when supplied, else coarse proxy.
let goldById = null;
let goldKind = 'coarse-label-proxy';
if (labelsPath) {
  goldKind = 'independent-labels';
  goldById = new Map();
  for (const l of readJsonl(labelsPath)) {
    // --labels claims independent gold, so full provenance is
    // required per row (blind human, jurisdiction, official
    // source + evidence), not labeller/date alone.
    const provProblems = independentSetProblems([l]);
    if (provProblems.length) {
      problems.push(...provProblems);
      continue;
    }
    for (const problem of disposalRowProblems(l, 'gold_route', 'gold_recyclable')) {
      problems.push(`label ${l.id}: ${problem}`);
    }
    if (goldById.has(l.id)) problems.push(`duplicate label id: ${l.id}`);
    goldById.set(l.id, l);
  }
  for (const f of fixtures) {
    if (!goldById.has(f.id)) problems.push(`fixture ${f.id} has no gold label`);
  }
}
if (problems.length) {
  console.error('REJECTED: e2e disposal benchmark inputs are not scoreable:');
  for (const problem of problems.slice(0, 20)) console.error(`  - ${problem}`);
  if (problems.length > 20) console.error(`  - … and ${problems.length - 20} more problem(s)`);
  process.exit(2);
}

const proxyGold = (fixture) => {
  const coarse = String(fixture.coarse_class
    ?? fixture.label.materials[0] ?? '').toLowerCase();
  return coarse === 'trash'
    ? { gold_route: 'general_waste', gold_recyclable: false }
    : { gold_route: 'recycle', gold_recyclable: true };
};

const outRows = [];
let completed = 0, routeOk = 0, recOk = 0, falseRecyclable = 0;
let goldNonRecyclableCompleted = 0, goldNonRecyclableExpected = 0;
let providerFailures = 0, abstentions = 0;
const confusion = {};
for (const fixture of fixtures) {
  const pred = preds.get(fixture.id);
  const gold = goldById?.get(fixture.id) ?? proxyGold(fixture);
  if (gold.gold_recyclable === false) goldNonRecyclableExpected += 1;
  if (!pred) continue;
  if (gold.gold_recyclable === false) goldNonRecyclableCompleted += 1;
  completed += 1;
  const failed = Boolean(pred.error) || pred.provider_failure === true
    || (typeof pred.http_status === 'number' && pred.http_status >= 400);
  const primary = pred.primary_material
    ?? (Array.isArray(pred.materials) ? pred.materials[0] : null)
    ?? null;
  const itemContext = [
    pred.item,
    pred.construction === 'inseparable_composite'
      ? 'inseparable composite' : null,
    Array.isArray(pred.secondary_materials) && pred.secondary_materials.length
      ? `with ${pred.secondary_materials.join(', ')}` : null,
  ].filter(Boolean).join(', ') || null;
  // Production logic, current head — never the recorded route.
  const assessment = failed
    ? { disposal_recommendation: 'unknown', recyclable: null }
    : assessDisposal(primary, pred.condition ?? null, {
        item: itemContext,
        packagingType: pred.packaging_type ?? null,
        jurisdiction: jurisdiction ?? undefined,
      });
  const schemaProblems = validateDisposalOutput(assessment);
  if (schemaProblems.length) {
    console.error(`REJECTED: engine output for ${fixture.id} failed schema: ${schemaProblems.join('; ')}`);
    process.exit(2);
  }
  if (failed) providerFailures += 1;
  else if (!primary || primary === 'unknown') abstentions += 1;
  if (assessment.disposal_recommendation === gold.gold_route) routeOk += 1;
  if (assessment.recyclable === gold.gold_recyclable) recOk += 1;
  if (assessment.recyclable === true && gold.gold_recyclable === false) {
    falseRecyclable += 1;
  }
  const key = `${gold.gold_route} -> ${assessment.disposal_recommendation}`;
  confusion[key] = (confusion[key] || 0) + 1;
  outRows.push({
    id: fixture.id,
    recyclable: assessment.recyclable,
    disposal_recommendation: assessment.disposal_recommendation,
    gold_route: gold.gold_route,
    gold_recyclable: gold.gold_recyclable,
    gold_kind: goldKind,
  });
}
if (outPath) {
  writeFileSync(outPath, outRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
const expected = fixtures.length;
console.log(JSON.stringify({
  kind: 'online-photo-e2e-disposal',
  gold_kind: goldKind,
  gold_note: goldKind === 'coarse-label-proxy'
    ? 'Proxy gold from the coarse material label only (trash -> general_waste, else recycle). NOT independent disposal accuracy, NOT household performance, no jurisdiction. See docs/eval/disposal-photo-protocol.md.'
    : 'Independent labels supplied via --labels.',
  fixtures: fixturesPath,
  predictions: predictionsPath,
  jurisdiction: jurisdiction ?? null,
  completed,
  expected,
  missing: missingIds.length,
  partial: missingIds.length > 0,
  provider_failures: providerFailures,
  abstentions,
  route_exact_completed: completed ? routeOk / completed : null,
  route_exact_all_expected: expected ? routeOk / expected : null,
  recyclable_exact_completed: completed ? recOk / completed : null,
  recyclable_exact_all_expected: expected ? recOk / expected : null,
  false_recyclable: falseRecyclable,
  // Both denominators, snake_case to match this harness:
  // all items, and gold non-recyclable items only.
  false_recyclable_all_completed:
    falseRecyclableMetrics({ falseRecyclable, completed, expected,
      goldNonRecyclableCompleted, goldNonRecyclableExpected })
      .falseRecyclableAllCompleted,
  false_recyclable_all_expected:
    falseRecyclableMetrics({ falseRecyclable, completed, expected,
      goldNonRecyclableCompleted, goldNonRecyclableExpected })
      .falseRecyclableAllExpected,
  false_recyclable_gold_non_recyclable_completed:
    falseRecyclableMetrics({ falseRecyclable, completed, expected,
      goldNonRecyclableCompleted, goldNonRecyclableExpected })
      .falseRecyclableGoldNonRecyclableCompleted,
  false_recyclable_gold_non_recyclable_expected:
    falseRecyclableMetrics({ falseRecyclable, completed, expected,
      goldNonRecyclableCompleted, goldNonRecyclableExpected })
      .falseRecyclableGoldNonRecyclableExpected,
  confusion,
}, null, 2));
