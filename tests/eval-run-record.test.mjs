// Sidecar run-record tooling (docs/benchmark-reproducibility.md):
// deployed commit 40-hex operator-supplied or explicit null,
// SHA-256 + row counts, no overwrite without --force.
// Offline. Run: node tests/eval-run-record.test.mjs
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseDeployedCommit, parseCap, parseRunDate, parsePromptVersion, buildRunRecord,
} from '../scripts/eval-run-record.mjs';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

// --- Pure parsers -------------------------------------------------
check('40-hex commit accepted, normalised lowercase',
  parseDeployedCommit('A'.repeat(40)) === 'a'.repeat(40));
check('explicit null commit accepted (past runs, not backfilled)',
  parseDeployedCommit('null') === null);
check('short hash refused (never guessed from a prefix)',
  throws(() => parseDeployedCommit('469485d')));
check('missing commit refused', throws(() => parseDeployedCommit(undefined)));
check('non-hex 40 chars refused', throws(() => parseDeployedCommit('g'.repeat(40))));
check('cap: integer, omitted and null all parse',
  parseCap('40', '--cap-limit') === 40
  && parseCap(undefined, '--cap-limit') === null
  && parseCap('null', '--cap-limit') === null);
check('cap: negative / fractional refused',
  throws(() => parseCap('-1', '--cap-used')) && throws(() => parseCap('1.5', '--cap-used')));
check('date: plain and two-day range parse, junk refused',
  parseRunDate('2026-12-25') === '2026-12-25'
  && parseRunDate('2026-12-24/25') === '2026-12-24/25'
  && throws(() => parseRunDate('Dec 25')));

// --- Record building + CLI ----------------------------------------
const dir = mkdtempSync(join(tmpdir(), 'ecovate-run-record-'));
const fixtures = join(dir, 'fixtures.jsonl');
const predictions = join(dir, 'predictions-x.jsonl');
writeFileSync(fixtures, '{"id":"a"}\n{"id":"b"}\n');
writeFileSync(predictions,
  '{"id":"a","provider":"gemini","model":"m1"}\n'
  + '{"id":"b","provider":"gemini","model":"m1","error":"quota"}\n');

check('prompt version: string and explicit null parse, missing refused',
  parsePromptVersion('disposal-v2') === 'disposal-v2'
  && parsePromptVersion('null') === null
  && throws(() => parsePromptVersion(undefined))
  && throws(() => parsePromptVersion('  ')));
const record = buildRunRecord({
  predictions, fixtures, provider: 'gemini', model: 'm1',
  deployedCommit: 'null', promptVersion: 'null',
  date: '2026-12-25', capLimit: '1000', capUsed: '2',
});
check('record: hashes match the files',
  record.fixtures.sha256 === createHash('sha256').update(readFileSync(fixtures)).digest('hex')
  && record.predictions.sha256 === createHash('sha256').update(readFileSync(predictions)).digest('hex'));
check('record: row/error/unique counts and provider-model tags',
  record.fixtures.rows === 2 && record.predictions.rows === 2
  && record.predictions.error_rows === 1 && record.predictions.unique_ids === 2
  && record.predictions.provider_model_counts['gemini/m1'] === 2);
check('record: null commit carries the not-recorded note, cap recorded',
  record.deployed_commit === null
  && /Not recorded at run time/.test(record.deployed_commit_note)
  && record.cap.limit === 1000 && record.cap.used === 2
  && record.prompt_version === null && /Not recorded/.test(record.prompt_version_note)
  && record.run_date === '2026-12-25');
check('record: contains no prediction/fixture rows',
  !JSON.stringify(record).includes('"id"'));

const script = new URL('../scripts/eval-run-record.mjs', import.meta.url).pathname;
const run = (args) => {
  try {
    return { code: 0, out: execFileSync('node', [script, ...args], { encoding: 'utf8' }) };
  } catch (e) {
    return { code: e.status, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
};
const base = ['--predictions', predictions, '--fixtures', fixtures,
  '--provider', 'gemini', '--model', 'm1', '--date', '2026-12-25'];
const sidecar = `${predictions}.run.json`;

let r = run([...base, '--deployed-commit', 'null', '--prompt-version', 'disposal-v2']);
check('CLI writes <predictions>.run.json beside predictions',
  r.code === 0 && existsSync(sidecar)
  && JSON.parse(readFileSync(sidecar, 'utf8')).deployed_commit === null);
r = run([...base, '--deployed-commit', 'null', '--prompt-version', 'disposal-v2']);
check('CLI refuses to overwrite without --force', r.code === 1 && /refusing to overwrite/.test(r.out));
r = run([...base, '--deployed-commit', 'b'.repeat(40), '--prompt-version', 'disposal-v2', '--force']);
check('CLI --force overwrites, 40-hex commit recorded',
  r.code === 0 && JSON.parse(readFileSync(sidecar, 'utf8')).deployed_commit === 'b'.repeat(40));
r = run([...base, '--deployed-commit', 'abc123', '--prompt-version', 'disposal-v2', '--force']);
check('CLI refuses a short/guessed commit', r.code === 2 && /40-hex/.test(r.out));
r = run(base);
check('CLI refuses when --deployed-commit is omitted entirely', r.code === 2);
r = run([...base, '--deployed-commit', 'null', '--force']);
check('CLI refuses when --prompt-version is omitted entirely', r.code === 2);
r = run([...base, '--deployed-commit', 'null', '--prompt-version', 'null', '--fixtures', join(dir, 'nope.jsonl'), '--force']);
check('CLI refuses a missing fixtures file', r.code === 1 && /not found/.test(r.out));

console.log(`eval-run-record: ${passed} checks passed`);
