// Paired prompt-version regression comparison.
//
//   node eval/compare-prompt-versions.mjs [--coarse]
//     [--baseline-label NAME] [--candidate-label NAME]
//     [--require-provenance]
//     fixtures.jsonl baseline-predictions.jsonl candidate-predictions.jsonl
//
// Both prediction files must be complete for the SAME labelled
// fixtures — missing, duplicate, or unknown rows in either file
// are rejected (exit 2), exactly as in eval/score.mjs, because a
// paired comparison on different denominators is meaningless.
// There is deliberately no --allow-partial here: finish both
// runs, then compare.
//
// Reports, paired by fixture id: exact match for each version
// (Wilson 95% CI), the difference, the 2x2 table (both correct /
// baseline only / candidate only / both wrong), an exact
// two-sided McNemar p-value on the discordant pairs, per-class
// recall for each version, outcome counts, and the regression /
// improvement id lists. A difference whose discordant pairs are
// few is noise, not a regression verdict — the p-value and the
// counts say which.
//
// Provenance is read from each file's <predictions>.run.json
// sidecar when present (provider, model, prompt_version,
// deployed_commit, run_date/date) and from the rows' own
// provider/model tags. Warnings are emitted when prompt versions
// are missing or identical, or models differ (then the delta is
// not attributable to the prompt alone). --require-provenance
// turns those warnings into a rejection.
import { existsSync, readFileSync } from 'node:fs';
import { coarseMaterialSet, ABSTENTION_CLASSES } from './coarse.mjs';

const argv = process.argv.slice(2);
const coarse = argv.includes('--coarse');
const requireProvenance = argv.includes('--require-provenance');
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
};
const baselineLabel = opt('--baseline-label') || 'baseline';
const candidateLabel = opt('--candidate-label') || 'candidate';
const positional = argv.filter((a, i) =>
  !a.startsWith('--') && argv[i - 1] !== '--baseline-label' && argv[i - 1] !== '--candidate-label');
const [fixturesPath, baselinePath, candidatePath] = positional;
if (!fixturesPath || !baselinePath || !candidatePath) {
  console.error('usage: node eval/compare-prompt-versions.mjs [--coarse] ' +
    '[--baseline-label NAME] [--candidate-label NAME] [--require-provenance] ' +
    'fixtures.jsonl baseline-predictions.jsonl candidate-predictions.jsonl');
  process.exit(2);
}

const norm = (s) => String(s ?? '').trim().toLowerCase();
const readJsonl = (p) => readFileSync(p, 'utf8').split('\n')
  .map((l, i) => [l, i + 1]).filter(([l]) => l.trim())
  .map(([l, line]) => {
    try { return JSON.parse(l); } catch {
      console.error(`REJECTED: ${p}:${line} is not valid JSON`);
      process.exit(2);
    }
  });

const fixtures = readJsonl(fixturesPath).filter(
  (f) => !f.needs_labelling && (f.label?.packaging_type || f.label?.materials?.length));
const fixtureById = new Map();
const problems = [];
for (const f of fixtures) {
  if (!f || typeof f.id !== 'string' || !f.id) problems.push('fixture row without a string id');
  else if (fixtureById.has(f.id)) problems.push(`duplicate fixture id: ${f.id}`);
  else fixtureById.set(f.id, f);
}

