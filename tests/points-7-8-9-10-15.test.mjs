// Points 7/8/9/10/15 offline checks: verify-protocol readiness
// validator, 0016 migration coverage, disaster-recovery doc,
// staging dry-run defaults, maintenance workflow + alert test
// script refusals. No network, no real data, nothing sent.
// Run: node tests/points-7-8-9-10-15.test.mjs
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const run = (rel, args = [], env = {}) => spawnSync(
  process.execPath, [new URL(`../${rel}`, import.meta.url).pathname, ...args],
  { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } },
);

// --- 7: verify protocol readiness, no fake real data ---------
{
  const { validateRealRows, TARGETS } =
    await import('../scripts/verify-protocol-readiness.mjs');
  check('7: targets sum to 50 legit + 65 illegit',
    Object.values(TARGETS).reduce((a, b) => a + b, 0) === 115);
  check('7: synthetic row cannot pass as real',
    validateRealRows([{ synthetic: true, ground_truth: 'legit', scenario: 'completed_with_code', verdict: {} }]).errors.length > 0);
  const dry = run('scripts/verify-protocol-readiness.mjs');
  check('7: readiness dry-run exits 0 and claims zero real rows',
    dry.status === 0 && dry.stdout.includes('real labelled verdict rows in repo: 0'));
  check('7: protocol doc states no real verdicts yet',
    read('docs/verify-real-photo-protocol.md')
      .includes('protocol only — no real labelled verdicts exist'));
}

// --- 8: migration verification through 0017 -------------------
{
  const verify = run('scripts/verify-migrations-0008-0014.mjs');
  check('8: per-migration verify covers 0008-0017 (10 files)',
    verify.status === 0 && verify.stdout.includes('10 migrations (0008-0017)'));
  const all = run('scripts/verify-migrations.mjs');
  check('8: full sequence verify passes (17 migrations)',
    all.status === 0 && all.stdout.includes('17 migrations OK'));
  const doc = read('docs/migration-verification.md');
  check('8: doc has live 0016 column/constraint/index queries',
    doc.includes('# Migration verification: 0008–0017') &&
    doc.includes('users_leaderboard_opt_out_idx') &&
    doc.includes('0001 → 0017'));
  check('8: supabase README lists 0015, 0016 and 0017',
    read('supabase/README.md').includes('0015_duplicate_trigger_fail_closed.sql') &&
    read('supabase/README.md').includes('0016_scan_disposal.sql') &&
    read('supabase/README.md').includes('0017_normalized_email_opt_out.sql'));
  const { TABLE_PROBES } = await import('../scripts/validate-db-config.mjs');
  check('8: live anon probes select 0016/0017 columns (missing migration fails live)',
    TABLE_PROBES.scans === 'material_condition' &&
    TABLE_PROBES.users === 'email_normalized');
}

// --- 9: disaster recovery doc ---------------------------------
{
  const doc = read('docs/disaster-recovery.md');
  check('9: Dec 26 staging restore recorded with unconfirmed counts',
    doc.includes('2026-12-26') && doc.includes('not** recorded/confirmed'));
  check('9: signed-in isolation explicitly unverified',
    doc.includes('signed-in isolation') && doc.includes('not yet verified'));
  check('9: auth strategy covers preserve-ids, email remap, guests',
    doc.includes('preserve ids') && doc.includes('verified email only') &&
    doc.includes('guest token'));
  check('9: scratch plan + incident order present',
    doc.includes('Scratch restore plan') && doc.includes('Incident order'));
  check('9: backup doc no longer claims restore simply pending',
    !read('docs/backup-restore.md')
      .includes('restore into an isolated Supabase project is still pending'));
}

