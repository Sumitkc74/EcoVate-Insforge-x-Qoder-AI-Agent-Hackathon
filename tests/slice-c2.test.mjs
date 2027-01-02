// Slice C (round 2) checks: leaderboard cache invalidation,
// duplicate-photo band lookup, operational alert rules, and
// WebP verify feasibility/fail-closed.
// Run: npx tsx tests/slice-c2.test.mjs (no network, no AI quota)
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

// --- Leaderboard cache: invalidation + in-flight generation
{
  const {
    getCachedBoard, setCachedBoard, invalidateLeaderboardCache,
    leaderboardCacheGeneration, LEADERBOARD_CACHE_TTL_MS,
  } = await import('../src/lib/leaderboard-cache.ts');
  const body = { success: true, period: 'all', leaderboard: [{ id: 'u1' }] };
  const gen = leaderboardCacheGeneration();
  check('cache stores and serves within TTL',
    setCachedBoard('all', body, gen, ['a@example.com'], 1_000) &&
    getCachedBoard('all', 1_000 + LEADERBOARD_CACHE_TTL_MS - 1)?.body === body &&
    getCachedBoard('all', 1_000)?.memberEmails[0] === 'a@example.com');
  check('cache expires at TTL',
    getCachedBoard('all', 1_000 + LEADERBOARD_CACHE_TTL_MS) === null);
  // Privacy change during an in-flight compute: the stale
  // result must not repopulate the cache.
  const staleGen = leaderboardCacheGeneration();
  setCachedBoard('week', { success: true, period: 'week', leaderboard: [] }, staleGen);
  invalidateLeaderboardCache('test opt-out');
  check('invalidation drops every period',
    getCachedBoard('all') === null && getCachedBoard('week') === null);
  check('pre-invalidation compute cannot repopulate cache',
    setCachedBoard('all', body, staleGen) === false &&
    getCachedBoard('all') === null);
  check('post-invalidation compute stores normally',
    setCachedBoard('all', body, leaderboardCacheGeneration()) === true &&
    getCachedBoard('all')?.body === body);
  invalidateLeaderboardCache('test cleanup');
}

// --- Duplicate-photo bands: pigeonhole property
{
  const {
    dhashBands, duplicateLookupFilter, hammingDistance,
    DUPLICATE_DHASH_MAX_DISTANCE, DHASH_BAND_RANGES,
  } = await import('../src/lib/verify/photo-hash.ts');
  check('six bands cover the 16 hex chars',
    DHASH_BAND_RANGES.length === 6 &&
    DHASH_BAND_RANGES[0][0] === 0 && DHASH_BAND_RANGES[5][1] === 16 &&
    dhashBands('0123456789abcdef').join('') === '0123456789abcdef');
  check('invalid dhash has no bands', dhashBands('xyz') === null);
  // Deterministic pseudo-random hashes; flip up to the
  // duplicate distance in bits and require a shared band.
  let seed = 42;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed; };
  let shared = 0;
  let trials = 0;
  for (let t = 0; t < 300; t += 1) {
    let bits = '';
    for (let i = 0; i < 64; i += 1) bits += rand() % 2 ? '1' : '0';
    const flipped = bits.split('');
    const flips = 1 + (rand() % DUPLICATE_DHASH_MAX_DISTANCE);
    const positions = new Set();
    while (positions.size < flips) positions.add(rand() % 64);
    for (const pos of positions) flipped[pos] = flipped[pos] === '1' ? '0' : '1';
    const toHex = (b) => {
      let hex = '';
      for (let i = 0; i < 64; i += 4) hex += parseInt(b.slice(i, i + 4), 2).toString(16);
      return hex;
    };
    const a = toHex(bits);
    const b = toHex(flipped.join(''));
    assert(hammingDistance(a, b) <= DUPLICATE_DHASH_MAX_DISTANCE);
    trials += 1;
    const bandsA = dhashBands(a);
    const bandsB = dhashBands(b);
    if (bandsA.some((band, i) => band === bandsB[i])) shared += 1;
  }
  check(`near-duplicates always share a band (${shared}/${trials})`, shared === trials);
  const sha = 'a'.repeat(64);
  const filter = duplicateLookupFilter({ dhash: '0123456789abcdef', sha256: sha });
  check('lookup filter covers all bands + exact sha',
    // 6 full bands + 6 crop bands (0022) + exact sha: each
    // candidate hash queries both prior band families.
    filter.split(',').length === 13 &&
    filter.includes('verify_photo_dhash_band1.eq.012') &&
    filter.includes('verify_photo_dhash_band6.eq.ef') &&
    filter.includes('verify_photo_crop_dhash_band1.eq.012') &&
    filter.includes('verify_photo_crop_dhash_band6.eq.ef') &&
    filter.includes(`verify_photo_sha256.eq.${sha}`));
  check('lookup filter null without hashes',
    duplicateLookupFilter({ dhash: null, sha256: null }) === null);
  check('lookup filter sha-only for legacy rows',
    duplicateLookupFilter({ dhash: null, sha256: sha }) === `verify_photo_sha256.eq.${sha}`);
}

