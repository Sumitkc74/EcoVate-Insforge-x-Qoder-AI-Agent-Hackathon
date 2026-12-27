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
 * Safety: dry run sends nothing and prints the plan plus
 * offline fixture warnings (bad payload/verify JSON, production
 * or non-https or non-allowlisted hosts, confirm mismatch —
 * field names only, never values). Live refuses on any warning
 * before the first request, refuses any host not in
 * ECOVATE_STAGING_HOSTS with ECOVATE_STAGING_CONFIRM=staging
 * (tests/staging-guard.mjs), refuses the production host even if
 * allowlisted (app and AI stub alike), never follows redirects,
 * and never prints token values. Before mutating anything it
 * proves guest usage (and, when configured, the AI stub counter
 * and dashboard score) are readable, so a verdict can never be
 * silently unproven. The disposable scan from scenario 1 is
 * deleted afterwards unless --keep-scan, including when a race
 * fails partway. Token A must be a guest so dashboard scan
 * usage is readable (same fixture rule as
 * tests/staging-regression.mjs).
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
// Shared provider-call verdict: when a stub counter is
// configured (aiConfigured) but unreadable, that is a failure,
// not a silent skip — otherwise a dead stub would let a race
// that made N provider calls pass unnoticed. Both counts null
// with no aiConfigured flag means "no stub", the historical
// calling convention the offline tests use.
function aiCallFailures(label, { aiBefore, aiAfter, aiConfigured }) {
  if (aiConfigured && (aiBefore === null || aiAfter === null)) {
    return [`${label}: AI stub counter configured but unreadable - provider-call count unproven`];
  }
  if (aiBefore !== null && aiAfter !== null && aiAfter - aiBefore !== 1) {
    return [`${label}: ${aiAfter - aiBefore} provider calls, expected 1`];
  }
  return [];
}

export function scanRaceFailures({ statuses, scanIds, usageBefore, usageAfter, aiBefore, aiAfter, aiConfigured }) {
  const failures = [];
  // Every racer must succeed: one 200 plus nine 429s sharing its
  // scanId is a rate-limit artefact, not a dedupe proof.
  if (statuses.some((s) => s !== 200)) failures.push(`scan race: every response must be 200, got ${JSON.stringify(summarizeStatuses(statuses))}`);
  const unique = [...new Set(scanIds.filter(Boolean))];
  if (unique.length !== 1) failures.push(`scan race: expected one shared scanId, got ${unique.length}`);
  if (usageBefore === null || usageAfter === null) failures.push('scan race: guest usage unreadable (token A must be a guest)');
  else if (usageAfter - usageBefore !== 1) failures.push(`scan race: quota charged ${usageAfter - usageBefore}x, expected 1x`);
  failures.push(...aiCallFailures('scan race', { aiBefore, aiAfter, aiConfigured }));
  return failures;
}

export function diyRaceFailures({ statuses, titleSets, aiBefore, aiAfter, aiConfigured }) {
  const failures = [];
  if (statuses.some((s) => s !== 200)) failures.push(`diy race: every response must be 200, got ${JSON.stringify(summarizeStatuses(statuses))}`);
  const unique = [...new Set(titleSets)];
  if (unique.length !== 1 || unique[0] === '') failures.push('diy race: responses did not all return identical non-empty idea titles');
  failures.push(...aiCallFailures('diy race', { aiBefore, aiAfter, aiConfigured }));
  return failures;
}

export function verifyRaceFailures({ statuses, awardCount, awardedPoints, scoreBefore, scoreAfter }) {
  const failures = [];
  const counts = summarizeStatuses(statuses);
  if (statuses.some((s) => s >= 500)) failures.push(`verify race: 5xx in ${JSON.stringify(counts)}`);
  // A 200 alone is not an award (pending/failed verdicts are 200
  // with impactScore 0); exactly one response may award points,
  // and it must be the only 200 — a second non-awarding 200
  // means a racer was let through the claim, just not paid.
  if (awardCount !== 1) failures.push(`verify race: expected exactly one awarding response, got ${awardCount}`);
  if (statuses.filter((s) => s === 200).length !== 1) {
    failures.push(`verify race: expected exactly one 200 (the award), rest 409, got ${JSON.stringify(counts)}`);
  }
  const rest = statuses.filter((s) => s !== 200);
  if (rest.some((s) => s !== 409)) failures.push(`verify race: non-200 responses must all be 409, got ${JSON.stringify(summarizeStatuses(rest))}`);
  if (scoreBefore === null || scoreAfter === null) {
    failures.push('verify race: dashboard score unreadable - double-award check unproven');
  } else if (awardedPoints !== null && scoreAfter - scoreBefore !== awardedPoints) {
    failures.push(`verify race: score rose ${scoreAfter - scoreBefore}, awarded ${awardedPoints} (double award?)`);
  }
  return failures;
}

