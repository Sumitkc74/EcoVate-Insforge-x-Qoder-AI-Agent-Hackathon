// Verification approval-threshold analysis.
//
// Sweeps the approval threshold over labelled verdict cases and
// reports, per threshold:
//   FAR                 illegit approved / illegit
//                       (false accepts: points that should not
//                       have been earned)
//   FRR-failed          legit failed / legit
//                       (hard false rejects; a failed verdict,
//                       not a retryable inconclusive)
//   legit-not-approved  legit not approved / legit
//                       (failed + inconclusive: everyone legit
//                       who did not earn points on this attempt)
//   inconclusive rates  overall, legit-only, illegit-only
//                       (retryable, no points, no failure verdict)
//
// The parametric classifier is the shipped classifyVerifyOutcome
// (src/lib/verify/verify-outcome.ts) with APPROVAL_CONFIDENCE
// replaced by the swept threshold everywhere the constant occurs
// — the strong-match bar, the confident-non-physical blocking
// bar, and the top of the inconclusive band — while
// INCONCLUSIVE_FLOOR (0.5) stays fixed. That is exactly "what if
// the constant were T". Before any number is printed, the
// parametric classifier at the shipped APPROVAL_CONFIDENCE is
// cross-checked against the real classifyVerifyOutcome on every
// input case; a mismatch aborts the run, so the sweep can never
// silently drift from shipped behaviour.
//
// Input schema (JSONL, one case per line; see eval/verify/README.md):
//   {"id": "...", "synthetic": true|false,
//    "ground_truth": "legit"|"illegit", "scenario": "...",
//    "verdict": { ...VerifyVerdictInput fields... }}
// Flat verdict fields at the top level are also accepted, for
// real data assembled from logs. Rows with
// verificationUnavailable=true are counted and excluded from
// every rate denominator: a provider outage is not a verdict.
//
// Default input is the SYNTHETIC set from
// scripts/verify-synthetic.mjs. Its distributions are invented
// assumptions, so its table shows scaffold mechanics only — it
// is NOT calibration and must not be used to pick a threshold.
// For real labelled data: --input <real.jsonl> (same schema,
// synthetic:false). The SYNTHETIC warning header prints whenever
// the input rows are synthetic, whatever file they came from.
//
// Run via tsx so the shipped TypeScript classifier is imported,
// not copied:
//   ./node_modules/.bin/tsx scripts/verify-threshold-analysis.mjs
//   ./node_modules/.bin/tsx scripts/verify-threshold-analysis.mjs --input path/to/real.jsonl
//   ./node_modules/.bin/tsx scripts/verify-threshold-analysis.mjs --self-check
//   ./node_modules/.bin/tsx scripts/verify-threshold-analysis.mjs --json

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_INPUT = resolve(REPO_ROOT, 'eval/verify/synthetic-cases.jsonl');
// 0.50, 0.55, ..., 0.95 — built from integers to avoid float drift.
const GRID = Array.from({ length: 10 }, (_, i) => (50 + 5 * i) / 100);

let shipped;
try {
  shipped = await import('../src/lib/verify/verify-outcome.ts');
} catch (err) {
  console.error('Could not import src/lib/verify/verify-outcome.ts.');
  console.error('Run this script via tsx: ./node_modules/.bin/tsx scripts/verify-threshold-analysis.mjs');
  console.error(String(err && err.message ? err.message : err));
  process.exit(2);
}
const { classifyVerifyOutcome, APPROVAL_CONFIDENCE, INCONCLUSIVE_FLOOR } = shipped;

