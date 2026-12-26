// Slice B ops checks: stricter DB validator classifiers +
// offline migration analysis, staging concurrency race verdicts,
// isolated backup-restore simulation, Groq 300 resume logic.
// All offline / dry-run: no network, no AI quota, no writes
// outside a temp dir.
// Run: node tests/slice-b-ops.test.mjs
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };

// --- DB validator: exact-status classifiers ---
{
  const { classifyTableProbe, classifyRpcProbe, analyzeMigrations } =
    await import('../scripts/validate-db-config.mjs');
  check('table 200 [] passes', classifyTableProbe('users', 200, []).ok);
  check('table 200 with rows is a leak failure', !classifyTableProbe('users', 200, [{ id: 'x' }]).ok);
  check('table 401/403 passes (no anon grant)',
    classifyTableProbe('users', 401, null).ok && classifyTableProbe('users', 403, null).ok);
  check('table 404 fails (missing)', !classifyTableProbe('users', 404, null).ok);
  check('revoked rate_limit_buckets 404 passes (hidden)',
    classifyTableProbe('rate_limit_buckets', 404, null).ok);
  check('rate_limit_buckets rows still fail', !classifyTableProbe('rate_limit_buckets', 200, [{ bucket_key: 'x' }]).ok);
  check('table 500 fails (no more <500 pass)', !classifyTableProbe('users', 500, null).ok);
  check('rpc 401/403 passes (exists, denied)',
    classifyRpcProbe(401).ok && classifyRpcProbe(403).ok);
  check('rpc 200 fails (anon can execute)', !classifyRpcProbe(200).ok);
  check('rpc 404 fails (missing function)', !classifyRpcProbe(404).ok);

  const dir = path.join(root, 'supabase', 'migrations');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    .map((name) => ({ name, sql: readFileSync(path.join(dir, name), 'utf8') }));
  const real = analyzeMigrations(files);
  check('real migrations pass offline analysis', real.failures.length === 0);
  check('all 11+ tables RLS-enabled incl. 0004 loop table alert_events',
    real.rlsTables.includes('alert_events') && real.tables.every((t) => real.rlsTables.includes(t)));

  const broken = analyzeMigrations([
    { name: '0001.sql', sql: 'create table if not exists public.users (id uuid);' },
  ]);
  check('missing RLS/function/guards are failures', broken.failures.length >= 5
    && broken.failures.some((f) => f.includes('RLS is never enabled')));
}

// --- Concurrency race verdicts (pure) ---
{
  const { scanRaceFailures, diyRaceFailures, verifyRaceFailures, summarizeStatuses } =
    await import('../scripts/concurrency-staging.mjs');
  check('summarizeStatuses counts', summarizeStatuses([200, 200, 409])[200] === 2);
  check('scan race clean pass', scanRaceFailures({
    statuses: [200, 200, 200], scanIds: ['s1', 's1', 's1'],
    usageBefore: 0, usageAfter: 1, aiBefore: 5, aiAfter: 6,
  }).length === 0);
  check('scan race duplicate scanIds fail', scanRaceFailures({
    statuses: [200, 200], scanIds: ['s1', 's2'],
    usageBefore: 0, usageAfter: 2, aiBefore: null, aiAfter: null,
  }).length === 2);
  check('diy race divergent titles fail', diyRaceFailures({
    statuses: [200, 200], titleSets: ['A|B', 'A|C'], aiBefore: null, aiAfter: null,
  }).length === 1);
  check('verify race one award + 409s passes', verifyRaceFailures({
    statuses: [200, 409, 409], awardCount: 1, awardedPoints: 12, scoreBefore: 30, scoreAfter: 42,
  }).length === 0);
  check('verify race double award fails', verifyRaceFailures({
    statuses: [200, 200], awardCount: 2, awardedPoints: 12, scoreBefore: 30, scoreAfter: 54,
  }).length >= 2);
  check('verify race 200 without award fails', verifyRaceFailures({
    statuses: [200, 409], awardCount: 0, awardedPoints: null, scoreBefore: 30, scoreAfter: 30,
  }).length === 1);
}

// --- Isolated backup restore ---
{
  const { simulateIsolatedRestore, ISOLATED_SAMPLE } =
    await import('../scripts/backup-restore-isolated.mjs');
  const { validateBackup } = await import('../scripts/backup-restore-test.mjs');
  const result = simulateIsolatedRestore(ISOLATED_SAMPLE);
  check('sample restores with no failures', result.failures.length === 0);
  check('duplicate completion quarantined, not inserted',
    result.quarantined.length === 1 && result.quarantined[0].id === 'a2'
    && result.inserted.user_actions === 2);
  check('leaderboard recompute guarded (12 not 24)',
    result.scores.u1 === 12 && result.scores.u2 === 13);
  check('photo storage_keys counted', result.photos === 2);
  const drifted = simulateIsolatedRestore({
    ...ISOLATED_SAMPLE,
    tables: {
      ...ISOLATED_SAMPLE.tables,
      users: ISOLATED_SAMPLE.tables.users.map((u) => ({ ...u, sustainability_score: 99 })),
    },
  });
  check('score cache drift reported', drifted.drift.length === 2);
  check('duplicate ids are a validation failure', validateBackup({
    exported_at: '2026-01-01T00:00:00Z',
    counts: { users: 2, scans: 0, user_actions: 0, usage_attempts: 0 },
    tables: { users: [{ id: 'u1' }, { id: 'u1' }], scans: [], user_actions: [], usage_attempts: [] },
  }).failures.some((f) => f.includes('duplicate id')));
  check('usage_attempt orphan is a validation failure', validateBackup({
    exported_at: '2026-01-01T00:00:00Z',
    counts: { users: 0, scans: 0, user_actions: 0, usage_attempts: 1 },
    tables: { users: [], scans: [], user_actions: [], usage_attempts: [{ id: 't1', user_id: 'ghost' }] },
  }).failures.some((f) => f.includes('missing user')));
}

