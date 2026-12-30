// False-recyclable both denominators, independent provenance
// checks, and the immutable provider attempt log.
import assert from 'node:assert';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { falseRecyclableMetrics } from '../eval/disposal-metrics.mjs';
import { independentLabelProblems } from '../eval/disposal-provenance.mjs';
import { evaluateDisposalThresholds } from '../eval/check-disposal-thresholds.mjs';
import {
  openAttemptLog, verifyAttemptLog, predictionRowHash, canonicalJson,
} from '../scripts/attempt-log.mjs';

// --- Both denominators: reserve-shaped set (125 gold recycle,
// 25 gold non-recyclable). 0 false-recyclable must not read as
// equally tight evidence on both denominators.
const m = falseRecyclableMetrics({
  falseRecyclable: 0, completed: 150, expected: 150,
  goldNonRecyclableCompleted: 25, goldNonRecyclableExpected: 25,
});
assert.equal(m.falseRecyclableAllCompleted.denominator, 150);
assert.equal(m.falseRecyclableGoldNonRecyclableCompleted.denominator, 25);
assert.ok(Math.abs(m.falseRecyclableAllCompleted.wilson95Upper - 0.025) < 0.001);
assert.ok(Math.abs(m.falseRecyclableGoldNonRecyclableCompleted.wilson95Upper - 0.133) < 0.001);
assert.ok(m.falseRecyclableGoldNonRecyclableCompleted.wilson95Upper
  > 5 * m.falseRecyclableAllCompleted.wilson95Upper);

// Non-zero: 2 false recyclable of 25 gold negatives = 0.08 on
// the safety denominator, 0.0133 on all items.
const m2 = falseRecyclableMetrics({
  falseRecyclable: 2, completed: 150, expected: 150,
  goldNonRecyclableCompleted: 25, goldNonRecyclableExpected: 25,
});
assert.equal(m2.falseRecyclableGoldNonRecyclableCompleted.rate, 0.08);
assert.ok(Math.abs(m2.falseRecyclableAllCompleted.rate - 2 / 150) < 1e-12);

// Partial: all-expected is a floor (observed count, full
// denominator), completed uses scored rows only.
const mp = falseRecyclableMetrics({
  falseRecyclable: 1, completed: 60, expected: 150,
  goldNonRecyclableCompleted: 10, goldNonRecyclableExpected: 25,
});
assert.equal(mp.falseRecyclableAllExpected.denominator, 150);
assert.equal(mp.falseRecyclableGoldNonRecyclableExpected.rate, 1 / 25);
assert.throws(() => falseRecyclableMetrics({
  falseRecyclable: 3, completed: 10, expected: 10,
  goldNonRecyclableCompleted: 2, goldNonRecyclableExpected: 2,
}), RangeError);

// --- Independent provenance.
const good = {
  id: 'x-1', gold_route: 'compost', gold_recyclable: false,
  labeller: 'Jane Doe', labelled_at: '2026-12-29',
  jurisdiction: 'seattle',
  source_url: 'https://seattle.gov/utilities/your-services/collection-and-disposal/how-to-sort-at-home',
  source_evidence: 'Food scraps go in the food and yard waste cart.',
  independent: true, blind_to_model_output: true,
  label_kind: 'independent_human',
};
assert.deepEqual(independentLabelProblems(good), []);
for (const [patch, why] of [
  [{ independent: false }, 'proxy flag'],
  [{ blind_to_model_output: undefined }, 'missing blind attestation'],
  [{ jurisdiction: null }, 'no jurisdiction'],
  [{ source_url: 'https://ecovate.sumitkc74.com.np/' }, 'own site as source'],
  [{ source_url: 'http://example.com/guide' }, 'non-https source'],
  [{ source_evidence: '' }, 'no evidence quote'],
  [{ labeller: 'rule-derived from official guidance' }, 'oracle labeller'],
  [{ label_kind: 'coarse_proxy' }, 'proxy kind'],
  [{ labelled_at: '2999-01-01' }, 'future date'],
  [{ labelled_at: 'last Tuesday' }, 'non-ISO date'],
]) {
  assert.ok(independentLabelProblems({ ...good, ...patch }).length > 0, why);
}

// Oracle labels can never pass as independent in the checker.
const oracleLabels = readFileSync(
  new URL('../eval/disposal/labels.jsonl', import.meta.url), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));
const oraclePreds = readFileSync(
  new URL('../eval/disposal/predictions-assessdisposal-oracle.jsonl', import.meta.url), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));