// --- 10: live staging scripts dry-run / hardened --------------
{
  for (const rel of [
    'tests/staging-regression.mjs',
    'tests/cross-account-isolation.mjs',
    'scripts/concurrency-staging.mjs',
  ]) {
    const dry = run(rel);
    check(`10: ${rel} dry-run exits 0, no fixtures needed`, dry.status === 0);
  }
  const liveNoEnv = run('tests/staging-regression.mjs', ['--live']);
  check('10: staging-regression --live without fixtures fails',
    liveNoEnv.status === 1 && liveNoEnv.stderr.includes('fixtures missing'));
  const prod = run('tests/staging-regression.mjs', ['--live'], {
    ECOVATE_STAGING_URL: 'https://ecovate.sumitkc74.com.np',
    ECOVATE_TOKEN_A: 'a', ECOVATE_TOKEN_B: 'b', ECOVATE_SCAN_ID: '1',
    ECOVATE_PHOTO_URL: 'https://ecovate.sumitkc74.com.np/p',
    ECOVATE_SCAN_PAYLOAD_JSON: '{}',
    ECOVATE_AI_CALLS_URL: 'https://stub.example.com/calls',
    ECOVATE_STAGING_HOSTS: 'ecovate.sumitkc74.com.np,stub.example.com',
    ECOVATE_STAGING_CONFIRM: 'staging',
  });
  check('10: staging-regression refuses production even if allowlisted',
    prod.status === 1 && prod.stderr.includes('points at production'));
  check('10: staging-regression has timeout + no-redirect fetch',
    read('tests/staging-regression.mjs').includes("redirect: 'manual'") &&
    read('tests/staging-regression.mjs').includes('AbortSignal.timeout(30000)'));
}

// --- 15: maintenance workflow + alert delivery test -----------
{
  const wf = read('.github/workflows/maintenance.yml');
  check('15: workflow schedules read-only modes only',
    wf.includes('cron: "23 17 * * 1"') &&
    wf.includes("if: github.event_name == 'schedule' || inputs.mode == 'report'"));
  check('15: apply is manual + typed-confirm gated, never scheduled',
    wf.includes("if: github.event_name == 'workflow_dispatch' && inputs.mode == 'apply'") &&
    wf.includes('CONFIRM_INPUT'));
  check('15: workflow passes alert + supabase secrets by name only',
    ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'ECOVATE_MAINTENANCE_TARGET',
      'ALERT_EMAIL', 'RESEND_API_KEY', 'ALERT_WEBHOOK_URL']
      .every((n) => wf.includes(`secrets.${n}`)));
  check('15: workflow has least-privilege permissions + concurrency guard',
    wf.includes('permissions:\n  contents: read') && wf.includes('group: maintenance'));

  const { alertTestRefusals, alertTestVerdict } =
    await import('../scripts/alert-delivery-test.mjs');
  check('15: alert test refuses --send without token/confirm/url',
    alertTestRefusals({}, true).length === 3);
  check('15: alert test refuses non-https and wrong path',
    alertTestRefusals({
      BACKUP_TOKEN: 'x', ECOVATE_ALERT_TEST_CONFIRM: 'send',
      ECOVATE_ALERT_TEST_URL: 'http://app.example.com/nope',
    }, true).length === 2);
  check('15: alert verdicts: 401 / sent / not-sent distinguished',
    !alertTestVerdict(401, null).ok &&
    alertTestVerdict(200, { sent: true, emailConfigured: true }).ok &&
    !alertTestVerdict(502, { sent: false }).ok);
  const dry = run('scripts/alert-delivery-test.mjs');
  check('15: alert test dry-run sends nothing, exits 0',
    dry.status === 0 && dry.stdout.includes('nothing sent'));
  const sendNoToken = run('scripts/alert-delivery-test.mjs', ['--send']);
  check('15: alert test --send without token refuses, exits 1',
    sendNoToken.status === 1 && sendNoToken.stderr.includes('BACKUP_TOKEN is not set'));
}

console.log(`points-7-8-9-10-15: ${passed} checks passed (offline; no live staging, no alert sent)`);
