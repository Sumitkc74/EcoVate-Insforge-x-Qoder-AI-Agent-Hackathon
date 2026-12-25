// Slice B local checks: verify outcome store, provider circuit
// (in-memory fallback; no Supabase env), ai_metric summary.
// Run: npx tsx tests/slice-b.test.mjs   (no AI quota, no network)
// Deliberately standalone so concurrent slices editing
// tests/regression.test.mjs do not collide; fold in later.
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };

// --- Verify outcome columns
{
  const { verifyOutcomeColumns, withVerifyOutcome, isVerifyOutcome, isMissingOutcomeColumnError } =
    await import('../src/lib/verify/outcome-store.ts');
  const { classifyVerifyOutcome } = await import('../src/lib/verify/verify-outcome.ts');
  const base = { projectMatch: true, projectMatchConfidence: 0.9, codeVisible: true, codeOk: true, physicalScene: true, physicalSceneConfidence: 0.9 };

  check('approved outcome, null reason',
    JSON.stringify(verifyOutcomeColumns(classifyVerifyOutcome(base))) ===
    JSON.stringify({ verify_outcome: 'approved', verify_reason: null }));
  const inconclusive = verifyOutcomeColumns(classifyVerifyOutcome({ ...base, projectMatchConfidence: 0.7 }));
  check('inconclusive outcome + reason persisted',
    inconclusive.verify_outcome === 'inconclusive' && inconclusive.verify_reason === 'match_uncertain');
  const unavailable = verifyOutcomeColumns(classifyVerifyOutcome({ ...base, verificationUnavailable: true }));
  check('unavailable distinct from inconclusive',
    unavailable.verify_outcome === 'unavailable' && unavailable.verify_reason === 'verification_unavailable');
  const row = withVerifyOutcome({ user_id: 'u', action_type: 'diy_pending' }, classifyVerifyOutcome({ ...base, codeOk: false }));
  check('withVerifyOutcome merges row', row.user_id === 'u' && row.verify_outcome === 'failed' && row.verify_reason === 'code_mismatch');
  check('isVerifyOutcome guards values', isVerifyOutcome('failed') && !isVerifyOutcome('diy_failed') && !isVerifyOutcome(null));
  check('missing-column error detected',
    isMissingOutcomeColumnError({ message: "Could not find the 'verify_outcome' column" }) &&
    !isMissingOutcomeColumnError({ message: 'duplicate key' }) &&
    !isMissingOutcomeColumnError(null));
}

// --- Provider circuit: in-memory fallback without Supabase env
{
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const circuit = await import('../src/lib/vision/provider-circuit.ts');
  const gemini = await import('../src/lib/vision/gemini-backoff.ts');
  const groq = await import('../src/lib/vision/groq-backoff.ts');
  circuit.resetCircuitMemoryForTests();

  check('circuits start closed', !gemini.isGeminiBackedOff() && !groq.isGroqBackedOff());
  gemini.noteGeminiQuotaHit();
  check('gemini opens on 429 note, groq unaffected', gemini.isGeminiBackedOff() && !groq.isGroqBackedOff());
  check('async read agrees', await gemini.isGeminiBackedOffAsync());
  check('snapshot shows gemini open with reason',
    circuit.circuitSnapshot().gemini.open && circuit.circuitSnapshot().gemini.reason === 'http_429' &&
    !circuit.circuitSnapshot().groq.open);
  gemini.clearGeminiBackoff();
  check('clear closes gemini', !gemini.isGeminiBackedOff());
  groq.noteGroqRateLimit();
  check('groq opens independently', groq.isGroqBackedOff() && !gemini.isGeminiBackedOff());
  groq.clearGroqBackoff();
  check('backoff windows preserved', gemini.GEMINI_BACKOFF_MS === 30 * 60 * 1000 && groq.GROQ_BACKOFF_MS === 60 * 1000);

  // Merge rules: newer DB row wins (incl. cleared), older row
  // never shortens a local opening.
  const local = { openUntil: 5000, reason: 'http_429', updatedAt: 1000 };
  check('newer remote cleared wins',
    circuit.mergeCircuitState(local, { openUntil: 0, reason: null, updatedAt: 2000 }).openUntil === 0);
  check('older remote does not shorten local',
    circuit.mergeCircuitState(local, { openUntil: 0, reason: null, updatedAt: 500 }).openUntil === 5000);
  check('isOpenAt boundary', circuit.isOpenAt(local, 4999) && !circuit.isOpenAt(local, 5000));
  circuit.resetCircuitMemoryForTests();
}