// Shipped logic with APPROVAL_CONFIDENCE replaced by `threshold`.
// Returns the outcome only; reason codes do not affect any rate.
// Cross-checked against classifyVerifyOutcome at the shipped
// threshold on every run (and exhaustively in --self-check).
export function classifyParametric(verdict, threshold) {
  if (verdict.verificationUnavailable) return 'unavailable';
  const confidence = Math.min(1, Math.max(0, verdict.projectMatchConfidence));
  const nonPhysical = !verdict.physicalScene && verdict.physicalSceneConfidence >= threshold;
  const possiblyNonPhysical =
    !verdict.physicalScene && verdict.physicalSceneConfidence >= INCONCLUSIVE_FLOOR && !nonPhysical;
  const strongMatch = verdict.projectMatch && confidence >= threshold;

  if (strongMatch && verdict.codeOk && !nonPhysical && !possiblyNonPhysical) return 'approved';
  if (nonPhysical) return 'failed';
  const uncertainMatch =
    (confidence >= INCONCLUSIVE_FLOOR && confidence < threshold)
    || (verdict.projectMatch && confidence < INCONCLUSIVE_FLOOR)
    || (!verdict.projectMatch && confidence >= threshold);
  if (uncertainMatch || possiblyNonPhysical) return 'inconclusive';
  return 'failed';
}

const VERDICT_BOOLEANS = ['projectMatch', 'codeVisible', 'codeOk', 'physicalScene'];
const VERDICT_CONFIDENCES = ['projectMatchConfidence', 'physicalSceneConfidence'];

export function parseCases(text, sourceName) {
  const cases = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    const where = `${sourceName}:${i + 1}`;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`${where}: not valid JSON`); }
    if (row.ground_truth !== 'legit' && row.ground_truth !== 'illegit') {
      throw new Error(`${where}: ground_truth must be "legit" or "illegit"`);
    }
    const v = row.verdict && typeof row.verdict === 'object' ? row.verdict : row;
    const verdict = {};
    for (const k of VERDICT_BOOLEANS) {
      if (typeof v[k] !== 'boolean') throw new Error(`${where}: verdict.${k} must be a boolean`);
      verdict[k] = v[k];
    }
    for (const k of VERDICT_CONFIDENCES) {
      if (typeof v[k] !== 'number' || !(v[k] >= 0 && v[k] <= 1)) {
        throw new Error(`${where}: verdict.${k} must be a number in [0,1]`);
      }
      verdict[k] = v[k];
    }
    if (v.verificationUnavailable !== undefined && typeof v.verificationUnavailable !== 'boolean') {
      throw new Error(`${where}: verdict.verificationUnavailable must be a boolean`);
    }
    verdict.verificationUnavailable = v.verificationUnavailable === true;
    cases.push({
      id: typeof row.id === 'string' ? row.id : `line-${i + 1}`,
      synthetic: row.synthetic === true || row.source === 'synthetic',
      ground_truth: row.ground_truth,
      scenario: typeof row.scenario === 'string' ? row.scenario : null,
      verdict,
    });
  }
  if (cases.length === 0) throw new Error(`${sourceName}: no cases found`);
  return cases;
}

export function crossCheck(cases) {
  const mismatches = [];
  for (const c of cases) {
    const parametric = classifyParametric(c.verdict, APPROVAL_CONFIDENCE);
    const real = classifyVerifyOutcome(c.verdict).outcome;
    if (parametric !== real) mismatches.push({ id: c.id, parametric, shipped: real });
  }
  return mismatches;
}

const rate = (num, den) => (den === 0 ? null : num / den);
const round6 = (x) => (x === null ? null : Math.round(x * 1e6) / 1e6);

