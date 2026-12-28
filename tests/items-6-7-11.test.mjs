// Items 6/7/11 checks: duplicate-photo robustness (0013 exact
// SHA + band trigger, historical audit script), WebP points
// normalization + header parsing, and operational alert
// signals (provider circuit, rate-limit fallback, DB,
// deletion). Run: npx tsx tests/items-6-7-11.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

// --- Item 11: new alert signals + thresholds
{
  const {
    providerCircuitAlertSignal, rateLimitFallbackAlertSignal,
    dbFailureAlertSignal, deletionFailureAlertSignal,
    alertThresholdsFromEnv, DEFAULT_ALERT_THRESHOLDS,
  } = await import('../src/lib/alert-rules.ts');
  const circuit = providerCircuitAlertSignal('Gemini');
  check('provider circuit alerts on first open, hourly cooldown',
    circuit.key === 'provider_circuit:gemini' && circuit.threshold === 1
    && circuit.cooldownMs === 60 * 60 * 1000
    && circuit.describe(1).includes('falling back'));
  const fallback = rateLimitFallbackAlertSignal('barcode');
  check('rate-limit fallback threshold 10/10min',
    fallback.key === 'rate_limit_fallback:barcode' && fallback.threshold === 10
    && fallback.describe(10).includes('per-instance'));
  check('db failure threshold 5, deletion threshold 3 (more sensitive)',
    dbFailureAlertSignal('verify-duplicate-check').threshold === 5
    && deletionFailureAlertSignal('account').threshold === 3
    && deletionFailureAlertSignal('account').describe(3).includes('may still exist'));
  check('labels are slugified, no raw input leaks into keys',
    dbFailureAlertSignal('Verify Check! <script>').key === 'db_failure:verify-check-script');
  const tuned = alertThresholdsFromEnv({
    ALERT_RATE_LIMIT_FALLBACKS: '4', ALERT_DB_FAILURES: '2',
    ALERT_DELETION_FAILURES: '1',
  });
  check('new thresholds env-tunable, defaults stand otherwise',
    tuned.rateLimitFallbacks === 4 && tuned.dbFailures === 2
    && tuned.deletionFailures === 1
    && alertThresholdsFromEnv({}).dbFailures === DEFAULT_ALERT_THRESHOLDS.dbFailures);
  const alerts = read('src/lib/alerts.ts');
  check('alerts entry points for all four signals',
    ['recordProviderCircuitAlert', 'recordRateLimitFallbackAlert',
      'recordDbFailureAlert', 'recordDeletionFailureAlert']
      .every((name) => alerts.includes(`export function ${name}`)));
  check('wired: circuit open, rate-limit fallback, verify DB, deletions',
    read('src/lib/vision/provider-circuit.ts').includes('recordProviderCircuitAlert(provider)')
    && read('src/lib/durable-rate-limit.ts').includes('recordRateLimitFallbackAlert(scope)')
    && read('src/app/api/verify/route.ts').includes("recordDbFailureAlert('verify-duplicate-check')")
    && read('src/lib/auth/server-auth.ts').includes("recordDeletionFailureAlert('account')")
    && read('src/app/api/history/route.ts').includes("recordDeletionFailureAlert('history')"));
  // Fallback still decides when alert delivery cannot load
  // (no Supabase env in tests): alerting never breaks limiting.
  const { checkDurableRateLimit } = await import('../src/lib/durable-rate-limit.ts');
  const result = await checkDurableRateLimit({
    key: 'barcode:ip:203.0.113.7', limit: 5, windowSeconds: 60,
    fallback: () => ({ allowed: true, retryAfterSeconds: 0 }),
    client: { rpc: async () => ({ data: null, error: { message: 'db down' } }) },
    hashSecret: 'test',
  });
  check('durable fallback still allows via memory limiter',
    result.source === 'memory-fallback' && result.allowed === true);
}

// --- Item 6: 0013 migration + historical audit
{
  const sql = read('supabase/migrations/0013_duplicate_photo_exact_sha.sql');
  check('0013: exact-SHA unique index, guarded on historical dups',
    sql.includes('CREATE UNIQUE INDEX IF NOT EXISTS user_actions_one_award_per_photo_sha256')
    && sql.includes('GROUP BY user_id, verify_photo_sha256')
    && sql.includes('duplicate-photo-audit.mjs'));
  check('0013: trigger narrowed to band candidates + advisory lock',
    sql.includes('pg_advisory_xact_lock')
    && sql.includes('verify_photo_dhash_band1 = substr(candidate_dhash, 1, 3)')
    && sql.includes('verify_photo_dhash_band6 = substr(candidate_dhash, 15, 2)')
    && sql.includes("ERRCODE = 'unique_violation'"));
  const { auditDuplicatePhotos, resolutionSql, AUDIT_SAMPLE } =
    await import('../scripts/duplicate-photo-audit.mjs');
  const plan = auditDuplicatePhotos(AUDIT_SAMPLE.tables.user_actions);
  check('audit: exact + near cluster, earliest kept, cross-user ignored',
    plan.awardedRows === 4 && plan.clusters.length === 1
    && plan.clusters[0].keep.id === 'a1'
    && plan.clusters[0].duplicates.map((d) => d.id).join() === 'a2,a3'
    && plan.clusters[0].duplicates[0].exact_sha256 === true
    && plan.pointsToRemove === 22 && plan.exactShaBlockingGroups === 1);
  const emitted = resolutionSql(plan);
  check('audit SQL is review-first transaction, later rows only',
    emitted.includes('BEGIN;') && emitted.includes("'a2', 'a3'")
    && !emitted.includes("'a1'") && emitted.includes('0013'));
  check('audit of clean history finds nothing',
    auditDuplicatePhotos([
      { id: 'x1', user_id: 'u1', action_type: 'diy_completed', verify_photo_hash: `dhash:0123456789abcdef;sha256:${'c'.repeat(64)}` },
    ]).clusters.length === 0);
  check('migration probe selects every 0012 column',
    read('src/lib/migration-status.ts').includes('verify_photo_dhash_band6'));
}

