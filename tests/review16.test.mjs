// Review 2026-12-30 (16 points), feasible subset:
// jurisdiction-aware clarification replay without sending
// place, structured rule-specific dimensions, corrected-null
// replacement, benchmark lock heartbeat/ownership, manifest
// attribution derived from the attempt log.
import assert from 'node:assert';
import {
  existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const {
  assessCanonicalDisposal, assessDisposal, disposalClarification,
  parseCanonicalDisposalInput,
} = await import('../src/lib/disposal.ts');
const { replayClarificationAnswers } =
  await import('../src/lib/scan-clarification.ts');
const { openAttemptLog, writeRunManifest } =
  await import('../scripts/attempt-log.mjs');
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

// --- Portland plant pot: question exists only in Portland,
// server replay accepts it without place/jurisdiction sent.
{
  const pot = {
    physical_material: 'plastic', contamination: 'clean',
    item: 'rigid plastic plant pot', packaging_type: 'container',
  };
  const portland = assessCanonicalDisposal(pot, 'Portland');
  assert.equal(portland.disposal_recommendation, 'check_local_rules');
  assert.ok(portland.uncertainties.includes('size_unknown'));
  const q = disposalClarification(portland, []);
  assert.equal(q.kind, 'size');
  assert.deepEqual(q.options.map((o) => o.id),
    ['at_least_2x2', 'smaller_than_2x2', 'not_sure']);
  // No-jurisdiction assessment asks no such question, yet
  // replay (which receives no place) accepts the answer.
  assert.notEqual(
    disposalClarification(assessCanonicalDisposal(pot), [])?.options[0]?.id,
    'at_least_2x2');
  const saved = replayClarificationAnswers(pot,
    [{ kind: 'size', optionId: 'at_least_2x2' }]);
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.input.dimensions, { both_sides_at_least_in: 2 });
  assert.equal(
    assessCanonicalDisposal(saved.input, 'Portland').disposal_recommendation,
    'recycle');
  const small = replayClarificationAnswers(pot,
    [{ kind: 'size', optionId: 'smaller_than_2x2' }]);
  assert.equal(small.ok, true);
  assert.notEqual(
    assessCanonicalDisposal(small.input, 'Portland').disposal_recommendation,
    'recycle');
  // A sequence no single jurisdiction asks is rejected:
  // Portland size answer, then a Bellevue-only scrap answer.
  assert.equal(replayClarificationAnswers(pot, [
    { kind: 'size', optionId: 'at_least_2x2' },
    { kind: 'size', optionId: 'under_2ft_60lb' },
  ]).ok, false);
  // Place is not in the save payload.
  const page = read('src/app/results/page.tsx');
  assert.match(page, /body: JSON\.stringify\(\{ scanId, answers: clarificationForScan\.answers \}\)/);
}

// --- Structured dimensions validate thresholds numerically.
{
  // 1 inch stated must not satisfy Portland 2x2.
  assert.notEqual(assessDisposal('plastic', 'clean', {
    item: 'rigid plastic plant pot, 1 inch', jurisdiction: 'portland',
  }).disposal_recommendation, 'recycle');
  assert.equal(assessDisposal('plastic', 'clean', {
    item: 'rigid plastic plant pot, 3x4 inches', jurisdiction: 'portland',
  }).disposal_recommendation, 'recycle');
  assert.notEqual(assessDisposal('plastic', 'clean', {
    item: 'plastic tub, 6 inches', jurisdiction: 'portland',
  }).disposal_recommendation, 'recycle',
  'one side stated does not establish 2x2');
  // Bellevue rigid: exact 3 ft fails, under 2 ft passes.
  assert.notEqual(assessDisposal('plastic', 'clean', {
    item: 'rigid plastic item, 3 ft', jurisdiction: 'bellevue',
  }).disposal_recommendation, 'recycle');
  assert.equal(assessDisposal('plastic', 'clean', {
    item: 'rigid plastic item under 2 ft', jurisdiction: 'bellevue',
  }).disposal_recommendation, 'recycle');
  // Scrap: both size and weight limits, per jurisdiction.
  assert.equal(assessDisposal('steel', 'clean', {
    item: 'scrap metal under 18 in and 10 lbs', jurisdiction: 'portland',
  }).disposal_recommendation, 'recycle');
  assert.notEqual(assessDisposal('steel', 'clean', {
    item: 'scrap metal under 18 in', jurisdiction: 'portland',
  }).disposal_recommendation, 'recycle', 'weight not established');
  assert.notEqual(assessDisposal('steel', 'clean', {
    item: 'scrap metal, 30 inches, 5 lbs', jurisdiction: 'portland',
  }).disposal_recommendation, 'recycle');
  assert.equal(assessDisposal('steel', 'clean', {
    item: 'scrap metal under 2 ft/60 lbs', jurisdiction: 'bellevue',
  }).disposal_recommendation, 'recycle');
  // Rule-specific questions for scrap/rigid.
  const scrapQ = disposalClarification(assessDisposal('steel', 'clean', {
    item: 'scrap metal', jurisdiction: 'portland',
  }), []);
  assert.deepEqual(scrapQ.options.map((o) => o.id),
    ['under_18in_10lb', 'over_18in_or_10lb', 'not_sure']);
  const rigidQ = disposalClarification(assessDisposal('plastic', 'clean', {
    item: 'rigid plastic item', jurisdiction: 'bellevue',
  }), []);
  assert.deepEqual(rigidQ.options.map((o) => o.id),
    ['under_2ft', 'at_least_2ft', 'not_sure']);
  // Dimensions survive canonical parse; junk is dropped.
  const parsed = parseCanonicalDisposalInput({
    physical_material: 'plastic', contamination: 'clean',
    item: 'pot', packaging_type: null,
    dimensions: { both_sides_at_least_in: 2, bogus: 9, width_in: -1 },
  });
  assert.deepEqual(parsed.dimensions, { both_sides_at_least_in: 2 });
}

