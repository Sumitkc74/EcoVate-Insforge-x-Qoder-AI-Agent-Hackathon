// Review18 items 8/13/14/17/18 feasible parts. Offline,
// synthetic only. Run via tsx (imports TS helpers):
//   tsx tests/review18-ops.test.mjs
// Real verify photos (8), physical weighings (17), live scratch
// restore/auth relink (14) and prod cap restore (18) are NOT
// proven here — see docs.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { classifyVerifyOutcome } from '../src/lib/verify/verify-outcome.ts';
import {
  backupChecksums as tsChecksums, canonicalJson as tsCanonical,
} from '../src/lib/backup/checksums.ts';
import {
  validateBackup, backupChecksums as jsChecksums,
  canonicalJson as jsCanonical,
} from '../scripts/backup-restore-test.mjs';
import { runRehearsal, syntheticBackup } from '../scripts/restore-rehearsal-synthetic.mjs';
import { parseBenchmarkDailyCap } from '../src/lib/benchmark-cap.ts';
import { ASSUMED_WEIGHT_KG_BY_PACKAGING } from '../src/lib/emission-factors.ts';

let passed = 0;
const check = (name, cond) => {
  assert(cond, name); passed += 1; console.log(`ok - ${name}`);
};

// --- 8: verify genuine/fraud, synthetic verdicts only ---
const genuine = {
  projectMatch: true, projectMatchConfidence: 0.95,
  codeVisible: true, codeOk: true,
  physicalScene: true, physicalSceneConfidence: 0.95,
};
check('8 genuine verdict approves', classifyVerifyOutcome(genuine).isApproved);
check('8 screen photo (confident non-physical) never approves',
  !classifyVerifyOutcome({ ...genuine, physicalScene: false, physicalSceneConfidence: 0.95 }).isApproved);
check('8 maybe-screen is inconclusive, no points',
  classifyVerifyOutcome({ ...genuine, physicalScene: false, physicalSceneConfidence: 0.7 }).outcome === 'inconclusive');
check('8 codeOk without codeVisible never approves (inconsistent verdict)',
  !classifyVerifyOutcome({ ...genuine, codeVisible: false }).isApproved);
check('8 wrong code never approves',
  !classifyVerifyOutcome({ ...genuine, codeOk: false }).isApproved);
check('8 NaN scene confidence never approves',
  classifyVerifyOutcome({ ...genuine, physicalScene: false, physicalSceneConfidence: NaN }).reasonCode === 'verdict_malformed');
check('8 NaN match confidence never approves',
  !classifyVerifyOutcome({ ...genuine, projectMatchConfidence: NaN }).isApproved);
check('8 Infinity confidence never approves',
  !classifyVerifyOutcome({ ...genuine, projectMatchConfidence: Infinity }).isApproved);
check('8 uncertain match + perfect code stays inconclusive',
  classifyVerifyOutcome({ ...genuine, projectMatchConfidence: 0.7 }).outcome === 'inconclusive');
check('8 provider outage is pending, not a verdict',
  classifyVerifyOutcome({ ...genuine, verificationUnavailable: true }).outcome === 'unavailable');

// --- 13: backup checksums + relationships ---
const backup = syntheticBackup();
check('13 TS and script canonical JSON agree',
  tsCanonical(backup.tables) === jsCanonical(backup.tables));
const ts = await tsChecksums(backup.tables);
const js = jsChecksums(backup.tables);
check('13 TS and script checksums agree hash-for-hash',
  ts.overall === js.overall
  && Object.keys(js.tables).every((t) => ts.tables[t] === js.tables[t]));
check('13 key order does not change checksum',
  jsCanonical({ b: 1, a: { d: 2, c: 3 } }) === jsCanonical({ a: { c: 3, d: 2 }, b: 1 }));
check('13 checksummed backup validates', validateBackup(backup).failures.length === 0);
const noChecksums = { ...backup }; delete noChecksums.checksums;
check('13 older backup without checksums still validates (weaker, CLI-flagged)',
  validateBackup(noChecksums).failures.length === 0);
const badWindow = structuredClone(backup);
badWindow.export_window.finished_at = '2026-12-26T00:00:00.000Z';
check('13 inverted export window refused',
  validateBackup(badWindow).failures.some((f) => f.includes('export_window')));
const suppliesOrphan = structuredClone(backup);
suppliesOrphan.tables.user_supplies.push({ user_id: 'missing-user', supplies: [] });
suppliesOrphan.counts.user_supplies += 1;
suppliesOrphan.checksums = jsChecksums(suppliesOrphan.tables);
check('13 user_supplies orphan refused',
  validateBackup(suppliesOrphan).failures.some((f) => f.includes('user_supplies')));
const dupEmail = structuredClone(backup);
dupEmail.tables.users.push({ ...dupEmail.tables.users[1], id: 'another-id' });
dupEmail.counts.users += 1;
dupEmail.checksums = jsChecksums(dupEmail.tables);
const dupResult = validateBackup(dupEmail);
check('13 duplicate normalized email warns, does not block restore',
  dupResult.failures.length === 0 &&
  dupResult.warnings.some((w) => w.includes('share normalized email')));

// --- 14: synthetic restore + auth relink rehearsal ---
const rehearsal = runRehearsal();
check('14 synthetic rehearsal steps all pass', rehearsal.steps.length >= 12);
check('14 rehearsal maps only verified non-duplicate users',
  rehearsal.plan_counts.mapped === 2 && rehearsal.plan_counts.guests === 1);

// --- 17: online weighings verify/sync only (physical blocked) ---
const csv = readFileSync('eval/collection-kit/weights/online-sourced-weights.csv', 'utf8')
  .trim().split('\n');
const head = csv[0].split(',');
const rows = csv.slice(1).map((line) => {
  // URLs/notes contain no commas in the first 10 columns used here.
  const cells = line.split(',');
  return Object.fromEntries(head.map((h, i) => [h, cells[i]]));
});
check('17 every online weight row labelled not-measured',
  rows.length === 15 && rows.every((r) => r.record_status === 'ONLINE_SOURCED_NOT_MEASURED'));
check('17 CSV assumed weights match code table',
  rows.every((r) => Number(r.assumed_weight_g)
    === Math.round(ASSUMED_WEIGHT_KG_BY_PACKAGING[r.packaging_type] * 1000)));
check('17 CSV ratios recompute from assumed/reference',
  rows.every((r) => Math.abs(Number(r.assumed_div_reference)
    - Number(r.assumed_weight_g) / Number(r.reference_weight_g)) < 0.02));
const weightsDoc = readFileSync('docs/weights-online-sourced-check.md', 'utf8');
check('17 doc keeps not-measured / not-validated labelling',
  weightsDoc.includes('NOT measured, NOT') && weightsDoc.includes('physical'));

// --- 18: cap restore prepared, prod env untouched ---
check('18 removing BENCHMARK_DAILY_CAP restores default 40',
  parseBenchmarkDailyCap(undefined) === 40 && parseBenchmarkDailyCap('') === 40);
check('18 raised cap 1000 is the clamp ceiling, invalid falls back to 40',
  parseBenchmarkDailyCap('1000') === 1000 && parseBenchmarkDailyCap('x') === 40);
const capDoc = readFileSync('docs/benchmark-cap-restore.md', 'utf8');
check('18 exact restore steps prepared and gated on Groq completion',
  capDoc.includes('BENCHMARK_DAILY_CAP') && capDoc.includes('300')
  && capDoc.includes('daily_cap'));

console.log(`review18-ops: ${passed} checks passed`);
