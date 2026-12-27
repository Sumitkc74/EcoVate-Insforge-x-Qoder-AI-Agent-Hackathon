// Slice B (round 2) checks: upcycle displacement/lifespan
// scenarios, WebP fail-closed photo hashing, ai-metrics
// cache/cost normalization + route/provider summary.
// Run: npx tsx tests/slice-b2.test.mjs (no network, no AI quota)
import assert from 'node:assert';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const near = (a, b) => Math.abs(a - b) < 1e-9;

// --- Upcycle: avoided production only, displacement < 1
{
  const {
    estimateUpcycleCo2e, upcycleSensitivity, diyPointsForScan,
    UPCYCLE_DISPLACEMENT, UPCYCLE_LIFESPAN_QUALITY, UPCYCLE_EFFECTIVE_CENTRAL,
    UPCYCLE_ESTIMATE_LABEL,
  } = await import('../src/lib/emission-factors.ts');
  const pet = [{ material: 'PET plastic', percentage: 100 }];
  const est = estimateUpcycleCo2e(pet, 0.05);
  check('displacement never reaches 1', UPCYCLE_DISPLACEMENT.high < 1 && UPCYCLE_DISPLACEMENT.central < 1);
  check('lifespan/quality capped at 1', UPCYCLE_LIFESPAN_QUALITY.high === 1);
  check('central effective factor stays 0.5 (points stable)', UPCYCLE_EFFECTIVE_CENTRAL === 0.5);
  check('low = no displacement, no avoided production', est.low === 0);
  // Central: 0.05 kg x 0.625 x 0.8 x 3.9 production, no landfill term.
  check('central is avoided production only', near(est.central, 0.05 * 0.5 * 3.9));
  // High: 0.8 displacement x full lifespan x production high (3.9), not full.
  check('high is capped below full production', near(est.high, 0.05 * 0.8 * 3.9) && est.high < 0.05 * 3.9);
  const scenarios = upcycleSensitivity(pet, 0.05);
  check('sensitivity scenarios labelled and ordered',
    scenarios.map((s) => s.id).join(',') === 'low,shortLived,central,high' &&
    scenarios.every((s) => s.label.length > 10) &&
    scenarios[1].estimate.central < scenarios[2].estimate.central &&
    near(scenarios[2].estimate.central, est.central));
  check('short-lived sensitivity uses quarter lifespan',
    near(scenarios[1].effectiveFactor, 0.625 * 0.25));
  check('label says avoided production only, one route',
    /avoided production only/i.test(UPCYCLE_ESTIMATE_LABEL) && /one item, one route/i.test(UPCYCLE_ESTIMATE_LABEL));
  // Points: formula unchanged; the material-aware weight
  // centrals move light plastic/aluminium down (published
  // ~14.5 g PET bottle, ~13 g drink can). Past awards stand.
  check('PET bottle 11 points on published-example weight', diyPointsForScan(['PET plastic'], 'bottle').points === 11);
  check('aluminium can 11 points on published-example weight', diyPointsForScan(['aluminum'], 'can').points === 11);
  check('cardboard box 11 points (landfill term dropped, documented)',
    diyPointsForScan(['cardboard'], 'box').points === 11);
}

// --- Photo hash: client dHash never trusted; WebP fails closed
{
  const { resolvePhotoHashes, formatPhotoHashes, parsePhotoHashes, isDuplicatePhoto } =
    await import('../src/lib/verify/photo-hash.ts');
  const { assessServerPhotoHash } = await import('../src/lib/verify/server-photo-hash.ts');
  const sha = 'a'.repeat(64);
  const webp = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8Lxxxx', 'binary');
  const assessed = assessServerPhotoHash(webp);
  check('WebP near-duplicate check unavailable with reason',
    assessed.dhash === null && assessed.nearDuplicateCheck === 'unavailable' &&
    assessed.unavailableReason === 'webp_no_server_decoder' && assessed.imageType === 'image/webp');
  const resolvedWebp = resolvePhotoHashes({
    serverDhash: assessed.dhash, clientDhash: '0123456789abcdef', sha256: sha,
  });
  check('WebP + client dHash is not points-eligible (fail closed)',
    resolvedWebp.pointsEligible === false && resolvedWebp.hashes.dhash === null &&
    resolvedWebp.clientDhashIgnored === true && resolvedWebp.nearDuplicateCheck === 'unavailable');
  const resolvedServer = resolvePhotoHashes({
    serverDhash: '0123456789abcdef', clientDhash: 'ffffffffffffffff', sha256: sha,
  });
  check('server dHash wins, client ignored, eligible',
    resolvedServer.pointsEligible === true &&
    resolvedServer.hashes.dhash === '0123456789abcdef' &&
    resolvedServer.hashes.dhashSource === 'server');
  check('stored string carries provenance and round-trips',
    formatPhotoHashes(resolvedServer.hashes) === `dhash:0123456789abcdef;src:server;sha256:${sha}` &&
    parsePhotoHashes(formatPhotoHashes(resolvedServer.hashes)).dhashSource === 'server');
  check('client dHash is never stored',
    formatPhotoHashes({ dhash: '0123456789abcdef', sha256: sha, dhashSource: 'client' }) === `sha256:${sha}`);
  check('legacy stored hash parses with unknown provenance',
    parsePhotoHashes(`dhash:0123456789abcdef;sha256:${sha}`).dhashSource === null);
  check('client-sourced candidate cannot pass near-duplicate check',
    !isDuplicatePhoto(
      { dhash: 'ffffffffffffffff', sha256: null, dhashSource: 'client' },
      { dhash: 'ffffffffffffffff', sha256: null, dhashSource: 'server' },
    ));
  check('exact bytes still duplicate regardless of dHash source',
    isDuplicatePhoto({ dhash: null, sha256: sha, dhashSource: 'client' }, { dhash: null, sha256: sha }));
  check('server candidate vs legacy previous still compared',
    isDuplicatePhoto(
      { dhash: 'ffffffffffffffff', sha256: null, dhashSource: 'server' },
      parsePhotoHashes('dhash:fffffffffffffffe'),
    ));
  check('corrupt JPEG assessed undecodable, not webp',
    assessServerPhotoHash(Buffer.from([0xff, 0xd8, 0xff, 0x00])).unavailableReason === 'undecodable');
}