export function analyse(cases, grid = GRID) {
  const usable = cases.filter((c) => !c.verdict.verificationUnavailable);
  const legit = usable.filter((c) => c.ground_truth === 'legit');
  const illegit = usable.filter((c) => c.ground_truth === 'illegit');
  const count = (rows, outcome, t) =>
    rows.filter((c) => classifyParametric(c.verdict, t) === outcome).length;

  const thresholds = grid.map((t) => {
    const counts = {
      legit: {
        approved: count(legit, 'approved', t),
        inconclusive: count(legit, 'inconclusive', t),
        failed: count(legit, 'failed', t),
      },
      illegit: {
        approved: count(illegit, 'approved', t),
        inconclusive: count(illegit, 'inconclusive', t),
        failed: count(illegit, 'failed', t),
      },
    };
    return {
      threshold: t,
      far: round6(rate(counts.illegit.approved, illegit.length)),
      frr_failed: round6(rate(counts.legit.failed, legit.length)),
      legit_not_approved: round6(rate(legit.length - counts.legit.approved, legit.length)),
      inconclusive_rate: round6(rate(
        counts.legit.inconclusive + counts.illegit.inconclusive, usable.length,
      )),
      inconclusive_legit: round6(rate(counts.legit.inconclusive, legit.length)),
      inconclusive_illegit: round6(rate(counts.illegit.inconclusive, illegit.length)),
      counts,
    };
  });

  return {
    n: cases.length,
    n_usable: usable.length,
    n_unavailable_excluded: cases.length - usable.length,
    n_legit: legit.length,
    n_illegit: illegit.length,
    thresholds,
  };
}

function pct(x) {
  return x === null ? '   n/a' : `${(x * 100).toFixed(1).padStart(5)}%`;
}

function printReport(summary, { inputPath, syntheticCount, mismatches }) {
  const synthetic = syntheticCount > 0;
  if (synthetic) {
    console.log('================================================================');
    console.log('SYNTHETIC INPUT — invented distributions, NOT calibration.');
    console.log('These rates show scaffold mechanics only. They do not estimate');
    console.log('real false-accept/false-reject rates and must not be used to');
    console.log('pick or justify an approval threshold. See eval/verify/README.md.');
    if (syntheticCount < summary.n) {
      console.log(`WARNING: mixed input — ${syntheticCount}/${summary.n} rows are synthetic.`);
    }
    console.log('================================================================');
  }
  console.log(`input: ${inputPath}`);
  console.log(
    `cases: ${summary.n} (${summary.n_legit} legit / ${summary.n_illegit} illegit usable`
    + `${summary.n_unavailable_excluded ? `, ${summary.n_unavailable_excluded} unavailable excluded` : ''})`,
  );
  console.log(
    `cross-check: parametric @ shipped APPROVAL_CONFIDENCE=${APPROVAL_CONFIDENCE} `
    + `vs classifyVerifyOutcome on ${summary.n} cases: ${mismatches.length} mismatches`,
  );
  console.log('');
  console.log(' thr    FAR  FRR-failed  legit-not-appr  inconcl  inconcl-legit  inconcl-illegit  approved L/I');
  for (const r of summary.thresholds) {
    const marker = r.threshold === APPROVAL_CONFIDENCE ? ' <- shipped' : '';
    console.log(
      `${r.threshold.toFixed(2)}  ${pct(r.far)}      ${pct(r.frr_failed)}          ${pct(r.legit_not_approved)}`
      + `   ${pct(r.inconclusive_rate)}        ${pct(r.inconclusive_legit)}          ${pct(r.inconclusive_illegit)}`
      + `      ${r.counts.legit.approved}/${r.counts.illegit.approved}${marker}`,
    );
  }
  console.log('');
  console.log('FAR = illegit approved/illegit. FRR-failed = legit failed/legit.');
  console.log('legit-not-approved includes inconclusive (retryable, no points).');
}

