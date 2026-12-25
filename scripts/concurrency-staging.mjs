#!/usr/bin/env node
/**
 * Real concurrency checks against STAGING — DRY RUN by default.
 *
 *   node scripts/concurrency-staging.mjs            # plan only
 *   ECOVATE_STAGING_URL=https://<staging-host> \
 *   ECOVATE_STAGING_HOSTS=<staging-host>[,<ai-stub-host>] \
 *   ECOVATE_STAGING_CONFIRM=staging \
 *   ECOVATE_TOKEN_A=<staging guest token> \
 *   ECOVATE_SCAN_PAYLOAD_JSON='<valid POST /api/scan body>' \
 *     node scripts/concurrency-staging.mjs --live [--parallel 10]
 *       [--verify] [--keep-scan]
 *
 * Unlike scripts/backup-concurrency-sim.mjs (in-memory model),
 * this fires genuinely parallel HTTP requests at a staging
 * deployment and asserts the cross-instance guarantees hold:
 *
 *   1. Scan dedupe race: N identical POST /api/scan in parallel
 *      -> every response carries the SAME scanId, guest scan
 *      quota is charged exactly once, no 5xx. With
 *      ECOVATE_AI_CALLS_URL set (staging AI stub counter
 *      returning {calls}) exactly one provider call is made.
 *   2. DIY refresh race: N parallel
 *      GET /api/diy-ideas?scanId=..&refresh=1 -> identical idea
 *      titles from every response, one provider call (stub).
 *   3. Verify award race (opt-in --verify, needs
 *      ECOVATE_VERIFY_FORM_JSON: {scanId, projectTitle,
 *      challengeToken, imageDataUrl} for an uncompleted staging
 *      scan): N parallel POST /api/verify -> exactly one 200
 *      award, the rest 409, no 5xx, and the dashboard score
 *      rises by exactly the awarded points once. This burns one
 *      verify attempt on staging; use the AI stub.
 *
 * Safety: dry run sends nothing. Live refuses any host not in
 * ECOVATE_STAGING_HOSTS with ECOVATE_STAGING_CONFIRM=staging
 * (tests/staging-guard.mjs), refuses the production host even if
 * allowlisted, and never prints token values. The disposable
 * scan from scenario 1 is deleted afterwards unless --keep-scan.
 * Token A must be a guest so dashboard scan usage is readable
 * (same fixture rule as tests/staging-regression.mjs).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertStagingTarget } from '../tests/staging-guard.mjs';

export const PROD_HOST = 'ecovate.sumitkc74.com.np';

/** Count HTTP statuses: {200: n, 409: n, ...}. */
export function summarizeStatuses(statuses) {
  const counts = {};
  for (const s of statuses) counts[s] = (counts[s] ?? 0) + 1;
  return counts;
}

/**
 * Pure verdicts for the three races, so the assertions are
 * unit-testable without a staging deployment.
 * Each returns a list of failure strings (empty = pass).
 */
export function scanRaceFailures({ statuses, scanIds, usageBefore, usageAfter, aiBefore, aiAfter }) {
  const failures = [];
  if (statuses.some((s) => s >= 500)) failures.push(`scan race: 5xx in ${JSON.stringify(summarizeStatuses(statuses))}`);
  const unique = [...new Set(scanIds.filter(Boolean))];
  if (unique.length !== 1) failures.push(`scan race: expected one shared scanId, got ${unique.length}`);
  if (usageBefore === null || usageAfter === null) failures.push('scan race: guest usage unreadable (token A must be a guest)');
  else if (usageAfter - usageBefore !== 1) failures.push(`scan race: quota charged ${usageAfter - usageBefore}x, expected 1x`);
  if (aiBefore !== null && aiAfter !== null && aiAfter - aiBefore !== 1) {
    failures.push(`scan race: ${aiAfter - aiBefore} provider calls, expected 1`);
  }
  return failures;
}

export function diyRaceFailures({ statuses, titleSets, aiBefore, aiAfter }) {
  const failures = [];
  if (statuses.some((s) => s >= 500)) failures.push(`diy race: 5xx in ${JSON.stringify(summarizeStatuses(statuses))}`);
  const unique = [...new Set(titleSets)];
  if (unique.length !== 1 || unique[0] === '') failures.push('diy race: responses did not all return identical non-empty idea titles');
  if (aiBefore !== null && aiAfter !== null && aiAfter - aiBefore !== 1) {
    failures.push(`diy race: ${aiAfter - aiBefore} provider calls, expected 1`);
  }
  return failures;
}