// --- ai_metric row shaping + summary (pure parts)
{
  const { aiMetricRow, summarizeAiMetrics } = await import('../src/lib/ai-metrics.ts');
  check('metric row keeps only safe fields',
    JSON.stringify(aiMetricRow('scan', 'ok', { latencyMs: 123.6, source: 'ai_vision', userId: 'secret', ideas: 3 })) ===
    JSON.stringify({ route: 'scan', outcome: 'ok', provider: 'ai_vision', latency_ms: 124, unavailable: false, cache_hit: null, cost_usd: null, input_tokens: null, output_tokens: null, cost_status: 'uncosted_no_tokens' }));
  check('metric row blanks become unknown/null',
    aiMetricRow('', '', {}).route === 'unknown' && aiMetricRow('verify', 'diy_pending', { unavailable: true }).unavailable === true);

  const summary = summarizeAiMetrics([
    { route: 'scan', outcome: 'ok', provider: 'groq', latency_ms: 100 },
    { route: 'scan', outcome: 'error', provider: 'groq', latency_ms: 300 },
    { route: 'verify', outcome: 'diy_pending', unavailable: true },
    { route: 'verify', outcome: 'diy_completed', latency_ms: 200 },
  ]);
  check('summary totals by route/outcome',
    summary.total === 4 && summary.byRoute.scan.outcomes.ok === 1 &&
    summary.byRoute.verify.unavailable === 1 && summary.byProvider.groq === 2);
  check('summary latency percentiles',
    summary.latencyMs.n === 3 && summary.latencyMs.avg === 200 && summary.latencyMs.p95 === 300);
  check('empty summary is nulls, not zeros',
    summarizeAiMetrics([]).latencyMs.avg === null && summarizeAiMetrics([]).total === 0);
}

// --- Eval scorer: per-material P/R + provider breakdown
{
  const dir = mkdtempSync(join(tmpdir(), 'ecovate-eval-'));
  const fixtures = join(dir, 'fixtures.jsonl');
  const preds = join(dir, 'predictions.jsonl');
  writeFileSync(fixtures, [
    JSON.stringify({ id: 'a', image: 'a.jpg', label: { packaging_type: 'bottle', materials: ['PET plastic', 'glass'] }, needs_labelling: false }),
    JSON.stringify({ id: 'b', image: 'b.jpg', label: { packaging_type: 'can', materials: ['aluminum'] }, needs_labelling: false }),
    JSON.stringify({ id: 'c', image: 'c.jpg', label: { packaging_type: null, materials: [] }, needs_labelling: true }),
  ].join('\n'));
  writeFileSync(preds, [
    JSON.stringify({ id: 'a', packaging_type: 'bottle', materials: ['pet plastic'], provider: 'groq', model: 'm1', latency_ms: 100 }),
    JSON.stringify({ id: 'b', packaging_type: 'bottle', materials: ['aluminum', 'glass'], provider: 'groq', model: 'm1', latency_ms: 300 }),
    JSON.stringify({ id: 'a', packaging_type: 'bottle', materials: ['PET plastic', 'glass'], provider: 'gemini', model: 'm2', latency_ms: 50 }),
    JSON.stringify({ id: 'b', packaging_type: 'can', materials: ['aluminum'], provider: 'gemini', model: 'm2', latency_ms: 60 }),
  ].join('\n'));
  const out = JSON.parse(execFileSync('node', ['eval/score.mjs', fixtures, preds], { encoding: 'utf8' }));
  check('eval pools prediction rows, skips unlabelled', out.labelled === 4 && out.skipped_needs_labelling_or_prediction === 1);
  check('eval packaging accuracy pooled', out.packaging_accuracy === 0.75);
  check('eval per-material glass precision/recall',
    out.per_material.glass.support === 2 && out.per_material.glass.precision === 0.5 && out.per_material.glass.recall === 0.5);
  check('eval provider breakdown separate',
    out.by_provider['gemini:m2'].packaging_accuracy === 1 &&
    out.by_provider['groq:m1'].packaging_accuracy === 0.5 &&
    out.by_provider['groq:m1'].latency_ms.avg === 200);
}

// --- Provider compare: dry-run spends nothing, live refuses unconfirmed
{
  const dry = JSON.parse(execFileSync('node', ['scripts/provider-compare.mjs'], { encoding: 'utf8' }));
  check('provider-compare defaults to dry-run', dry.mode === 'dry-run' && dry.total_calls === dry.selected * 2);
  let refused = false;
  try {
    execFileSync('node', ['scripts/provider-compare.mjs', '--live'], {
      encoding: 'utf8',
      env: { ...process.env, ECOVATE_PROVIDER_COMPARE_CONFIRM: '' },
    });
  } catch { refused = true; }
  check('provider-compare live refuses without confirm env', refused);
}

// --- Cross-account isolation: skips cleanly without fixtures
{
  const env = { ...process.env };
  for (const k of ['ECOVATE_STAGING_URL', 'ECOVATE_TOKEN_A', 'ECOVATE_TOKEN_B', 'ECOVATE_SCAN_ID', 'CI', 'ECOVATE_STAGING_REQUIRED']) delete env[k];
  const out = execFileSync('node', ['tests/cross-account-isolation.mjs'], { encoding: 'utf8', env });
  check('isolation script skips without fixtures', /skipped/.test(out));
}

console.log(`\n${passed} passed total`);