function loadPredictions(path, label) {
  const rows = readJsonl(path);
  const byId = new Map();
  const duplicates = [];
  const unknown = [];
  for (const [i, r] of rows.entries()) {
    if (!r || typeof r.id !== 'string' || !r.id) {
      problems.push(`${label}: prediction row ${i + 1} without a string id`);
      continue;
    }
    if (byId.has(r.id)) duplicates.push(r.id);
    else byId.set(r.id, r);
    if (!fixtureById.has(r.id)) unknown.push(r.id);
  }
  if (duplicates.length) {
    problems.push(`${label}: ${duplicates.length} duplicate prediction row(s): ` +
      [...new Set(duplicates)].slice(0, 10).join(', '));
  }
  if (unknown.length) {
    problems.push(`${label}: ${unknown.length} prediction row(s) with no labelled fixture: ` +
      [...new Set(unknown)].slice(0, 10).join(', '));
  }
  const missing = [...fixtureById.keys()].filter((id) => !byId.has(id));
  if (missing.length) {
    problems.push(`${label}: ${missing.length} labelled fixture(s) missing a prediction: ` +
      `${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', …' : ''} ` +
      '(paired comparison needs both runs complete)');
  }
  const providers = [...new Set(rows.map((r) => norm(r.provider)).filter(Boolean))];
  const models = [...new Set(rows.map((r) => String(r.model ?? '')).filter(Boolean))];
  if (providers.length > 1) {
    problems.push(`${label}: multiple providers in one file (${providers.join(', ')}); ` +
      'compare one provider per file');
  }
  return { byId, rows, providers, models };
}

const baseline = loadPredictions(baselinePath, baselineLabel);
const candidate = loadPredictions(candidatePath, candidateLabel);
if (problems.length) {
  console.error('REJECTED: cannot pair these prediction files:');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(2);
}

function provenance(path, loaded) {
  // Sidecars are <predictions>.run.json; one historical file
  // dropped the .jsonl (predictions-...20261226.run.json).
  const sidecarPath = [`${path}.run.json`, path.replace(/\.jsonl$/, '.run.json')]
    .find((candidate) => existsSync(candidate)) ?? null;
  let sidecar = null;
  if (sidecarPath) {
    try { sidecar = JSON.parse(readFileSync(sidecarPath, 'utf8')); } catch { sidecar = null; }
  }
  return {
    path,
    sidecar: sidecar ? sidecarPath : null,
    provider: sidecar?.provider ?? loaded.providers[0] ?? null,
    model: sidecar?.model ?? loaded.models[0] ?? null,
    prompt_version: sidecar?.prompt_version ?? sidecar?.promptVersion ?? null,
    deployed_commit: sidecar?.deployed_commit ?? null,
    date: sidecar?.run_date ?? sidecar?.date ?? null,
  };
}
const baselineProv = provenance(baselinePath, baseline);
const candidateProv = provenance(candidatePath, candidate);
const warnings = [];
if (!baselineProv.prompt_version || !candidateProv.prompt_version) {
  warnings.push('prompt_version missing from at least one sidecar; ' +
    'the two prompts are identified by file/label only, not by a recorded version');
} else if (baselineProv.prompt_version === candidateProv.prompt_version) {
  warnings.push(`both runs record prompt_version "${baselineProv.prompt_version}"; ` +
    'this is a re-run comparison, not a prompt change');
}
if (baselineProv.model && candidateProv.model && baselineProv.model !== candidateProv.model) {
  warnings.push(`models differ (${baselineProv.model} vs ${candidateProv.model}); ` +
    'the delta is not attributable to the prompt alone');
}
if (baselineProv.provider && candidateProv.provider &&
    norm(baselineProv.provider) !== norm(candidateProv.provider)) {
  warnings.push(`providers differ (${baselineProv.provider} vs ${candidateProv.provider}); ` +
    'the delta is not attributable to the prompt alone');
}
if (requireProvenance && warnings.length) {
  console.error('REJECTED (--require-provenance):');
  for (const warning of warnings) console.error(`  - ${warning}`);
  process.exit(2);
}

const materialSet = (list) => coarse
  ? coarseMaterialSet(list)
  : new Set((Array.isArray(list) ? list : []).map(norm).filter(Boolean));