export function verifyRaceFailures({ statuses, awardCount, awardedPoints, scoreBefore, scoreAfter }) {
  const failures = [];
  const counts = summarizeStatuses(statuses);
  if (statuses.some((s) => s >= 500)) failures.push(`verify race: 5xx in ${JSON.stringify(counts)}`);
  // A 200 alone is not an award (pending/failed verdicts are 200
  // with impactScore 0); exactly one response may award points.
  if (awardCount !== 1) failures.push(`verify race: expected exactly one awarding response, got ${awardCount}`);
  const rest = statuses.filter((s) => s !== 200);
  if (rest.some((s) => s !== 409)) failures.push(`verify race: non-200 responses must all be 409, got ${JSON.stringify(summarizeStatuses(rest))}`);
  if (scoreBefore !== null && scoreAfter !== null && awardedPoints !== null
    && scoreAfter - scoreBefore !== awardedPoints) {
    failures.push(`verify race: score rose ${scoreAfter - scoreBefore}, awarded ${awardedPoints} (double award?)`);
  }
  return failures;
}

async function main() {
  const args = process.argv.slice(2);
  const live = args.includes('--live');
  const withVerify = args.includes('--verify');
  const keepScan = args.includes('--keep-scan');
  const pIdx = args.indexOf('--parallel');
  const parallelRaw = pIdx >= 0 ? Number(args[pIdx + 1]) : 10;
  const parallel = Number.isFinite(parallelRaw) ? Math.min(50, Math.max(2, Math.floor(parallelRaw))) : 10;
  const unknown = args.filter((a, i) => !['--live', '--verify', '--keep-scan', '--parallel'].includes(a) && i !== pIdx + 1);
  if (unknown.length) {
    console.error(`usage: node scripts/concurrency-staging.mjs [--live] [--parallel N] [--verify] [--keep-scan] (unknown: ${unknown.join(' ')})`);
    process.exit(2);
  }

  const fixtures = {
    ECOVATE_STAGING_URL: process.env.ECOVATE_STAGING_URL,
    ECOVATE_TOKEN_A: process.env.ECOVATE_TOKEN_A,
    ECOVATE_SCAN_PAYLOAD_JSON: process.env.ECOVATE_SCAN_PAYLOAD_JSON,
    ECOVATE_AI_CALLS_URL: process.env.ECOVATE_AI_CALLS_URL,
    ECOVATE_VERIFY_FORM_JSON: process.env.ECOVATE_VERIFY_FORM_JSON,
  };
  const plan = {
    mode: live ? 'live' : 'dry-run',
    parallel,
    scenarios: [
      `${parallel}x parallel identical POST /api/scan -> one scanId, quota charged once`,
      `${parallel}x parallel GET /api/diy-ideas?refresh=1 -> identical titles, one provider call`,
      ...(withVerify ? [`${parallel}x parallel POST /api/verify -> one awarding 200, rest 409, score rises once`] : []),
    ],
    fixtures_present: Object.fromEntries(Object.entries(fixtures).map(([k, v]) => [k, Boolean(v)])),
    cleanup: keepScan ? 'keep disposable scan' : 'delete disposable scan afterwards',
  };
  if (!live) {
    console.log(JSON.stringify({
      ...plan,
      note: 'Dry run: nothing sent. Live needs --live, ECOVATE_STAGING_URL, ECOVATE_TOKEN_A (guest), ECOVATE_SCAN_PAYLOAD_JSON, ECOVATE_STAGING_HOSTS and ECOVATE_STAGING_CONFIRM=staging. See header.',
    }, null, 2));
    return;
  }

  const missing = ['ECOVATE_STAGING_URL', 'ECOVATE_TOKEN_A', 'ECOVATE_SCAN_PAYLOAD_JSON']
    .filter((k) => !fixtures[k]);
  if (withVerify && !fixtures.ECOVATE_VERIFY_FORM_JSON) missing.push('ECOVATE_VERIFY_FORM_JSON');
  if (missing.length) {
    console.error(`FAIL live concurrency needs: ${missing.join(', ')}`);
    process.exit(2);
  }
  const base = fixtures.ECOVATE_STAGING_URL.replace(/\/$/, '');
  const host = assertStagingTarget(base, 'staging target');
  if (host === PROD_HOST) {
    console.error('FAIL refusing production host even if allowlisted.');
    process.exit(1);
  }
  if (fixtures.ECOVATE_AI_CALLS_URL) assertStagingTarget(fixtures.ECOVATE_AI_CALLS_URL, 'AI stub counter');

  const headers = { Authorization: `Bearer ${fixtures.ECOVATE_TOKEN_A}`, 'Content-Type': 'application/json' };
  const json = async (res) => res.json().catch(() => ({}));
  const dashboard = async () => json(await fetch(`${base}/api/dashboard`, { headers, signal: AbortSignal.timeout(30000) }));
  const scanUsage = async () => {
    const d = await dashboard();
    return typeof d.guestUsage?.scans === 'number' ? d.guestUsage.scans : null;
  };
  const score = async () => {
    const d = await dashboard();
    const value = d.stats?.totalImpact ?? d.profile?.sustainability_score;
    return typeof value === 'number' ? value : null;
  };
  const aiCalls = async () => {
    if (!fixtures.ECOVATE_AI_CALLS_URL) return null;
    const d = await json(await fetch(fixtures.ECOVATE_AI_CALLS_URL, { signal: AbortSignal.timeout(15000) }));
    return typeof d.calls === 'number' ? d.calls : null;
  };

  let failures = [];
  const runId = `concurrency-${Date.now()}`;
  let payload = fixtures.ECOVATE_SCAN_PAYLOAD_JSON;
  try {
    const parsed = JSON.parse(payload);
    if (parsed && typeof parsed === 'object') {
      parsed.productName = `${parsed.productName || 'Test'} ${runId}`;
      payload = JSON.stringify(parsed);
    }
  } catch { /* payload used as-is */ }

  // 1. Scan dedupe race.
  const usageBefore = await scanUsage();
  const aiBeforeScan = await aiCalls();
  const scanResponses = await Promise.all(Array.from({ length: parallel }, async () => {
    const res = await fetch(`${base}/api/scan`, { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(90000) });
    const body = await json(res);
    return { status: res.status, scanId: body.scanId || body.scan?.id || null };
  }));
  const usageAfter = await scanUsage();
  const aiAfterScan = await aiCalls();
  failures = failures.concat(scanRaceFailures({
    statuses: scanResponses.map((r) => r.status),
    scanIds: scanResponses.map((r) => r.scanId),
    usageBefore, usageAfter, aiBefore: aiBeforeScan, aiAfter: aiAfterScan,
  }));
  const scanId = scanResponses.find((r) => r.scanId)?.scanId;
  console.log(`scan race: ${JSON.stringify(summarizeStatuses(scanResponses.map((r) => r.status)))} scanId=${scanId ?? 'none'}`);

  // 2. DIY refresh race on the disposable scan.
  if (scanId) {
    const aiBeforeDiy = await aiCalls();
    const diyUrl = `${base}/api/diy-ideas?scanId=${encodeURIComponent(scanId)}&refresh=1`;
    const diyResponses = await Promise.all(Array.from({ length: parallel }, async () => {
      const res = await fetch(diyUrl, { headers, signal: AbortSignal.timeout(90000) });
      const body = await json(res);
      return { status: res.status, titles: (body.diyIdeas || []).map((i) => i.title).join('|') };
    }));
    const aiAfterDiy = await aiCalls();
    failures = failures.concat(diyRaceFailures({
      statuses: diyResponses.map((r) => r.status),
      titleSets: diyResponses.map((r) => r.titles),
      aiBefore: aiBeforeDiy, aiAfter: aiAfterDiy,
    }));
    console.log(`diy race: ${JSON.stringify(summarizeStatuses(diyResponses.map((r) => r.status)))}`);
  } else {
    failures.push('diy race: skipped, scan race produced no scanId');
  }

  // 3. Verify award race (opt-in).
  if (withVerify) {
    const form = JSON.parse(fixtures.ECOVATE_VERIFY_FORM_JSON);
    const scoreBefore = await score();
    const verifyResponses = await Promise.all(Array.from({ length: parallel }, async () => {
      const data = new FormData();
      data.set('scanId', form.scanId);
      data.set('projectTitle', form.projectTitle);
      data.set('challengeToken', form.challengeToken);
      if (form.imageDataUrl) {
        const [meta, b64] = String(form.imageDataUrl).split(',');
        const mime = /data:([^;]+)/.exec(meta)?.[1] || 'image/jpeg';
        data.set('image', new Blob([Buffer.from(b64, 'base64')], { type: mime }), 'verify.jpg');
      }
      const res = await fetch(`${base}/api/verify`, {
        method: 'POST',
        headers: { Authorization: headers.Authorization },
        body: data,
        signal: AbortSignal.timeout(90000),
      });
      const body = await json(res);
      return { status: res.status, points: typeof body.impactScore === 'number' ? body.impactScore : null };
    }));
    const scoreAfter = await score();
    failures = failures.concat(verifyRaceFailures({
      statuses: verifyResponses.map((r) => r.status),
      awardCount: verifyResponses.filter((r) => r.status === 200 && (r.points ?? 0) > 0).length,
      awardedPoints: verifyResponses.find((r) => r.status === 200 && (r.points ?? 0) > 0)?.points ?? null,
      scoreBefore, scoreAfter,
    }));
    console.log(`verify race: ${JSON.stringify(summarizeStatuses(verifyResponses.map((r) => r.status)))}`);
  }

  if (scanId && !keepScan) {
    const cleanup = await fetch(`${base}/api/history`, {
      method: 'DELETE', headers,
      body: JSON.stringify({ type: 'scan', id: scanId }),
      signal: AbortSignal.timeout(30000),
    });
    if (cleanup.status !== 200) failures.push(`cleanup: disposable scan delete returned HTTP ${cleanup.status}`);
  }

  for (const f of failures) console.error(`FAIL ${f}`);
  console.log(failures.length
    ? `concurrency-staging: ${failures.length} failure(s)`
    : `concurrency-staging: OK (${parallel}-way races on staging)`);
  process.exit(failures.length ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