// --- Groq 300 resume logic (pure, no AI) ---
{
  const { partitionExisting, remainingFixtures, stratifiedOrder } =
    await import('../scripts/run-groq-300.mjs');
  const rows = [
    { id: 'a', materials: ['glass'] },
    { id: 'b', materials: [], error: 'HTTP 503' },
    { id: 'a', materials: ['glass'] },
    { id: 'c', materials: ['metal'] },
  ];
  const { kept, retryIds, doneIds } = partitionExisting(rows);
  check('error + duplicate rows are retryable, kept rows final',
    kept.map((r) => r.id).join() === 'a,c' && retryIds.join() === 'b,a');
  const fixtures = [
    { id: 'g1', coarse_class: 'glass' }, { id: 'g2', coarse_class: 'glass' },
    { id: 'p1', coarse_class: 'paper' }, { id: 'b', coarse_class: 'paper' },
  ];
  check('stratified order round-robins classes',
    stratifiedOrder(fixtures).map((f) => f.id).join() === 'g1,p1,g2,b');
  check('remaining excludes recorded, includes error retry',
    remainingFixtures(fixtures, new Set(['g1'])).map((f) => f.id).join() === 'p1,g2,b'
    && doneIds.has('a') && !doneIds.has('b'));
}

// --- Dry-run CLIs: no network, no quota, no stray files ---
{
  const run = (script, args = [], env = {}) => spawnSync(
    process.execPath, [path.join(root, 'scripts', script), ...args],
    { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } },
  );
  const validate = run('validate-db-config.mjs');
  check('validate-db-config offline exits 0', validate.status === 0
    && validate.stdout.includes('Offline mode'));
  const validateLiveNoEnv = run('validate-db-config.mjs', ['--live'], {
    ECOVATE_STAGING_SUPABASE_URL: '', ECOVATE_STAGING_SUPABASE_ANON_KEY: '',
    DB_VALIDATE_URL: '', DB_VALIDATE_ANON_KEY: '',
  });
  check('validate --live without staging env fails closed', validateLiveNoEnv.status === 2);
  const validateProd = run('validate-db-config.mjs', ['--live'], {
    ECOVATE_STAGING_SUPABASE_URL: 'https://bbjyzqowxnanwpplxogl.supabase.co',
    ECOVATE_STAGING_SUPABASE_ANON_KEY: 'not-a-real-key',
    DB_VALIDATE_ALLOW_PROD_READ: '1',
  });
  check('validate --live refuses production even with old override',
    validateProd.status === 1 && validateProd.stderr.includes('refusing production'));

  const concurrency = run('concurrency-staging.mjs');
  check('concurrency dry-run exits 0, sends nothing',
    concurrency.status === 0 && concurrency.stdout.includes('"mode": "dry-run"'));
  const concurrencyLiveNoEnv = run('concurrency-staging.mjs', ['--live'], {
    ECOVATE_STAGING_URL: '', ECOVATE_TOKEN_A: '', ECOVATE_SCAN_PAYLOAD_JSON: '',
  });
  check('concurrency --live without fixtures fails closed', concurrencyLiveNoEnv.status === 2);

  const isolated = run('backup-restore-isolated.mjs');
  check('isolated restore sample exits 0 with quarantine',
    isolated.status === 0 && isolated.stdout.includes('"quarantined"'));
  const isolatedApply = run('backup-restore-isolated.mjs', ['--apply']);
  check('isolated restore has no apply mode', isolatedApply.status === 2);

  const tmp = mkdtempSync(path.join(tmpdir(), 'ecovate-groq300-'));
  const out = path.join(tmp, 'predictions-groq-300.jsonl');
  // Deterministic fixtures generated here: the real TrashNet
  // fixture file is gitignored, so CI must not depend on it.
  const fixtures = path.join(tmp, 'fixtures.jsonl');
  const classes = ['glass','paper','cardboard','plastic','metal','trash'];
  writeFileSync(fixtures, classes.flatMap((c)=>Array.from({length:50},(_,i)=>JSON.stringify({id:`trashnet-${c}-${c}${i}`,image:`data/${c}/${c}${i}.jpg`,label:{materials:[c]},coarse_class:c}))).join('\n')+'\n');
  const groq = run('run-groq-300.mjs', ['--out', out, '--fixtures', fixtures]);
  const plan = JSON.parse(groq.stdout);
  check('groq dry-run plans 300 remaining, cap note present',
    groq.status === 0 && plan.remaining === 300 && plan.labelled === 300
    && plan.cap_note.includes('BENCHMARK_DAILY_CAP'));
  check('groq dry-run creates no predictions file', !existsSync(out));
  writeFileSync(out, `${JSON.stringify({ id: 'trashnet-glass-glass0', materials: ['glass'], provider: 'groq' })}\n`);
  const resumed = JSON.parse(run('run-groq-300.mjs', ['--out', out, '--fixtures', fixtures]).stdout);
  check('groq resume counts recorded rows', resumed.already_recorded === 1 && resumed.remaining === 299);
  const groqLiveNoConfirm = run('run-groq-300.mjs', ['--live', '--out', out, '--fixtures', fixtures], {
    ECOVATE_BENCHMARK_CONFIRM: '',
  });
  check('groq --live without spend confirm fails closed', groqLiveNoConfirm.status === 2);
}

console.log(`\n${passed} passed total`);