function outcome(pred) {
  const materials = materialSet(pred.materials);
  const status = norm(pred.status);
  if (pred.error || pred.provider_failure === true ||
      (typeof pred.http_status === 'number' && pred.http_status >= 400) ||
      ['error', 'failed', 'failure', 'unavailable', 'provider_failure'].includes(status)) {
    return 'provider_failure';
  }
  if (pred.uncertain === true || norm(pred.material) === 'unknown' ||
      norm(pred.material) === 'uncertain' ||
      (materials.size > 0 && [...materials].every((m) => ABSTENTION_CLASSES.includes(m)))) {
    return 'uncertain';
  }
  if (materials.size === 0) return 'missing_material';
  return 'valid';
}
function isExact(fixture, pred) {
  if (outcome(pred) !== 'valid') return false;
  const gold = materialSet(fixture.label.materials);
  const got = materialSet(pred.materials);
  return gold.size === got.size && [...gold].every((m) => got.has(m));
}
function wilson(successes, n) {
  if (!n) return null;
  const z = 1.96, p = successes / n, den = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / den;
  return { successes, n, rate: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}
// Exact two-sided McNemar: discordant pairs b (baseline only
// correct) and c (candidate only correct); under H0 the split
// is Binomial(b + c, 0.5).
export function mcnemarExactP(b, c) {
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  let term = Math.pow(0.5, n);
  let sum = term;
  for (let i = 1; i <= k; i += 1) {
    term *= (n - i + 1) / i;
    sum += term;
  }
  return Math.min(1, 2 * sum);
}

const n = fixtureById.size;
let bothCorrect = 0, baselineOnly = 0, candidateOnly = 0, bothWrong = 0;
const regressions = [];
const improvements = [];
const perClass = new Map();
const outcomes = {
  baseline: { valid: 0, uncertain: 0, missing_material: 0, provider_failure: 0 },
  candidate: { valid: 0, uncertain: 0, missing_material: 0, provider_failure: 0 },
};
for (const [id, fixture] of fixtureById) {
  const bPred = baseline.byId.get(id);
  const cPred = candidate.byId.get(id);
  outcomes.baseline[outcome(bPred)] += 1;
  outcomes.candidate[outcome(cPred)] += 1;
  const bOk = isExact(fixture, bPred);
  const cOk = isExact(fixture, cPred);
  if (bOk && cOk) bothCorrect += 1;
  else if (bOk) { baselineOnly += 1; regressions.push(id); }
  else if (cOk) { candidateOnly += 1; improvements.push(id); }
  else bothWrong += 1;
  for (const material of materialSet(fixture.label.materials)) {
    const cell = perClass.get(material) ||
      { support: 0, baselineCorrect: 0, candidateCorrect: 0 };
    cell.support += 1;
    // Per-class recall here is exact-match recall for fixtures
    // whose gold set contains the class (single-label coarse
    // sets: plain per-class recall).
    if (bOk) cell.baselineCorrect += 1;
    if (cOk) cell.candidateCorrect += 1;
    perClass.set(material, cell);
  }
}
const baselineCorrect = bothCorrect + baselineOnly;
const candidateCorrect = bothCorrect + candidateOnly;
console.log(JSON.stringify({
  coarse_materials: coarse,
  fixtures: fixturesPath,
  n,
  baseline: { label: baselineLabel, ...baselineProv, exact: wilson(baselineCorrect, n), outcomes: outcomes.baseline },
  candidate: { label: candidateLabel, ...candidateProv, exact: wilson(candidateCorrect, n), outcomes: outcomes.candidate },
  exact_difference_candidate_minus_baseline:
    n ? (candidateCorrect - baselineCorrect) / n : null,
  paired: {
    both_correct: bothCorrect,
    baseline_only_correct: baselineOnly,
    candidate_only_correct: candidateOnly,
    both_wrong: bothWrong,
    discordant: baselineOnly + candidateOnly,
    mcnemar_exact_two_sided_p: mcnemarExactP(baselineOnly, candidateOnly),
  },
  per_class_exact_recall: Object.fromEntries(
    [...perClass.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([material, cell]) => [
      material,
      {
        support: cell.support,
        baseline: cell.support ? cell.baselineCorrect / cell.support : null,
        candidate: cell.support ? cell.candidateCorrect / cell.support : null,
        difference: cell.support
          ? (cell.candidateCorrect - cell.baselineCorrect) / cell.support : null,
      },
    ])),
  regressions: regressions.sort(),
  improvements: improvements.sort(),
  warnings,
}, null, 2));