// --- Alert rules: thresholds, provider, latency, migration
{
  const {
    alertSignalsForMetric, alertThresholdsFromEnv, migrationAlertSignal,
    metricProvider, DEFAULT_ALERT_THRESHOLDS,
  } = await import('../src/lib/alert-rules.ts');
  const keys = (signals) => signals.map((s) => s.key);
  check('route failure signal keeps original key/threshold',
    keys(alertSignalsForMetric('scan', 'error')).join() === 'scan' &&
    alertSignalsForMetric('scan', 'error')[0].threshold === 5);
  check('guest limit keeps its higher threshold',
    alertSignalsForMetric('guest_limit', 'hit')[0].threshold === 10);
  check('provider failure alerts as the provider too',
    keys(alertSignalsForMetric('benchmark', 'error', { provider: 'Gemini', unavailable: true }))
      .join() === 'benchmark,provider:gemini');
  check('scan sources are not providers',
    metricProvider({ source: 'ai_vision' }) === null &&
    metricProvider({ source: 'manual' }) === null &&
    metricProvider({ provider: 'cache' }) === null &&
    metricProvider({ provider: 'groq' }) === 'groq');
  check('success is not a failure signal',
    alertSignalsForMetric('scan', 'ok', { provider: 'gemini' }).length === 0);
  check('unavailable counts as failure even on ok outcome',
    keys(alertSignalsForMetric('verify', 'diy_pending', { unavailable: true })).join() === 'verify');
  const slow = alertSignalsForMetric('diy', 'ok', { latencyMs: 25_000 });
  check('slow calls feed the latency signal',
    keys(slow).join() === 'latency:diy' && slow[0].threshold === 5 &&
    slow[0].describe(5).includes('20s or longer'));
  check('fast calls do not',
    alertSignalsForMetric('diy', 'ok', { latencyMs: 19_999 }).length === 0);
  check('slow provider failure feeds all three signals',
    keys(alertSignalsForMetric('scan', 'error', { provider: 'groq', latencyMs: 60_000 }))
      .join() === 'scan,provider:groq,latency:scan');
  const mig = migrationAlertSignal('user_actions.verify_photo_hash_bands');
  check('migration alert: threshold 1, daily cooldown, no detail leak',
    mig.threshold === 1 &&
    mig.cooldownMs === 24 * 60 * 60 * 1000 &&
    mig.key === 'migration:user_actions.verify_photo_hash_bands' &&
    mig.describe(1).includes('/api/metrics'));
  const tuned = alertThresholdsFromEnv({
    ALERT_PROVIDER_FAILURES: '3',
    ALERT_LATENCY_MS: '45000',
    ALERT_COST_USD_PER_HOUR: '2.50',
    ALERT_ROUTE_FAILURES: 'not-a-number',
  });
  check('env thresholds tune, invalid falls back, cost opt-in',
    tuned.providerFailures === 3 && tuned.latencyMs === 45_000 &&
    tuned.costUsdPerHour === 2.5 &&
    tuned.routeFailures === DEFAULT_ALERT_THRESHOLDS.routeFailures &&
    alertThresholdsFromEnv({}).costUsdPerHour === null &&
    alertThresholdsFromEnv({ ALERT_COST_USD_PER_HOUR: '0' }).costUsdPerHour === null);
}

