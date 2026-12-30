// Review 2026-12-30 (19 points), feasible subset:
// 1 atomic critical persistence, 2 persisted clarification,
// 3 original photo required for points, 5 attempt-log run
// isolation, paper-form clarification.
import assert from 'node:assert';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { writeScanRowWithFallback } = await import('../src/lib/scan-persistence.ts');
const { classifyVerifyOutcome } = await import('../src/lib/verify/verify-outcome.ts');
const { replayClarificationAnswers, confirmedSingleMaterial } =
  await import('../src/lib/scan-clarification.ts');
const { assessCanonicalDisposal, disposalClarification } =
  await import('../src/lib/disposal.ts');
const { openAttemptLog, verifyAttemptLog, writeRunManifest } =
  await import('../scripts/attempt-log.mjs');

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const pgrst204 = (column) => ({
  code: 'PGRST204',
  message: `Could not find the '${column}' column of 'scans' in the schema cache`,
});

// --- 1. Critical column missing: no retry, no partial write.
// Optional disposal_input missing first, then critical
// material_condition: both attempts rejected, nothing landed.
{
  const attempts = [];
  const outcome = await writeScanRowWithFallback(
    { material_condition: 'clean', disposal_input: {}, carbon_footprint: 1 },
    async (row) => {
      attempts.push({ ...row });
      if ('disposal_input' in row) return { data: null, error: pgrst204('disposal_input') };
      return { data: null, error: pgrst204('material_condition') };
    },
    { criticalColumns: ['material_condition'] },
  );
  assert.ok(outcome.error, 'critical missing must fail');
  assert.equal(outcome.data, null);
  assert.deepEqual(outcome.criticalDroppedFields, ['material_condition']);
  assert.equal(attempts.length, 2, 'no drop-and-retry past the critical column');
  assert.ok('material_condition' in attempts[1],
    'the critical field is never dropped to make a partial write land');
  // Non-critical missing still degrades and lands.
  const degraded = await writeScanRowWithFallback(
    { material_condition: 'clean', disposal_input: {} },
    async (row) => ('disposal_input' in row
      ? { data: null, error: pgrst204('disposal_input') }
      : { data: { id: 's1' }, error: null }),
    { criticalColumns: ['material_condition'] },
  );
  assert.equal(degraded.error, null);
  assert.deepEqual(degraded.droppedFields, ['disposal_input']);
  assert.deepEqual(degraded.criticalDroppedFields, []);
  const scanRoute = read('src/app/api/scan/route.ts');
  assert.match(scanRoute, /criticalColumns: \[/);
}

// --- 3. Points require the original scan photo.
{
  const strong = {
    projectMatch: true, projectMatchConfidence: 0.95,
    codeVisible: true, codeOk: true,
    physicalScene: true, physicalSceneConfidence: 0.95,
  };
  assert.equal(classifyVerifyOutcome({ ...strong, originalPhotoPresent: true }).outcome,
    'approved');
  const missing = classifyVerifyOutcome({ ...strong, originalPhotoPresent: false });
  assert.equal(missing.outcome, 'inconclusive');
  assert.equal(missing.isApproved, false);
  assert.equal(missing.reasonCode, 'original_photo_missing');
  const route = read('src/app/api/verify/route.ts');
  assert.match(route, /if \(!feedbackOnly && !scanPhoto\)/);
  assert.match(route, /originalPhotoPresent: Boolean\(scanPhoto\)/);
}

// --- 2 + paper form: replay validation and form question.
{
  // Clean paper, no form: abstains, asks the form question.
  const paper = {
    physical_material: 'paper', contamination: 'clean',
    item: 'unknown item', packaging_type: 'container',
  };
  const assessment = assessCanonicalDisposal(paper);
  assert.equal(assessment.disposal_recommendation, 'check_local_rules');
  assert.ok(assessment.uncertainties.includes('form_unknown'));
  const question = disposalClarification(assessment, []);
  assert.equal(question.kind, 'form');
  // Loose-paper answer resolves to recycle; tissue does not.
  const loose = replayClarificationAnswers(paper, [{ kind: 'form', optionId: 'loose_paper' }]);
  assert.equal(loose.ok, true);
  assert.equal(assessCanonicalDisposal(loose.input).disposal_recommendation, 'recycle');
  const tissue = replayClarificationAnswers(paper, [{ kind: 'form', optionId: 'tissue_paper' }]);
  assert.equal(tissue.ok, true);
  assert.notEqual(assessCanonicalDisposal(tissue.input).disposal_recommendation, 'recycle');
  // Answers must match the asked question/options: no
  // client-built input, no invented option, no skipping ahead.
  assert.equal(replayClarificationAnswers(paper, [{ kind: 'form', optionId: 'bogus' }]).ok, false);
  assert.equal(replayClarificationAnswers(paper, [{ kind: 'material', optionId: 'plastic' }]).ok, false);
  assert.equal(replayClarificationAnswers(paper, []).ok, false);
  assert.equal(replayClarificationAnswers(paper, 'nope').ok, false);
  // Confirmed single material is detected for recalculation.
  const unknown = {
    physical_material: null, contamination: null, item: 'thing', packaging_type: null,
  };
  const materialAnswer = replayClarificationAnswers(
    unknown, [{ kind: 'material', optionId: 'glass' }]);
  assert.equal(materialAnswer.ok, true);
  assert.equal(confirmedSingleMaterial(materialAnswer.input), 'glass');
  assert.equal(confirmedSingleMaterial(paper), null);
  // Wiring: route replays + recalculates, page labels temporary
  // vs saved and offers the explicit save.
  const route = read('src/app/api/scan-clarification/route.ts');
  assert.match(route, /replayClarificationAnswers\(storedInput, body\.answers\)/);
  assert.match(route, /runResearchAgent\(/);
  assert.match(route, /criticalColumns: \[/);
  const page = read('src/app/results/page.tsx');
  assert.match(page, /temporary — not saved yet/);
  assert.match(page, /Save corrected details/);
  assert.match(page, /\/api\/scan-clarification/);
}

// --- 5. Attempt log: lock, provenance fields, manifest anchor.
{
  const dir = mkdtempSync(join(tmpdir(), 'ecovate-attempt-'));
  const logPath = join(dir, 'pred.jsonl.attempts.jsonl');
  const predPath = join(dir, 'pred.jsonl');
  writeFileSync(predPath, '{"id":"a"}\n');
  const log = openAttemptLog(logPath);
  // Second concurrent opener refuses instead of interleaving.
  assert.throws(() => openAttemptLog(logPath), /locked by another benchmark process/);
  log.append({
    fixture_id: 'a', provider: 'groq', outcome: 'success',
    http_status: 200, latency_ms: 900, wall_ms: 1100, image_bytes: 12345,
    deployed_commit: 'a'.repeat(40), prompt_version: 'v-test',
    prediction_sha256: 'b'.repeat(64),
  });
  const summary = log.summary();
  log.close();
  // After close the lock is released and resume continues.
  const resumed = openAttemptLog(logPath);
  resumed.append({ fixture_id: 'b', provider: 'groq', outcome: 'provider_error', http_status: 503 });
  resumed.close();
  const verified = verifyAttemptLog(logPath);
  assert.equal(verified.ok, true);
  assert.equal(verified.attempts, 2);
  // Manifest links predictions + head anchor; truncation and
  // extension both fail against it.
  const manifest = writeRunManifest({
    manifestPath: join(dir, 'pred.jsonl.manifest.json'),
    predictionsPath: predPath,
    attemptLogPath: logPath,
    provider: 'groq',
    deployedCommit: 'a'.repeat(40),
    promptVersions: ['v-test'],
  });
  assert.equal(manifest.attempt_log.head_hash, verified.head_hash);
  assert.equal(manifest.attempt_log.attempts, 2);
  assert.ok(manifest.predictions.sha256);
  assert.equal(verifyAttemptLog(logPath, {
    anchorHeadHash: manifest.attempt_log.head_hash,
    anchorAttempts: 2,
  }).ok, true);
  assert.equal(verifyAttemptLog(logPath, {
    anchorHeadHash: summary.head_hash, anchorAttempts: 1,
  }).ok, false, 'extended log must not match the old anchor');
  const entries = readFileSync(logPath, 'utf8').trim().split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(entries[0].deployed_commit, 'a'.repeat(40));
  assert.equal(entries[0].prompt_version, 'v-test');
  assert.equal(entries[0].wall_ms, 1100);
}

console.log('review19: all passed');
