// Slice B environmental/analytics checks (standalone; no
// network, no AI quota). Run: npx tsx tests/slice-b-env.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const near = (a, b) => Math.abs(a - b) < 1e-9;

// --- Separate recycle vs upcycle calculations
{
  const {
    estimateRecyclingCo2e, estimateUpcycleCo2e, estimateAvoidedCo2e,
    diyPointsForScan, factorSavingForScan, recyclingPotentialForScan,
    ASSUMED_WEIGHT_KG_BY_PACKAGING, assumedWeightKg, EMISSION_FACTOR_REFERENCES,
  } = await import('../src/lib/emission-factors.ts');
  const pet = [{ material: 'PET plastic', percentage: 100 }];
  const recycling = estimateRecyclingCo2e(pet, 0.05);
  const upcycle = estimateUpcycleCo2e(pet, 0.05);
  check('recycling = WARM avoided vs landfill', near(recycling.central, 0.06));
  check('estimateAvoidedCo2e remains the recycling figure', near(estimateAvoidedCo2e(pet, 0.05).central, 0.06));
  // Upcycle central: 0.05 x 0.625 displacement x 0.8
  // lifespan/quality x 3.9 production (avoided production only).
  check('upcycle central is a different scenario', near(upcycle.central, 0.05 * 0.5 * 3.9));
  check('upcycle low = no displacement, zero', upcycle.low === 0);
  check('upcycle high = 0.8 displacement, never full', near(upcycle.high, 0.05 * 0.8 * 3.9));
  check('recycle and upcycle differ', recycling.central !== upcycle.central);
  // Aluminium: recycling credit > upcycle central (no reprocessing credit).
  const can = [{ material: 'aluminum', percentage: 100 }];
  check('aluminium recycling > upcycle central',
    estimateRecyclingCo2e(can, 0.03).central > estimateUpcycleCo2e(can, 0.03).central);
  check('no factor, no upcycle figure',
    estimateUpcycleCo2e([{ material: 'bioplastic', percentage: 100 }], 0.05) === null);
  // Points basis is upcycle, not recycling.
  const bottle = diyPointsForScan(['PET plastic'], 'bottle');
  check('points from upcycle central', near(bottle.saving.central, 0.0145 * 0.5 * 3.9) && bottle.points === 11);
  check('recycling potential for scan separate',
    near(recyclingPotentialForScan(['PET plastic'], 'bottle').central, 0.0145 * 1.2));
  check('factorSavingForScan is upcycle basis',
    near(factorSavingForScan(['PET plastic'], 'bottle').central, bottle.saving.central));
  // Single weight table.
  check('weight table is the exported single source',
    ASSUMED_WEIGHT_KG_BY_PACKAGING.bottle === 0.05 && assumedWeightKg('can') === 0.03);
  const research = readFileSync('src/lib/agents/research-agent.ts', 'utf8');
  check('research agent has no duplicate weight table',
    !/'bottle': 0\.05/.test(research) && research.includes('estimatePackagingWeight'));
  check('factor references carry publisher URLs',
    EMISSION_FACTOR_REFERENCES.length >= 3 &&
    EMISSION_FACTOR_REFERENCES.every((r) => r.url.startsWith('https://')));
}

// --- Corrected weight/proportions: validation + recalc
{
  const { validateScanCorrection, correctionFromScanRow, correctionImpact, isMissingCorrectionColumnError } =
    await import('../src/lib/scan-corrections.ts');
  const ok = validateScanCorrection(
    { weightGrams: 200, shares: [{ material: 'glass', percentage: 75 }, { material: 'PET plastic', percentage: 25 }] },
    ['glass', 'PET plastic'],
  );
  check('valid correction normalised', ok.ok && ok.basis.weightKg === 0.2 &&
    near(ok.basis.breakdown[0].percentage, 75));
  const scaled = validateScanCorrection(
    { weightGrams: 100, shares: [{ material: 'glass', percentage: 3 }, { material: 'PET plastic', percentage: 1 }] },
    ['glass', 'PET plastic'],
  );
  check('shares scaled to 100', scaled.ok && near(scaled.basis.breakdown[0].percentage, 75));
  check('weight bounds enforced',
    !validateScanCorrection({ weightGrams: 0, shares: [{ material: 'glass', percentage: 100 }] }, ['glass']).ok &&
    !validateScanCorrection({ weightGrams: 5001, shares: [{ material: 'glass', percentage: 100 }] }, ['glass']).ok &&
    !validateScanCorrection({ weightGrams: 'x', shares: [] }, ['glass']).ok);
  check('invented material rejected',
    !validateScanCorrection({ weightGrams: 100, shares: [{ material: 'glass', percentage: 50 }, { material: 'gold', percentage: 50 }] }, ['glass']).ok);
  check('missing material rejected',
    !validateScanCorrection({ weightGrams: 100, shares: [{ material: 'glass', percentage: 100 }] }, ['glass', 'steel']).ok);
  check('all-zero shares rejected',
    !validateScanCorrection({ weightGrams: 100, shares: [{ material: 'glass', percentage: 0 }] }, ['glass']).ok);
  check('undetermined material cannot be corrected',
    !validateScanCorrection({ weightGrams: 100, shares: [{ material: 'mixed plastic', percentage: 100 }] }, ['mixed plastic']).ok);
  const impact = correctionImpact(ok.basis);
  check('correction recalculates footprint + both routes + points',
    impact.carbonFootprintKg > 0 && impact.recycling.central !== impact.upcycle.central &&
    impact.pointsIfVerified >= 10 && impact.pointsIfVerified <= 30);
  check('stored correction re-validated on read',
    correctionFromScanRow({ materials: ['glass'], corrected_weight_kg: 0.2, corrected_material_breakdown: [{ material: 'glass', percentage: 100 }] })?.weightKg === 0.2 &&
    correctionFromScanRow({ materials: ['glass'], corrected_weight_kg: 99, corrected_material_breakdown: [{ material: 'glass', percentage: 100 }] }) === null &&
    correctionFromScanRow({ materials: ['glass'] }) === null);
  check('missing correction column detected gracefully',
    isMissingCorrectionColumnError({ message: "Could not find the 'corrected_weight_kg' column" }) &&
    !isMissingCorrectionColumnError({ message: 'duplicate key' }));
  // Corrected basis feeds points.
  const { diyPointsForScan } = await import('../src/lib/emission-factors.ts');
  const correctedPoints = diyPointsForScan(['glass', 'PET plastic'], 'jar', ok.basis);
  check('points basis uses corrected weight/split',
    near(correctedPoints.saving.central, impact.upcycle.central));
}