// --- Item 7: WebP normalization decision + header parsing
{
  const { needsJpegNormalization, serverDecodableType } =
    await import('../src/lib/vision/image-resize.ts');
  check('small WebP normalizes, small JPEG/PNG pass through',
    needsJpegNormalization('image/webp', 800) === true
    && needsJpegNormalization('image/jpeg', 800) === false
    && needsJpegNormalization('image/png', 800) === false
    && needsJpegNormalization('image/jpeg', 4000) === true
    && serverDecodableType('image/webp') === false);
  check('verify page normalizes points photos at capture and submit',
    read('src/app/verify/page.tsx').includes('normalizeVerifyPhotoFile(file)')
    && read('src/app/verify/page.tsx').includes('normalizeVerifyPhotoFile(selectedFile)'));

  const { webpHeaderInfo, assessServerPhotoHash } =
    await import('../src/lib/verify/server-photo-hash.ts');
  const riff = (fourcc, payload) => {
    const chunkSize = Buffer.alloc(4);
    chunkSize.writeUInt32LE(payload.length, 0);
    const body = Buffer.concat([Buffer.from(`WEBP${fourcc}`), chunkSize, payload]);
    const head = Buffer.alloc(8);
    head.write('RIFF', 0); head.writeUInt32LE(body.length, 4);
    return new Uint8Array(Buffer.concat([head, body]));
  };
  // VP8X: animated+alpha flags, 640x480 canvas.
  const vp8xPayload = Buffer.alloc(10);
  vp8xPayload[0] = 0x02 | 0x10;
  vp8xPayload.writeUIntLE(639, 4, 3); vp8xPayload.writeUIntLE(479, 7, 3);
  const vp8x = webpHeaderInfo(riff('VP8X', vp8xPayload));
  check('VP8X header: size, animated, alpha',
    vp8x.format === 'VP8X' && vp8x.width === 640 && vp8x.height === 480
    && vp8x.animated === true && vp8x.hasAlpha === true);
  // VP8L: 0x2f, then width-1=99, height-1=49, alpha bit.
  const bits = 99 | (49 << 14) | (1 << 28);
  const vp8lPayload = Buffer.alloc(5);
  vp8lPayload[0] = 0x2f; vp8lPayload.writeUInt32LE(bits, 1);
  const vp8l = webpHeaderInfo(riff('VP8L', vp8lPayload));
  check('VP8L header: size + alpha, not animated',
    vp8l.format === 'VP8L' && vp8l.width === 100 && vp8l.height === 50
    && vp8l.hasAlpha === true && vp8l.animated === false);
  // VP8 lossy keyframe 320x240.
  const vp8Payload = Buffer.alloc(10);
  vp8Payload[3] = 0x9d; vp8Payload[4] = 0x01; vp8Payload[5] = 0x2a;
  vp8Payload.writeUInt16LE(320, 6); vp8Payload.writeUInt16LE(240, 8);
  const vp8 = webpHeaderInfo(riff('VP8 ', vp8Payload));
  check('VP8 header: keyframe dimensions',
    vp8.format === 'VP8' && vp8.width === 320 && vp8.height === 240);
  check('truncated/non-WebP headers parse to null',
    webpHeaderInfo(new Uint8Array([0x52, 0x49])) === null
    && webpHeaderInfo(riff('VP8X', Buffer.alloc(2))) === null);
  const assessed = assessServerPhotoHash(riff('VP8X', vp8xPayload));
  check('raw WebP still fails closed, header only diagnostic',
    assessed.dhash === null
    && assessed.unavailableReason === 'webp_no_server_decoder'
    && assessed.webp?.animated === true);
}

{
  const { assessDisposal } = await import('../src/lib/disposal.ts');
  const soaked = assessDisposal('cardboard', 'contaminated');
  check('contaminated cardboard: physical cardboard, no jurisdiction -> check local (compost vs general undecided)',
    soaked.physical_material === 'cardboard' && soaked.recyclable === false
    && soaked.material_recyclability === 'commonly_recyclable'
    && soaked.disposal_recommendation === 'check_local_rules');
  check('clean glass bottle recycles, generic glass checks local, unknown stays unknown',
    assessDisposal('glass','clean',{item:'glass bottle'}).disposal_recommendation === 'recycle'
    && assessDisposal('glass','clean').disposal_recommendation === 'check_local_rules'
    && assessDisposal(null,null).recyclable === null);
  const mig = read('supabase/migrations/0015_duplicate_trigger_fail_closed.sql');
  check('0015 trigger fails closed, no warning-skip',
    mig.includes('serialization_failure') && !mig.includes('check skipped'));
}
console.log(`\nitems-6-7-11 tests: ${passed} passed`);
