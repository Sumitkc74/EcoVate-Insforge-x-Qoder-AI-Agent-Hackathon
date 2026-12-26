// Slice C unit checks: diy-safety, municipal rules,
// contamination guidance, ai-metrics cache/cost.
// Run: npx tsx tests/slice-c.test.mjs
import assert from 'node:assert/strict';
import { diySafetyWarnings, DIY_GENERAL_SAFETY } from '../src/lib/diy-safety.ts';
import { municipalRulesForPlace } from '../src/lib/municipal-recycling.ts';
import { contaminationGuidance, CONTAMINATION_GUIDANCE } from '../src/lib/recycling-guidance.ts';
import { summarizeAiMetrics, estimateProviderCostUsd } from '../src/lib/ai-metrics.ts';

// Safety: hazard-specific warnings only when the text has them.
const cutting = diySafetyWarnings(['Cut planter', ['Cut the metal can with scissors']]);
assert.ok(cutting.some((w) => w.startsWith('Cutting warning')));
assert.ok(cutting.some((w) => w.startsWith('Metal warning')));
assert.equal(cutting.at(-1), DIY_GENERAL_SAFETY);
const gentle = diySafetyWarnings(['Fold a paper box', ['Fold along the lines']]);
assert.deepEqual(gentle, [DIY_GENERAL_SAFETY]);

// Municipal: name match only, never ZIP guessing.
assert.equal(municipalRulesForPlace('Portland')?.id, 'portland');
assert.equal(municipalRulesForPlace('Portland, Oregon')?.id, 'portland');
// Same-name city guard: Portland, Maine must not get Oregon rules.
assert.equal(municipalRulesForPlace('Portland, Maine'), null);
assert.equal(municipalRulesForPlace('Portland, ME'), null);
assert.equal(municipalRulesForPlace('King County')?.id, 'king-county');
assert.equal(municipalRulesForPlace('97201'), null);
assert.equal(municipalRulesForPlace('Seattle'), null); // Seattle module owns it
assert.equal(municipalRulesForPlace(''), null);
for (const place of ['Portland', 'King County']) {
  const rules = municipalRulesForPlace(place);
  assert.match(rules.source.source_url, /^https:\/\/(beta\.)?(portland\.gov|your\.kingcounty\.gov)/);
  assert.equal(rules.source.checked_date, '2026-12-24');
  assert.ok(rules.generalRules.length >= 4);
}

// Contamination: mixed-material lines only for multi-material.
assert.equal(contaminationGuidance(1).length, CONTAMINATION_GUIDANCE.length);
assert.ok(contaminationGuidance(2).length > CONTAMINATION_GUIDANCE.length);

// Metrics: cache rate + cost floor with uncosted counted.
const summary = summarizeAiMetrics([
  { route: 'scan', outcome: 'ok', provider: 'gemini', latency_ms: 100, cost_usd: 0.002 },
  { route: 'scan', outcome: 'cache_hit', provider: 'cache', latency_ms: 1 },
  { route: 'verify', outcome: 'ok', provider: 'groq', latency_ms: 50, cache_hit: true, cost_usd: 0.001 },
  { route: 'verify', outcome: 'error', provider: 'groq' },
]);
assert.equal(summary.cache.hits, 2);
assert.equal(summary.cache.rate, 0.5);
assert.equal(summary.costUsd.total, 0.003);
assert.equal(summary.costUsd.costed, 2);
assert.equal(summary.costUsd.uncosted, 2);
assert.equal(summary.costUsd.byProvider.gemini, 0.002);
assert.equal(summarizeAiMetrics([]).cache.rate, null);

// Cost estimate: missing rate is null, never free.
assert.equal(estimateProviderCostUsd({ inputTokens: 1000, inputUsdPer1k: 0.1 }), 0.1);
assert.equal(estimateProviderCostUsd({ inputTokens: 1000 }), null);
assert.equal(estimateProviderCostUsd({}), null);
assert.equal(
  estimateProviderCostUsd({ inputTokens: 500, outputTokens: 500, inputUsdPer1k: 0.1, outputUsdPer1k: 0.3 }),
  0.2,
);

console.log('slice-c tests: all passed');
