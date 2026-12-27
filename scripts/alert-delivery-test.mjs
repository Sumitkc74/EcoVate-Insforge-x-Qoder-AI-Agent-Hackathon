#!/usr/bin/env node
/**
 * Alert delivery test (point 15) — dry-run by default.
 *
 *   node scripts/alert-delivery-test.mjs
 *     # plan only: which env vars are present (names only),
 *     # nothing sent, no token needed
 *   ECOVATE_ALERT_TEST_URL=https://<app-host>/api/alerts/test \
 *   BACKUP_TOKEN=<hosting BACKUP_TOKEN> \
 *   ECOVATE_ALERT_TEST_CONFIRM=send \
 *     node scripts/alert-delivery-test.mjs --send
 *     # POSTs the token-gated test endpoint exactly once.
 *     # This SENDS a real test alert (email and/or webhook,
 *     # whichever the deployed app is configured with).
 *
 * Safety: --send without BACKUP_TOKEN or without the explicit
 * confirm refuses before any request (the endpoint itself is
 * token-gated: X-Backup-Token, 401 otherwise — see
 * src/app/api/alerts/test/route.ts). https required except
 * localhost. Redirects are never followed (a redirect could
 * carry the token to another host). 15s timeout. The token
 * and any response error detail are never printed; only
 * {sent, emailConfigured, webhookConfigured} booleans and the
 * HTTP status. Exit 0 only when the app reports sent:true.
 *
 * Offline config shape (no send) is:
 *   node scripts/maintenance.mjs --alert-check
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Pure preflight. Returns list of refusal reasons (empty = ok). */
export function alertTestRefusals(env = process.env, send = false) {
  const refusals = [];
  if (!send) return refusals;
  if (!env.BACKUP_TOKEN) refusals.push('BACKUP_TOKEN is not set (endpoint is token-gated; refusing to guess)');
  if (env.ECOVATE_ALERT_TEST_CONFIRM !== 'send') {
    refusals.push('ECOVATE_ALERT_TEST_CONFIRM must be exactly "send" (a real test alert will be delivered)');
  }
  const raw = env.ECOVATE_ALERT_TEST_URL || '';
  let url = null;
  try { url = new URL(raw); } catch { /* below */ }
  if (!url) {
    refusals.push('ECOVATE_ALERT_TEST_URL must be a full URL ending /api/alerts/test');
  } else {
    if (!url.pathname.endsWith('/api/alerts/test')) {
      refusals.push('ECOVATE_ALERT_TEST_URL path must end /api/alerts/test');
    }
    const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !local) {
      refusals.push('ECOVATE_ALERT_TEST_URL must be https (localhost excepted) so the token never crosses in clear text');
    }
    if (url.username || url.password) refusals.push('URL must not embed credentials');
  }
  return refusals;
}

/** Pure verdict from status + parsed body. Never echoes body text. */
export function alertTestVerdict(status, body) {
  if (status === 401) return { ok: false, reason: '401 unauthorized — BACKUP_TOKEN does not match the deployed app (nothing sent)' };
  if (status !== 200 && status !== 502) return { ok: false, reason: `unexpected HTTP ${status} (delivery unproven)` };
  if (!body || typeof body.sent !== 'boolean') {
    return { ok: false, reason: `HTTP ${status} but body has no sent boolean (delivery unproven)` };
  }
  const channels = `emailConfigured=${Boolean(body.emailConfigured)} webhookConfigured=${Boolean(body.webhookConfigured)}`;
  return body.sent
    ? { ok: true, reason: `sent:true (${channels}) — delivery proven for the configured channel` }
    : { ok: false, reason: `sent:false (${channels}) — app reached, no channel delivered; check ALERT_EMAIL/RESEND_API_KEY or ALERT_WEBHOOK_URL in hosting env` };
}

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !['--send', '--dry-run', '--help', '-h'].includes(a));
  if (unknown.length || (args.includes('--send') && args.includes('--dry-run'))) {
    console.error('usage: node scripts/alert-delivery-test.mjs [--send | --dry-run]');
    process.exit(2);
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log('usage: node scripts/alert-delivery-test.mjs [--send | --dry-run]');
    console.log('default dry-run sends nothing; --send needs ECOVATE_ALERT_TEST_URL, BACKUP_TOKEN, ECOVATE_ALERT_TEST_CONFIRM=send.');
    return;
  }
  const send = args.includes('--send');
  if (!send) {
    console.log('alert delivery test plan (dry run: nothing sent)');
    for (const name of ['ECOVATE_ALERT_TEST_URL', 'BACKUP_TOKEN', 'ECOVATE_ALERT_TEST_CONFIRM']) {
      console.log(`- ${name}: ${process.env[name] ? 'present' : 'missing'} (value never printed)`);
    }
    console.log('offline config shape: node scripts/maintenance.mjs --alert-check');
    console.log('real send (one test alert): set the three vars above and re-run with --send');
    return;
  }
  const refusals = alertTestRefusals(process.env, true);
  if (refusals.length) {
    for (const r of refusals) console.error(`FAIL - refusing: ${r}`);
    process.exit(1);
  }
  let status = 0;
  let body = null;
  try {
    const res = await fetch(process.env.ECOVATE_ALERT_TEST_URL, {
      method: 'POST',
      headers: { 'X-Backup-Token': process.env.BACKUP_TOKEN },
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    status = res.status;
    body = await res.json().catch(() => null);
  } catch {
    console.error('FAIL - request failed or timed out (delivery unproven; no detail printed)');
    process.exit(1);
  }
  const verdict = alertTestVerdict(status, body);
  console.log(`${verdict.ok ? 'ok' : 'FAIL'} - alert delivery test: ${verdict.reason}`);
  process.exit(verdict.ok ? 0 : 1);
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