function selfCheck() {
  const failures = [];
  const check = (name, cond) => {
    console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
    if (!cond) failures.push(name);
  };

  check('grid is 0.50..0.95 step 0.05 (10 points)',
    GRID.length === 10 && GRID[0] === 0.5 && GRID[9] === 0.95
    && GRID.every((t, i) => i === 0 || Math.abs(t - GRID[i - 1] - 0.05) < 1e-9));
  check(`shipped APPROVAL_CONFIDENCE is 0.85 (got ${APPROVAL_CONFIDENCE}); if this changed, revisit the scaffold`,
    APPROVAL_CONFIDENCE === 0.85);
  check(`INCONCLUSIVE_FLOOR is 0.5 (got ${INCONCLUSIVE_FLOOR})`, INCONCLUSIVE_FLOOR === 0.5);

  // Exhaustive cross-check: parametric at the shipped threshold
  // must equal the shipped classifier on every boolean combo and
  // confidence around both band edges — not just on dataset rows.
  const confs = [0, 0.25, 0.49, 0.5, 0.7, 0.849, 0.85, 0.851, 0.9, 1];
  const physConfs = [0, 0.49, 0.5, 0.7, 0.849, 0.85, 0.95, 1];
  let combos = 0;
  let mismatches = 0;
  for (const projectMatch of [false, true])
    for (const codeVisible of [false, true])
      for (const codeOk of [false, true])
        for (const physicalScene of [false, true])
          for (const projectMatchConfidence of confs)
            for (const physicalSceneConfidence of physConfs) {
              const verdict = {
                projectMatch, projectMatchConfidence, codeVisible, codeOk,
                physicalScene, physicalSceneConfidence, verificationUnavailable: false,
              };
              combos += 1;
              if (classifyParametric(verdict, APPROVAL_CONFIDENCE)
                !== classifyVerifyOutcome(verdict).outcome) mismatches += 1;
            }
  check(`parametric @ ${APPROVAL_CONFIDENCE} equals shipped classifier on ${combos} exhaustive combos`,
    mismatches === 0);
  const outage = {
    projectMatch: false, projectMatchConfidence: 0, codeVisible: false, codeOk: false,
    physicalScene: true, physicalSceneConfidence: 0, verificationUnavailable: true,
  };
  check('unavailable verdict classifies unavailable at every grid threshold',
    GRID.every((t) => classifyParametric(outage, t) === 'unavailable'));

  // Hand-computed metrics on a tiny known set.
  const mk = (ground_truth, verdict) => ({
    id: 'x', synthetic: false, ground_truth, scenario: null,
    verdict: { verificationUnavailable: false, ...verdict },
  });
  const strong = {
    projectMatch: true, projectMatchConfidence: 0.9, codeVisible: true,
    codeOk: true, physicalScene: true, physicalSceneConfidence: 0.9,
  };
  const tiny = [
    mk('legit', strong), // approved at 0.85
    mk('legit', { ...strong, projectMatchConfidence: 0.7 }), // inconclusive at 0.85
    mk('legit', { ...strong, projectMatch: false, projectMatchConfidence: 0.2 }), // failed
    mk('legit', { ...strong, verificationUnavailable: true }), // excluded
    mk('illegit', strong), // false accept at 0.85
    mk('illegit', { ...strong, codeOk: false }), // failed (code)
  ];
  const at85 = analyse(tiny, [0.85]).thresholds[0];
  check('tiny set: unavailable excluded from denominators',
    analyse(tiny, [0.85]).n_unavailable_excluded === 1 && at85.counts.legit.approved === 1);
  check('tiny set @0.85: FAR=1/2, FRR-failed=1/3, legit-not-approved=2/3',
    at85.far === 0.5 && Math.abs(at85.frr_failed - 1 / 3) < 1e-6
    && Math.abs(at85.legit_not_approved - 2 / 3) < 1e-6);
  check('tiny set @0.85: inconclusive 1/5 overall, 1/3 legit, 0 illegit',
    Math.abs(at85.inconclusive_rate - 0.2) < 1e-6
    && Math.abs(at85.inconclusive_legit - 1 / 3) < 1e-6
    && at85.inconclusive_illegit === 0);

  // Schema validation rejects bad rows with a line number.
  let rejected = false;
  try {
    parseCases('{"ground_truth":"maybe","verdict":{}}\n', 'test');
  } catch (err) { rejected = /test:1/.test(err.message); }
  check('parseCases rejects bad ground_truth with line number', rejected);
  const flat = parseCases(JSON.stringify({
    ground_truth: 'legit', projectMatch: true, projectMatchConfidence: 0.9,
    codeVisible: true, codeOk: true, physicalScene: true, physicalSceneConfidence: 0.9,
  }), 'test');
  check('parseCases accepts flat verdict fields (real-log format)',
    flat.length === 1 && flat[0].verdict.codeOk === true && flat[0].synthetic === false);

  // On the default (synthetic) input: cross-check clean, and
  // approvals shrink monotonically as the threshold rises (FAR
  // and legit approvals can only fall; legit-not-approved can
  // only rise). FRR-failed is NOT asserted monotonic: raising the
  // threshold converts some failed verdicts to inconclusive.
  const cases = parseCases(readFileSync(DEFAULT_INPUT, 'utf8'), DEFAULT_INPUT);
  check(`cross-check clean on default input (${cases.length} cases)`, crossCheck(cases).length === 0);
  const sweep = analyse(cases).thresholds;
  check('FAR non-increasing across the grid',
    sweep.every((r, i) => i === 0 || r.far <= sweep[i - 1].far));
  check('legit-not-approved non-decreasing across the grid',
    sweep.every((r, i) => i === 0 || r.legit_not_approved >= sweep[i - 1].legit_not_approved));
  check('counts sum to denominators at every threshold', sweep.every((r) =>
    r.counts.legit.approved + r.counts.legit.inconclusive + r.counts.legit.failed
      === analyse(cases).n_legit
    && r.counts.illegit.approved + r.counts.illegit.inconclusive + r.counts.illegit.failed
      === analyse(cases).n_illegit));

  if (failures.length > 0) {
    console.error(`self-check FAILED: ${failures.length} check(s)`);
    process.exit(1);
  }
  console.log('self-check passed');
}

