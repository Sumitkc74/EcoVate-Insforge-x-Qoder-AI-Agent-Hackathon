#!/usr/bin/env node
/**
 * Verification real-photo protocol readiness (point 7).
 *
 * No real labelled verdicts exist yet and this script invents
 * none. It proves the collection machinery is ready and, when
 * a real JSONL file is supplied, validates it against
 * docs/verify-real-photo-protocol.md before anyone quotes a
 * rate from it:
 *
 *   node scripts/verify-protocol-readiness.mjs
 *     # offline readiness: protocol + synthetic scaffold present,
 *     # targets/gates stated, zero real rows claimed
 *   node scripts/verify-protocol-readiness.mjs --input real.jsonl
 *     # validate real rows: schema, synthetic:false, scenario
 *     # names, no photos/codes/user ids/emails in rows, counts
 *     # vs the minimum reporting set (shortfall is reported,
 *     # not hidden). Exit 1 on schema/privacy violations only;
 *     # below-target counts exit 0 with a PRELIMINARY warning.
 *   node scripts/verify-protocol-readiness.mjs --self-check
 *
 * Rates are NOT computed here: that is
 * scripts/verify-threshold-analysis.mjs --input <real.jsonl>
 * (cross-checked against the shipped classifier). This script
 * only answers "is this file collectable/reportable yet".
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Minimum reporting set from docs/verify-real-photo-protocol.md. */
export const TARGETS = {
  completed_with_code: 30,
  completed_uncertain_photo: 20,
  incomplete_project: 15,
  wrong_or_missing_code: 15,
  screen_non_physical: 15,
  ambiguous_illegit: 10,
  wrong_project_right_code: 10,
};
export const LEGIT_SCENARIOS = new Set([
  'completed_with_code', 'completed_uncertain_photo',
]);
/** Fields that must never appear in an eval row (protocol). */
export const FORBIDDEN_FIELDS = [
  'photo', 'photo_url', 'image', 'image_url', 'imageDataUrl',
  'code', 'challenge_code', 'challengeToken', 'user_id',
  'userId', 'email',
];

const VERDICT_FIELDS = [
  'projectMatch', 'projectMatchConfidence', 'codeVisible',
  'codeOk', 'physicalScene', 'physicalSceneConfidence',
  'verificationUnavailable',
];

/** Validate parsed rows. Pure. Returns {errors, warnings, counts}. */
export function validateRealRows(rows) {
  const errors = [];
  const counts = {};
  let unavailable = 0;
  const ids = new Set();
  rows.forEach((row, i) => {
    const at = `row ${i + 1}`;
    if (!row || typeof row !== 'object') { errors.push(`${at}: not an object`); return; }
    if (row.synthetic !== false) {
      errors.push(`${at}: synthetic must be exactly false for real rows (got ${JSON.stringify(row.synthetic)})`);
    }
    if (!['legit', 'illegit'].includes(row.ground_truth)) {
      errors.push(`${at}: ground_truth must be legit|illegit`);
    }
    if (!(row.scenario in TARGETS)) {
      errors.push(`${at}: unknown scenario ${JSON.stringify(row.scenario)} (reuse protocol names; duplicate-check attempts are reported separately, not as verdict rows)`);
    } else {
      counts[row.scenario] = (counts[row.scenario] ?? 0) + 1;
      const expectLegit = LEGIT_SCENARIOS.has(row.scenario);
      if ((row.ground_truth === 'legit') !== expectLegit) {
        errors.push(`${at}: scenario ${row.scenario} is ${expectLegit ? 'legit' : 'illegit'} in the protocol, row says ${row.ground_truth}`);
      }
    }
    for (const f of FORBIDDEN_FIELDS) {
      if (f in row) errors.push(`${at}: forbidden field ${f} (no photos/codes/user ids/emails in eval rows)`);
    }
    if (row.id !== undefined) {
      if (ids.has(row.id)) errors.push(`${at}: duplicate id ${row.id}`);
      ids.add(row.id);
    }
    const v = row.verdict && typeof row.verdict === 'object' ? row.verdict : row;
    for (const f of VERDICT_FIELDS) {
      if (!(f in v)) errors.push(`${at}: verdict field ${f} missing`);
    }
    for (const f of ['projectMatchConfidence', 'physicalSceneConfidence']) {
      if (f in v && !(typeof v[f] === 'number' && v[f] >= 0 && v[f] <= 1)) {
        errors.push(`${at}: ${f} must be a number in [0,1]`);
      }
    }
    if (v.codeOk === true && v.codeVisible !== true) {
      errors.push(`${at}: codeOk implies codeVisible`);
    }
    if (v.verificationUnavailable === true) unavailable += 1;
  });
  const shortfalls = Object.entries(TARGETS)
    .filter(([s, t]) => (counts[s] ?? 0) < t)
    .map(([s, t]) => `${s}: ${counts[s] ?? 0}/${t}`);
  const warnings = [];
  if (shortfalls.length) {
    warnings.push(`PRELIMINARY: below minimum reporting set (${shortfalls.join(', ')}). Counts with Wilson intervals only; do not change APPROVAL_CONFIDENCE on this set.`);
  }
  if (unavailable) {
    warnings.push(`${unavailable} provider-unavailable row(s): counted, excluded from rate denominators.`);
  }
  return { errors, warnings, counts, unavailable, reportable: shortfalls.length === 0 && errors.length === 0 };
}