// --- ai-metrics: cache/cost normalization, explicit uncosted
{
  const { aiMetricRow, normalizeAiMetricExtra, summarizeAiMetrics, providerRatesFromEnv } =
    await import('../src/lib/ai-metrics.ts');
  const cacheRow = aiMetricRow('diy', 'cache_hit', { provider: 'cache', cacheHit: true, latencyMs: 5 });
  check('cache hit is explicit zero cost',
    cacheRow.cache_hit === true && cacheRow.cost_usd === 0 && cacheRow.cost_status === 'cache_hit');
  const noTokens = aiMetricRow('verify', 'diy_completed', { cacheHit: false });
  check('provider row without tokens is explicitly uncosted',
    noTokens.cost_usd === null && noTokens.cost_status === 'uncosted_no_tokens' && noTokens.cache_hit === false);
  const noProvider = aiMetricRow('scan', 'ok', { source: 'manual', cacheHit: false, noProviderCall: true });
  check('no-provider-call row is explicit zero',
    noProvider.cost_usd === 0 && noProvider.cost_status === 'no_provider_call');
  const tokened = normalizeAiMetricExtra(
    { cacheHit: false, inputTokens: 1000, outputTokens: 500, inputUsdPer1k: 0.1, outputUsdPer1k: 0.3 },
    'gemini', {},
  );
  check('tokens x caller rates costed', tokened.cost_usd === 0.25 && tokened.cost_status === 'costed' &&
    tokened.input_tokens === 1000 && tokened.output_tokens === 500);
  const tokenedEnv = normalizeAiMetricExtra(
    { inputTokens: 2000, outputTokens: 0 }, 'gemini',
    { AI_COST_GEMINI_INPUT_USD_PER_1K: '0.05', AI_COST_GEMINI_OUTPUT_USD_PER_1K: '0.2' },
  );
  check('tokens x env rates costed', tokenedEnv.cost_usd === 0.1 && tokenedEnv.cost_status === 'costed');
  const noRate = normalizeAiMetricExtra({ inputTokens: 100 }, 'groq', {});
  check('tokens without any rate: uncosted_no_rate, never free',
    noRate.cost_usd === null && noRate.cost_status === 'uncosted_no_rate');
  check('env rates unset are null, not zero',
    providerRatesFromEnv('gemini', {}).inputUsdPer1k === null);
  check('garbage tokens/cost ignored, not recorded',
    normalizeAiMetricExtra({ inputTokens: -5, costUsd: 'x' }, 'gemini', {}).cost_status === 'uncosted_no_tokens');

  const summary = summarizeAiMetrics([
    { route: 'diy', outcome: 'cache_hit', provider: 'cache', cache_hit: true, cost_usd: 0, cost_status: 'cache_hit' },
    { route: 'diy', outcome: 'ok', provider: 'gemini', cache_hit: false, cost_usd: 0.01, cost_status: 'costed', input_tokens: 100, output_tokens: 50 },
    { route: 'scan', outcome: 'ok', provider: 'gemini', cache_hit: false, cost_status: 'uncosted_no_tokens' },
    { route: 'verify', outcome: 'diy_completed' },
  ]);
  check('summary cache hits/misses/unknown + knownRate',
    summary.cache.hits === 1 && summary.cache.misses === 2 && summary.cache.unknown === 1 &&
    summary.cache.rate === 0.25 && summary.cache.knownRate === 0.333);
  check('summary cost by route/provider/status',
    summary.costUsd.total === 0.01 && summary.costUsd.byRoute.diy === 0.01 &&
    summary.costUsd.byProvider.gemini === 0.01 &&
    summary.costUsd.byStatus.uncosted_no_tokens === 1 && summary.costUsd.byStatus.unknown === 1 &&
    summary.costUsd.uncosted === 2);
  check('summary per-route and per-provider buckets',
    summary.byRoute.diy.cacheHits === 1 && summary.byRoute.diy.costed === 2 &&
    summary.providerSummary.gemini.total === 2 && summary.providerSummary.gemini.uncosted === 1 &&
    summary.providerSummary.unknown.total === 1);
  check('summary token totals', summary.tokens.input === 100 && summary.tokens.output === 50 &&
    summary.tokens.rowsWithTokens === 1);
  check('empty summary cache rates null',
    summarizeAiMetrics([]).cache.rate === null && summarizeAiMetrics([]).cache.knownRate === null);
}

console.log(`\n${passed} passed total`);