const USAGE = 'usage: node scripts/concurrency-staging.mjs [--live | --dry-run] [--parallel N] [--verify] [--keep-scan]';

/**
 * Strict CLI parsing, exported for offline tests. An invalid
 * --parallel used to silently fall back to 10 (and 999 silently
 * clamp to 50): a live run must fire the parallelism the
 * operator asked for, or refuse.
 */
export function parseConcurrencyArgs(args) {
  const parsed = { live: false, dryRun: false, withVerify: false, keepScan: false, parallel: 10 };
  const seen = new Set();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const flag = arg.startsWith('--parallel=') ? '--parallel' : arg;
    if (!['--live', '--dry-run', '--verify', '--keep-scan', '--parallel'].includes(flag)) {
      throw new Error(`${USAGE} (unknown: ${arg})`);
    }
    if (seen.has(flag)) throw new Error(`${USAGE} (${flag} given twice)`);
    seen.add(flag);
    if (flag === '--live') parsed.live = true;
    else if (flag === '--dry-run') parsed.dryRun = true;
    else if (flag === '--verify') parsed.withVerify = true;
    else if (flag === '--keep-scan') parsed.keepScan = true;
    else {
      const value = arg.startsWith('--parallel=') ? arg.slice('--parallel='.length) : args[i + 1];
      if (arg === '--parallel') i += 1;
      const n = Number(value);
      if (!value || !Number.isInteger(n) || n < 2 || n > 50) {
        throw new Error(`${USAGE} (--parallel needs an integer 2-50)`);
      }
      parsed.parallel = n;
    }
  }
  if (parsed.live && parsed.dryRun) throw new Error(`${USAGE} (--live and --dry-run conflict)`);
  return parsed;
}

/**
 * Offline fixture checks: no network, no fixture values in the
 * output (the scan payload carries a photo, the verify form a
 * challenge token — only field names are reported). Dry-run
 * prints these as warnings; live refuses on any of them before
 * the first request, so a malformed verify form cannot surface
 * only after the scan/DIY races already mutated staging.
 */