export function parseJsonl(text) {
  const rows = [];
  const errors = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    try { rows.push(JSON.parse(line)); }
    catch { errors.push(`line ${i + 1}: invalid JSON`); }
  });
  return { rows, errors };
}

function readiness() {
  const checks = [];
  const need = (label, rel, needles = []) => {
    const p = path.join(root, rel);
    const ok = existsSync(p) &&
      needles.every((n) => readFileSync(p, 'utf8').includes(n));
    checks.push([label, ok]);
  };
  need('protocol doc (targets, splits, consent, metrics)',
    'docs/verify-real-photo-protocol.md',
    ['protocol only — no real labelled verdicts exist', 'Minimum reporting set', 'Wilson']);
  need('synthetic scaffold labelled not-calibration',
    'eval/verify/README.md', ['SYNTHETIC DATA — NOT CALIBRATION']);
  need('synthetic generator', 'scripts/verify-synthetic.mjs');
  need('threshold analysis (imports shipped classifier)',
    'scripts/verify-threshold-analysis.mjs');
  let failed = 0;
  for (const [label, ok] of checks) {
    console.log(`${ok ? 'ok' : 'FAIL'} - ${label}`);
    if (!ok) failed += 1;
  }
  console.log('real labelled verdict rows in repo: 0 (none claimed; synthetic 600 are assumptions)');
  console.log(`minimum reporting set: ${Object.entries(TARGETS).map(([s, t]) => `${s}=${t}`).join(', ')} (50 legit + 65 illegit, +20 duplicate-check attempts reported separately)`);
  console.log('next step is collection with consenting participants (protocol doc), then:');
  console.log('  node scripts/verify-protocol-readiness.mjs --input <real.jsonl>');
  console.log('  ./node_modules/.bin/tsx scripts/verify-threshold-analysis.mjs --input <real.jsonl>');
  return failed ? 1 : 0;
}

function selfCheck() {
  const good = {
    id: 'r1', synthetic: false, ground_truth: 'legit',
    scenario: 'completed_with_code',
    verdict: { projectMatch: true, projectMatchConfidence: 0.9, codeVisible: true, codeOk: true, physicalScene: true, physicalSceneConfidence: 0.9, verificationUnavailable: false },
  };
  const cases = [
    ['valid row: no errors, preliminary warning', validateRealRows([good]).errors.length === 0],
    ['synthetic row rejected as real', validateRealRows([{ ...good, synthetic: true }]).errors.length > 0],
    ['missing synthetic flag rejected', validateRealRows([{ ...good, synthetic: undefined }]).errors.length > 0],
    ['photo field rejected', validateRealRows([{ ...good, photo_url: 'x' }]).errors.length > 0],
    ['email field rejected', validateRealRows([{ ...good, email: 'a@b.c' }]).errors.length > 0],
    ['scenario/truth mismatch rejected', validateRealRows([{ ...good, ground_truth: 'illegit' }]).errors.length > 0],
    ['unknown scenario rejected', validateRealRows([{ ...good, scenario: 'whatever' }]).errors.length > 0],
    ['codeOk without codeVisible rejected',
      validateRealRows([{ ...good, verdict: { ...good.verdict, codeVisible: false } }]).errors.length > 0],
    ['full target set is reportable', (() => {
      const rows = [];
      for (const [s, t] of Object.entries(TARGETS)) {
        for (let i = 0; i < t; i += 1) {
          rows.push({ ...good, id: `${s}-${i}`, scenario: s, ground_truth: LEGIT_SCENARIOS.has(s) ? 'legit' : 'illegit' });
        }
      }
      const r = validateRealRows(rows);
      return r.reportable && r.errors.length === 0;
    })()],
  ];
  let failed = 0;
  for (const [label, ok] of cases) {
    console.log(`${ok ? 'ok' : 'FAIL'} - ${label}`);
    if (!ok) failed += 1;
  }
  console.log(failed ? `self-check: ${failed} failure(s)` : 'self-check passed (validator only; no real data involved)');
  return failed ? 1 : 0;
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--self-check')) process.exit(selfCheck());
  const idx = args.indexOf('--input');
  if (idx === -1) {
    if (args.length) { console.error('usage: node scripts/verify-protocol-readiness.mjs [--input real.jsonl | --self-check]'); process.exit(2); }
    process.exit(readiness());
  }
  const file = args[idx + 1];
  if (!file || !existsSync(file)) { console.error(`FAIL - input file not found: ${file ?? '(missing)'}`); process.exit(1); }
  const { rows, errors: parseErrors } = parseJsonl(readFileSync(file, 'utf8'));
  const r = validateRealRows(rows);
  for (const e of [...parseErrors, ...r.errors]) console.error(`FAIL - ${e}`);
  for (const w of r.warnings) console.log(`warning - ${w}`);
  console.log(`rows: ${rows.length}, counts: ${JSON.stringify(r.counts)}, unavailable: ${r.unavailable}, reportable: ${r.reportable}`);
  process.exit(parseErrors.length || r.errors.length ? 1 : 0);
}