assert.equal(
  evaluateDisposalThresholds(oracleLabels, oraclePreds, 'independent').verdict,
  'rejected');
const oracleResult = evaluateDisposalThresholds(oracleLabels, oraclePreds, 'oracle');
assert.equal(oracleResult.verdict, 'met');
assert.equal(oracleResult.metrics.falseRecyclableAllCompleted.denominator, 117);
assert.equal(
  oracleResult.metrics.falseRecyclableGoldNonRecyclableCompleted.denominator, 62);

// A fully provenanced independent set is scored (reporting-only
// below the floor, not rejected).
const indLabels = [good, { ...good, id: 'x-2', gold_route: 'recycle', gold_recyclable: true }];
const indPreds = [
  { id: 'x-1', recyclable: true, disposal_recommendation: 'recycle' },
  { id: 'x-2', recyclable: true, disposal_recommendation: 'recycle' },
];
const ind = evaluateDisposalThresholds(indLabels, indPreds, 'independent');
assert.equal(ind.verdict, 'reporting_only');
assert.equal(ind.metrics.falseRecyclable, 1);
assert.equal(ind.metrics.falseRecyclableGoldNonRecyclableCompleted.rate, 1);
assert.equal(ind.metrics.falseRecyclableAllCompleted.rate, 0.5);

// --- Immutable attempt log: chain, resume, tamper detection.
const dir = mkdtempSync(join(tmpdir(), 'ecovate-attempts-'));
const logPath = join(dir, 'predictions-x.jsonl.attempts.jsonl');
let log = openAttemptLog(logPath);
log.append({ fixture_id: 'a', provider: 'gemini', outcome: 'provider_error',
  http_status: 503, latency_ms: 900, error_class: 'http_503' });
const row = { id: 'a', materials: ['glass'], provider: 'gemini' };
log.append({ fixture_id: 'a', provider: 'gemini', outcome: 'success',
  http_status: 200, model: 'gemini-3.5-flash-lite', latency_ms: 1200,
  cap_used: 10, cap_limit: 1000, prediction_sha256: predictionRowHash(row),
  attempt_for_fixture: log.countFor('a') + 1 });
log.append({ fixture_id: 'b', provider: 'gemini', outcome: 'cap_429',
  http_status: 429, cap_used: 1000, cap_limit: 1000, error_class: 'daily_cap' });
const summary = log.summary();
log.close();
assert.equal(summary.attempts, 3);
let verified = verifyAttemptLog(logPath);
assert.equal(verified.ok, true);
assert.equal(verified.head_hash, summary.head_hash);

// Resume continues seq/chain and per-fixture attempt counts.
log = openAttemptLog(logPath);
assert.equal(log.countFor('a'), 2);
log.append({ fixture_id: 'b', provider: 'gemini', outcome: 'success',
  http_status: 200, attempt_for_fixture: log.countFor('b') + 1 });
log.close();
verified = verifyAttemptLog(logPath);
assert.equal(verified.ok, true);
assert.equal(verified.attempts, 4);
const entries = readFileSync(logPath, 'utf8').trim().split('\n')
  .map((l) => JSON.parse(l));
assert.equal(entries[3].seq, 4);
assert.equal(entries[3].attempt_for_fixture, 2);
assert.equal(entries[3].prev_hash, entries[2].entry_hash);

// Editing any entry breaks verification and blocks resume.
const tampered = entries.map((e) => ({ ...e }));
tampered[0].outcome = 'success';
writeFileSync(logPath, tampered.map((e) => JSON.stringify(e)).join('\n') + '\n');
assert.equal(verifyAttemptLog(logPath).ok, false);
assert.throws(() => openAttemptLog(logPath), /fails verification/);

// Deleting an entry breaks seq/linkage too.
writeFileSync(logPath,
  entries.filter((_, i) => i !== 1).map((e) => JSON.stringify(e)).join('\n') + '\n');
assert.equal(verifyAttemptLog(logPath).ok, false);

// Canonical JSON is key-order independent (JS/Python parity).
assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }),
  '{"a":{"c":3,"d":2},"b":1}');

// CLI verifier exit codes.
writeFileSync(logPath, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
const cli = spawnSync(process.execPath,
  ['scripts/verify-attempt-log.mjs', logPath], { encoding: 'utf8' });
assert.equal(cli.status, 0, cli.stderr);
assert.equal(JSON.parse(cli.stdout).attempts, 4);

console.log('disposal-metrics-provenance-attempt-log: all passed');