export function concurrencyPreflight(env, { withVerify }) {
  const warnings = [];
  const allowlist = (env.ECOVATE_STAGING_HOSTS || '')
    .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  const checkUrl = (name) => {
    const value = env[name];
    if (!value) return;
    let url;
    try { url = new URL(value); } catch {
      warnings.push(`${name} is not a valid URL`);
      return;
    }
    const host = url.hostname.toLowerCase();
    if (host === PROD_HOST) warnings.push(`${name} points at the production host - refused even if allowlisted`);
    const local = host === 'localhost' || host === '127.0.0.1';
    if (url.protocol !== 'https:' && !local) warnings.push(`${name} is not https - the token would cross the network in clear text`);
    if (allowlist.length > 0 && !allowlist.includes(host)) warnings.push(`${name} host ${host} is not in ECOVATE_STAGING_HOSTS`);
  };
  checkUrl('ECOVATE_STAGING_URL');
  checkUrl('ECOVATE_AI_CALLS_URL');
  if (env.ECOVATE_SCAN_PAYLOAD_JSON) {
    try {
      const payload = JSON.parse(env.ECOVATE_SCAN_PAYLOAD_JSON);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).length === 0) {
        warnings.push('ECOVATE_SCAN_PAYLOAD_JSON must be a non-empty JSON object (a valid POST /api/scan body)');
      }
    } catch {
      warnings.push('ECOVATE_SCAN_PAYLOAD_JSON is not valid JSON');
    }
  }
  if (withVerify && env.ECOVATE_VERIFY_FORM_JSON) {
    try {
      const form = JSON.parse(env.ECOVATE_VERIFY_FORM_JSON);
      const missingFields = ['scanId', 'projectTitle', 'challengeToken', 'imageDataUrl']
        .filter((f) => !form?.[f]);
      if (missingFields.length) {
        warnings.push(`ECOVATE_VERIFY_FORM_JSON is missing field(s): ${missingFields.join(', ')}`);
      }
    } catch {
      warnings.push('ECOVATE_VERIFY_FORM_JSON is not valid JSON');
    }
  }
  if (env.ECOVATE_STAGING_CONFIRM && env.ECOVATE_STAGING_CONFIRM !== 'staging') {
    warnings.push("ECOVATE_STAGING_CONFIRM is set but is not 'staging'");
  }
  return warnings;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    console.log('Dry run by default (plan only, nothing sent); --live runs the races on staging.');
    return;
  }
  let live;
  let withVerify;
  let keepScan;
  let parallel;
  try {
    ({ live, withVerify, keepScan, parallel } = parseConcurrencyArgs(args));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }

  const fixtures = {
    ECOVATE_STAGING_URL: process.env.ECOVATE_STAGING_URL,
    ECOVATE_TOKEN_A: process.env.ECOVATE_TOKEN_A,
    ECOVATE_SCAN_PAYLOAD_JSON: process.env.ECOVATE_SCAN_PAYLOAD_JSON,
    ECOVATE_AI_CALLS_URL: process.env.ECOVATE_AI_CALLS_URL,
    ECOVATE_VERIFY_FORM_JSON: process.env.ECOVATE_VERIFY_FORM_JSON,
    ECOVATE_STAGING_HOSTS: process.env.ECOVATE_STAGING_HOSTS,
    ECOVATE_STAGING_CONFIRM: process.env.ECOVATE_STAGING_CONFIRM,
  };
  const warnings = concurrencyPreflight(process.env, { withVerify });
  const plan = {
    mode: live ? 'live' : 'dry-run',
    parallel,
    scenarios: [
      `${parallel}x parallel identical POST /api/scan -> one scanId, quota charged once`,
      `${parallel}x parallel GET /api/diy-ideas?refresh=1 -> identical titles, one provider call`,
      ...(withVerify ? [`${parallel}x parallel POST /api/verify -> one awarding 200, rest 409, score rises once`] : []),
    ],
    fixtures_present: Object.fromEntries(Object.entries(fixtures).map(([k, v]) => [k, Boolean(v)])),
    warnings,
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
  if (warnings.length) {
    for (const warning of warnings) console.error(`FAIL ${warning}`);
    console.error('refusing to run live with this configuration; no requests were made');
    process.exit(1);
  }
  const base = fixtures.ECOVATE_STAGING_URL.replace(/\/$/, '');
  const host = assertStagingTarget(base, 'staging target');
  if (host === PROD_HOST) {
    console.error('FAIL refusing production host even if allowlisted.');
    process.exit(1);
  }
  if (fixtures.ECOVATE_AI_CALLS_URL) {
    const aiHost = assertStagingTarget(fixtures.ECOVATE_AI_CALLS_URL, 'AI stub counter');
    if (aiHost === PROD_HOST) {
      console.error('FAIL refusing production host for AI stub counter.');
      process.exit(1);
    }
  }

  const headers = { Authorization: `Bearer ${fixtures.ECOVATE_TOKEN_A}`, 'Content-Type': 'application/json' };
  const aiConfigured = Boolean(fixtures.ECOVATE_AI_CALLS_URL);
  // Redirects are never followed: credentials go only to the
  // allowlisted host, and a 3xx is reported as itself. Network
  // errors become status 0 / null so one timed-out racer is a
  // recorded failure, not a crashed run that skips cleanup.
  const safeFetch = async (url, options = {}) => {
    try {
      return await fetch(url, { redirect: 'manual', ...options });
    } catch {
      return null;
    }
  };
  const json = async (res) => (res ? res.json().catch(() => ({})) : {});
  const dashboard = async () => json(await safeFetch(`${base}/api/dashboard`, { headers, signal: AbortSignal.timeout(30000) }));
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
    if (!aiConfigured) return null;
    const d = await json(await safeFetch(fixtures.ECOVATE_AI_CALLS_URL, { signal: AbortSignal.timeout(15000) }));
    return typeof d.calls === 'number' ? d.calls : null;
  };

  // Readability preflight, before anything mutates staging or
  // spends quota: a non-guest token (usage unreadable), an
  // unreadable score (verify), or a dead AI stub would each make
  // a race verdict meaningless, so refuse up front.
  const usageBefore = await scanUsage();
  if (usageBefore === null) {
    console.error('FAIL guest scan usage unreadable before the race (token A must be a staging guest); nothing sent');
    process.exit(1);
  }
  if (aiConfigured && (await aiCalls()) === null) {
    console.error('FAIL AI stub counter configured but unreadable; nothing sent');
    process.exit(1);
  }
  if (withVerify && (await score()) === null) {
    console.error('FAIL dashboard score unreadable before the verify race; nothing sent');
    process.exit(1);
  }

  let failures = [];
  let scanId = null;
  const runId = `concurrency-${Date.now()}`;
  // Payload shape was validated in preflight; the run id makes
  // this run's scan distinct from a previous run's.
  const parsedPayload = JSON.parse(fixtures.ECOVATE_SCAN_PAYLOAD_JSON);
  parsedPayload.productName = `${parsedPayload.productName || 'Test'} ${runId}`;
  const payload = JSON.stringify(parsedPayload);

  try {
    // 1. Scan dedupe race.
    const aiBeforeScan = await aiCalls();
    const scanResponses = await Promise.all(Array.from({ length: parallel }, async () => {
      const res = await safeFetch(`${base}/api/scan`, { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(90000) });
      const body = await json(res);
      return { status: res?.status ?? 0, scanId: body.scanId || body.scan?.id || null };
    }));
    const usageAfter = await scanUsage();
    const aiAfterScan = await aiCalls();
    failures = failures.concat(scanRaceFailures({
      statuses: scanResponses.map((r) => r.status),
      scanIds: scanResponses.map((r) => r.scanId),
      usageBefore, usageAfter, aiBefore: aiBeforeScan, aiAfter: aiAfterScan, aiConfigured,
    }));
    scanId = scanResponses.find((r) => r.scanId)?.scanId ?? null;
    console.log(`scan race: ${JSON.stringify(summarizeStatuses(scanResponses.map((r) => r.status)))} scanId=${scanId ?? 'none'}`);

    // 2. DIY refresh race on the disposable scan.
    if (scanId) {
      const aiBeforeDiy = await aiCalls();
      const diyUrl = `${base}/api/diy-ideas?scanId=${encodeURIComponent(scanId)}&refresh=1`;
      const diyResponses = await Promise.all(Array.from({ length: parallel }, async () => {
        const res = await safeFetch(diyUrl, { headers, signal: AbortSignal.timeout(90000) });
        const body = await json(res);
        return { status: res?.status ?? 0, titles: (body.diyIdeas || []).map((i) => i.title).join('|') };
      }));
      const aiAfterDiy = await aiCalls();
      failures = failures.concat(diyRaceFailures({
        statuses: diyResponses.map((r) => r.status),
        titleSets: diyResponses.map((r) => r.titles),
        aiBefore: aiBeforeDiy, aiAfter: aiAfterDiy, aiConfigured,
      }));
      console.log(`diy race: ${JSON.stringify(summarizeStatuses(diyResponses.map((r) => r.status)))}`);
    } else {
      failures.push('diy race: skipped, scan race produced no scanId');
    }

    // 3. Verify award race (opt-in). Form shape was validated
    // in preflight, before the races above mutated anything.
    if (withVerify) {
      const form = JSON.parse(fixtures.ECOVATE_VERIFY_FORM_JSON);
      const scoreBefore = await score();
      const verifyResponses = await Promise.all(Array.from({ length: parallel }, async () => {
        const data = new FormData();
        data.set('scanId', form.scanId);
        data.set('projectTitle', form.projectTitle);
        data.set('challengeToken', form.challengeToken);
        const [meta, b64] = String(form.imageDataUrl).split(',');
        const mime = /data:([^;]+)/.exec(meta)?.[1] || 'image/jpeg';
        data.set('image', new Blob([Buffer.from(b64 || '', 'base64')], { type: mime }), 'verify.jpg');
        const res = await safeFetch(`${base}/api/verify`, {
          method: 'POST',
          headers: { Authorization: headers.Authorization },
          body: data,
          signal: AbortSignal.timeout(90000),
        });
        const body = await json(res);
        return { status: res?.status ?? 0, points: typeof body.impactScore === 'number' ? body.impactScore : null };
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
  } catch (error) {
    failures.push(`unexpected error: ${error.message}`);
  } finally {
    // Cleanup runs even when a race threw, so a failed run does
    // not leave its disposable scan (and spent quota) behind.
    if (scanId && !keepScan) {
      const cleanup = await safeFetch(`${base}/api/history`, {
        method: 'DELETE', headers,
        body: JSON.stringify({ type: 'scan', id: scanId }),
        signal: AbortSignal.timeout(30000),
      });
      if (cleanup?.status !== 200) {
        failures.push(`cleanup: disposable scan delete returned HTTP ${cleanup?.status ?? 0} (scan ${scanId} may remain on staging)`);
      }
    }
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