// --- Corrected null replaces stale figures (no ?? fallback).
{
  const page = read('src/app/results/page.tsx');
  assert.match(page, /const pick = <T,>\(key: string, fallback: T\): T =>/);
  assert.match(page, /carbon_footprint_kg: pick\('carbonFootprintKg'/);
  assert.doesNotMatch(page, /result\.carbonFootprintKg \?\? scanData/);
  assert.doesNotMatch(page, /result\.recyclabilityScore \?\? scanData/);
  assert.doesNotMatch(page, /result\.estimatedWeightKg \?\? scanData/);
}

// --- Lock heartbeat, ownership, stale takeover.
{
  const dir = mkdtempSync(join(tmpdir(), 'ecovate-lock-'));
  const logPath = join(dir, 'pred.jsonl.attempts.jsonl');
  const log = openAttemptLog(logPath, { heartbeatMs: 20 });
  const lockPath = `${logPath}.lock`;
  assert.ok(existsSync(lockPath));
  const first = JSON.parse(readFileSync(lockPath, 'utf8'));
  assert.ok(first.token && first.heartbeat_ts);
  // Heartbeat refreshes even with no appends (long pace gaps).
  await new Promise((r) => setTimeout(r, 70));
  const later = JSON.parse(readFileSync(lockPath, 'utf8'));
  assert.ok(later.heartbeat_ts > first.heartbeat_ts);
  assert.equal(later.token, first.token);
  // Concurrent opener refused while heartbeat is fresh.
  assert.throws(() => openAttemptLog(logPath), /locked by another/);
  log.append({ fixture_id: 'a', provider: 'groq', outcome: 'success' });
  log.close();
  assert.equal(existsSync(lockPath), false, 'own lock released');

  // Crashed holder: old heartbeat + dead pid -> takeover.
  writeFileSync(lockPath, JSON.stringify({
    pid: 999999, run_id: 'dead', token: 'dead-token',
    heartbeat_ts: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  }));
  const old = new Date(Date.now() - 60 * 60 * 1000);
  utimesSync(lockPath, old, old);
  const resumed = openAttemptLog(logPath, { heartbeatMs: 0 });
  resumed.append({ fixture_id: 'b', provider: 'groq', outcome: 'success' });
  // Ownership: if the lock now belongs to someone else,
  // append refuses and close must not delete their lock.
  const mine = JSON.parse(readFileSync(lockPath, 'utf8'));
  writeFileSync(lockPath, JSON.stringify({ ...mine, token: 'other-token' }));
  assert.throws(
    () => resumed.append({ fixture_id: 'c', provider: 'groq', outcome: 'success' }),
    /lock ownership lost/);
  resumed.close();
  assert.ok(existsSync(lockPath), "other holder's lock survives close");
  assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).token, 'other-token');
}

// --- Manifest attribution derived from attempt log.
{
  const dir = mkdtempSync(join(tmpdir(), 'ecovate-manifest-'));
  const logPath = join(dir, 'pred.jsonl.attempts.jsonl');
  const predPath = join(dir, 'pred.jsonl');
  writeFileSync(predPath, '{"id":"a"}\n');
  const log = openAttemptLog(logPath, { heartbeatMs: 0 });
  log.append({ fixture_id: 'a', provider: 'groq', outcome: 'provider_error' });
  log.append({
    fixture_id: 'b', provider: 'groq', outcome: 'success',
    deployed_commit: 'c'.repeat(40), prompt_version: 'v2',
  });
  log.close();
  const manifest = writeRunManifest({
    manifestPath: join(dir, 'pred.jsonl.manifest.json'),
    predictionsPath: predPath, attemptLogPath: logPath, provider: 'groq',
  });
  assert.equal(manifest.deployed_commit, null,
    'mixed attribution must not claim one commit for all');
  assert.deepEqual(manifest.deployed_commits, ['c'.repeat(40)]);
  assert.deepEqual(manifest.prompt_versions, ['v2']);
  assert.deepEqual(manifest.attribution, {
    attempts: 2, attempts_with_deployed_commit: 1,
    attempts_with_prompt_version: 1, unattributed_attempts: 1,
  });
}

console.log('review16: all passed');