// --- Analytics: double-count guard, material breakdown, RPC mapping
{
  const { countVerifiedImpactOnce, materialBreakdown, analyticsFromRows, analyticsFromRpc } =
    await import('../src/lib/analytics.ts');
  const actions = [
    { id: '1', scan_id: 's1', action_type: 'scanned', impact_score: 0, estimated_co2_saved: 9, created_at: '2026-12-01T00:00:00Z' },
    { id: '2', scan_id: 's1', action_type: 'diy_selected', impact_score: 0, estimated_co2_saved: 9, created_at: '2026-12-02T00:00:00Z' },
    { id: '3', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, estimated_co2_saved: 0.1, created_at: '2026-12-03T00:00:00Z' },
    { id: '4', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, estimated_co2_saved: 0.1, created_at: '2026-12-04T00:00:00Z' },
    { id: '5', scan_id: 's2', action_type: 'diy_completed', impact_score: 10, estimated_co2_saved: 0.05, created_at: '2026-12-05T00:00:00Z' },
  ];
  const totals = countVerifiedImpactOnce(actions);
  check('scan counted once (points + saving)',
    totals.totalImpact === 22 && near(totals.verifiedEstimatedCo2Kg, 0.15) &&
    totals.completedProjects === 2 && totals.duplicateCompletionsIgnored === 1);
  const breakdown = materialBreakdown([
    { id: 'a', materials: ['glass', 'Glass', 'steel'] },
    { id: 'b', materials: ['glass'] },
    { id: 'c', materials: null },
  ]);
  check('material breakdown dedupes within a scan',
    breakdown[0].material === 'glass' && breakdown[0].scans === 2 &&
    near(breakdown[0].sharePercent, 66.7));
  const fromRows = analyticsFromRows([{ id: 'a', materials: ['glass'] }], actions);
  check('fallback analytics labelled', fromRows.source === 'fallback' && fromRows.incomplete === false);
  const rpc = analyticsFromRpc([{
    total_impact: 22, completed_projects: 2, verified_estimated_co2_kg: 0.15,
    duplicate_completions_ignored: 1,
    material_breakdown: [{ material: 'glass', scans: 2, share_percent: 66.7 }],
  }], null);
  check('RPC analytics mapped', rpc?.source === 'rpc' && rpc.totalImpact === 22 &&
    rpc.materialBreakdown[0].sharePercent === 66.7);
  check('RPC error/malformed falls back (null)',
    analyticsFromRpc(null, new Error('function does not exist')) === null &&
    analyticsFromRpc([{ total_impact: 'x' }], null) === null &&
    analyticsFromRpc(null, null) === null);
}

// --- Weekly/monthly leaderboard from user_actions dates
{
  const { parseLeaderboardPeriod, leaderboardPeriodStart, periodPointsByUser, rankLeaderboard } =
    await import('../src/lib/leaderboard.ts');
  check('period parsing', parseLeaderboardPeriod('week') === 'week' &&
    parseLeaderboardPeriod('month') === 'month' && parseLeaderboardPeriod('year') === 'all' &&
    parseLeaderboardPeriod(null) === 'all');
  const now = Date.parse('2026-12-24T00:00:00Z');
  check('period windows rolling 7/30d',
    leaderboardPeriodStart('week', now) === '2026-12-17T00:00:00.000Z' &&
    leaderboardPeriodStart('month', now) === '2026-11-24T00:00:00.000Z' &&
    leaderboardPeriodStart('all', now) === null);
  const since = leaderboardPeriodStart('week', now);
  const points = periodPointsByUser([
    { id: '1', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-12-10T00:00:00Z' },
    // Duplicate completion inside window for pre-window scan: nothing again.
    { id: '2', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-12-20T00:00:00Z' },
    { id: '3', user_id: 'u1', scan_id: 's2', action_type: 'diy_completed', impact_score: 11, created_at: '2026-12-21T00:00:00Z' },
    { id: '4', user_id: 'u2', scan_id: 's3', action_type: 'diy_completed', impact_score: 11, created_at: '2026-12-22T00:00:00Z' },
  ], since);
  check('period points window + double-count guard',
    points.get('u1').points === 11 && points.get('u2').points === 11);
  const board = rankLeaderboard(
    [
      { id: 'u1', email: 'a@x.com', name: 'A', avatar: '', sustainability_score: 11, created_at: '2026-01-01T00:00:00Z' },
      { id: 'u2', email: 'b@x.com', name: 'B', avatar: '', sustainability_score: 11, created_at: '2025-01-01T00:00:00Z' },
    ],
    new Map([['u1', points.get('u1').latestAt], ['u2', points.get('u2').latestAt]]),
  );
  check('period tie breaks by latest scoring action', board[0].id === 'u2');
}

console.log(`\n${passed} passed total`);