// --- WebP verify: sharp declared; corrupt WebP still fails closed
{
  const pkg = JSON.parse(read('package.json'));
  const declared = { ...pkg.dependencies, ...pkg.devDependencies };
  check('declared image decoders include sharp for server WebP',
    Boolean(declared['jpeg-js']) && Boolean(declared.pngjs) && Boolean(declared.sharp));
  const { assessServerPhotoHash } = await import('../src/lib/verify/server-photo-hash.ts');
  // Minimal RIFF/WEBP header: enough for type detection.
  const webp = Buffer.concat([
    Buffer.from('RIFF'), Buffer.from([16, 0, 0, 0]),
    Buffer.from('WEBPVP8 '), Buffer.alloc(8),
  ]);
  const assessed = assessServerPhotoHash(new Uint8Array(webp));
  check('WebP near-duplicate check unavailable, reason stated',
    assessed.dhash === null &&
    assessed.nearDuplicateCheck === 'unavailable' &&
    assessed.unavailableReason === 'webp_no_server_decoder');
  const { resolvePhotoHashes } = await import('../src/lib/verify/photo-hash.ts');
  const resolved = resolvePhotoHashes({
    serverDhash: assessed.dhash,
    clientDhash: '0123456789abcdef',
    sha256: 'b'.repeat(64),
  });
  check('WebP points mode fails closed, client hash ignored',
    resolved.pointsEligible === false && resolved.clientDhashIgnored === true);
}

// --- Wiring (source-level, same style as other slices)
{
  const leaderboard = read('src/app/api/leaderboard/route.ts');
  check('leaderboard: no shared-cache header, hit revalidated',
    !leaderboard.includes("'Cache-Control': 's-maxage") &&
    leaderboard.includes('cachedBoardStillCurrent') &&
    leaderboard.includes("invalidateLeaderboardCache('cached board failed privacy revalidation')"));
  const profile = read('src/app/api/profile/route.ts');
  check('profile invalidates board on opt-out and name/avatar',
    profile.includes("invalidateLeaderboardCache('leaderboard opt-out changed')") &&
    profile.includes("invalidateLeaderboardCache('profile name/avatar changed')"));
  check('account + guest deletion invalidate board',
    read('src/app/api/account/route.ts').includes("invalidateLeaderboardCache('account deleted')") &&
    read('src/app/api/guest/route.ts').includes("invalidateLeaderboardCache('guest account deleted')"));
  // Points changes invalidate too, not just privacy changes:
  // verify award (only when the row saved), every history
  // delete branch, guest migration and legacy adoption
  // (points + name + row delete), and deleteGuestAccount
  // itself so the guest-expiry sweep is covered.
  check('points changes invalidate board (verify/history/merge/adopt/sweep)',
    read('src/app/api/verify/route.ts').includes(
      "if (saved) invalidateLeaderboardCache('points changed (verify)')") &&
    (read('src/app/api/history/route.ts')
      .match(/invalidateLeaderboardCache\('points changed \(history delete\)'\)/g) || []).length === 4 &&
    read('src/app/api/migrate-guest/route.ts').includes(
      "invalidateLeaderboardCache('guest migrated (points/name/delete)')") &&
    read('src/app/api/adopt-legacy-account/route.ts').includes(
      "invalidateLeaderboardCache('legacy account adopted (points/name/delete)')") &&
    read('src/lib/auth/server-auth.ts').includes(
      "invalidateLeaderboardCache('account deleted (rows removed)')"));
  const verify = read('src/app/api/verify/route.ts');
  check('verify: indexed lookup first, full-scan fallback, 409 race',
    verify.includes('duplicateLookupFilter(photoHashes)') &&
    verify.includes("warnMissingMigration(\n              'user_actions.verify_photo_hash_bands'") &&
    verify.includes('!indexedLookupDone && !duplicate') &&
    verify.includes('Points were already awarded for this project or photo'));
  const sql = read('supabase/migrations/0012_duplicate_photo_bands.sql');
  check('migration 0012: bands, indexes, concurrent trigger',
    sql.includes('verify_photo_dhash_band6') &&
    sql.includes('user_actions_photo_band1_idx') &&
    sql.includes('pg_advisory_xact_lock') &&
    sql.includes("ERRCODE = 'unique_violation'") &&
    // Band offsets in the stored string match DHASH_BAND_RANGES.
    sql.includes('substr(verify_photo_hash, 7, 3)') &&
    sql.includes('substr(verify_photo_hash, 21, 2)'));
  const alerts = read('src/lib/alerts.ts');
  check('alerts: signals, cost budget, migration entry point',
    alerts.includes('alertSignalsForMetric') &&
    alerts.includes("'cost:hourly'") &&
    alerts.includes('export function recordMigrationAlert'));
  check('migration warnings alert the owner',
    read('src/lib/migration-status.ts').includes('recordMigrationAlert(id)'));
}

console.log(`\nslice-c2 tests: ${passed} passed`);