function main(argv) {
  let inputPath = DEFAULT_INPUT;
  let jsonOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--self-check') { selfCheck(); return; }
    if (argv[i] === '--json') { jsonOnly = true; }
    else if (argv[i] === '--input') {
      if (!argv[i + 1]) { console.error('--input needs a path'); process.exit(2); }
      inputPath = resolve(argv[++i]);
    } else { console.error(`unknown argument: ${argv[i]}`); process.exit(2); }
  }

  let cases;
  try {
    cases = parseCases(readFileSync(inputPath, 'utf8'), inputPath);
  } catch (err) {
    console.error(`input error: ${err.message}`);
    process.exit(2);
  }

  const mismatches = crossCheck(cases);
  if (mismatches.length > 0) {
    console.error(
      `cross-check FAILED: parametric classifier at shipped threshold `
      + `${APPROVAL_CONFIDENCE} disagrees with classifyVerifyOutcome on `
      + `${mismatches.length}/${cases.length} cases. First mismatches:`,
    );
    for (const m of mismatches.slice(0, 5)) console.error(`  ${m.id}: parametric=${m.parametric} shipped=${m.shipped}`);
    console.error('The scaffold has drifted from shipped behaviour; fix it before trusting any number.');
    process.exit(1);
  }

  const summary = analyse(cases);
  const syntheticCount = cases.filter((c) => c.synthetic).length;
  const jsonSummary = {
    synthetic: syntheticCount > 0,
    synthetic_rows: syntheticCount,
    ...(syntheticCount > 0
      ? { warning: 'SYNTHETIC input: invented distributions, not calibration; do not pick a threshold from these numbers.' }
      : {}),
    input: inputPath,
    shipped_approval_confidence: APPROVAL_CONFIDENCE,
    inconclusive_floor: INCONCLUSIVE_FLOOR,
    cross_check: {
      threshold: APPROVAL_CONFIDENCE,
      cases: cases.length,
      mismatches: mismatches.length,
    },
    ...summary,
  };

  if (!jsonOnly) {
    printReport(summary, { inputPath, syntheticCount, mismatches });
    console.log('');
    console.log('JSON summary:');
  }
  console.log(JSON.stringify(jsonSummary, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
