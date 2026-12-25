// DB integration checks — mock by default, live staging only.
//
//   npm run test:db                 # mock mode: no network, no env
//   node tests/db-integration.mjs --live
//
// Mock mode runs the same assertions against an in-memory fake
// that mirrors the contracts the app relies on (RLS scoping,
// leaderboard opt-out, one completed verification per project,
// backup table shape). It proves the test logic and the expected
// contract locally; it does NOT prove the live database honours
// them — only a --live run against staging does that.
//
// Live mode is read-only and staging-guarded:
//   ECOVATE_STAGING_SUPABASE_URL   must be the staging project
//                                  https://ppdtwqmpnrvstnksmdkb.supabase.co
//                                  (any other host, production
//                                  included, is refused)
//   ECOVATE_STAGING_SUPABASE_ANON_KEY  staging anon key
//   ECOVATE_STAGING_HOSTS          allowlist incl. the staging host
//   ECOVATE_STAGING_CONFIRM        must be exactly 'staging'
// Optional, enables the signed-in RLS checks:
//   ECOVATE_TOKEN_B   staging session token for account B
//   ECOVATE_SCAN_ID   a scan owned by a different account (A)
// Token/key values and row contents are never printed.
import assert from 'node:assert/strict';
import { assertStagingTarget } from './staging-guard.mjs';

const STAGING_REF = 'ppdtwqmpnrvstnksmdkb';
const args = process.argv.slice(2);
const unknown = args.filter((a) => !['--live', '--mock', '--help', '-h'].includes(a));
if (unknown.length || (args.includes('--live') && args.includes('--mock'))) {
  console.error('usage: node tests/db-integration.mjs [--mock | --live]');
  process.exit(2);
}
if (args.includes('--help') || args.includes('-h')) {
  console.log('usage: node tests/db-integration.mjs [--mock | --live]  (default: --mock, no network)');
  process.exit(0);
}
const live = args.includes('--live') || process.env.ECOVATE_DB_TEST_LIVE === '1';

let ran = 0;
function expect(name, cond) {
  ran += 1;
  assert.ok(cond, name);
  console.log(`ok - ${name}`);
}

// ---------- mock mode ----------
function mockDb() {
  const users = [
    { id: 'user-a', email: 'a@example.test', name: 'A', score: 30, leaderboard_opt_out: false },
    { id: 'user-b', email: 'b@example.test', name: 'B', score: 20, leaderboard_opt_out: false },
    { id: 'user-c', email: 'c@example.test', name: 'C', score: 40, leaderboard_opt_out: true },
  ];
  const scans = [
    { id: 'scan-a', user_id: 'user-a' },
    { id: 'scan-b', user_id: 'user-b' },
  ];
  const actions = [];
  return {
    // RLS contract: anon sees nothing; a signed-in user sees only
    // their own users row and their own scans.
    selectUsers(asUserId) {
      if (!asUserId) return [];
      return users.filter((u) => u.id === asUserId);
    },
    selectScans(asUserId) {
      if (!asUserId) return [];
      return scans.filter((s) => s.user_id === asUserId);
    },
    // Leaderboard contract: score > 0, opted-out excluded
    // server-side, highest first, capped at 20.
    leaderboard() {
      return users
        .filter((u) => u.score > 0 && !u.leaderboard_opt_out)
        .sort((x, y) => y.score - x.score)
        .slice(0, 20);
    },
    // user_actions_one_completed: one completed verification per
    // (user, scan); a second insert is rejected, not duplicated.
    completeVerification(userId, scanId) {
      const dupe = actions.some(
        (a) => a.user_id === userId && a.scan_id === scanId && a.action_type === 'diy_completed',
      );
      if (dupe) return { error: 'duplicate' };
      actions.push({ id: `action-${actions.length + 1}`, user_id: userId, scan_id: scanId, action_type: 'diy_completed' });
      return { error: null };
    },
    backupShape() {
      const tables = { users, scans, user_actions: actions, usage_attempts: [] };
      return {
        exported_at: new Date().toISOString(),
        counts: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])),
        tables,
      };
    },
  };
}

function runMock() {
  const db = mockDb();
  expect('mock: anon reads no users rows', db.selectUsers(null).length === 0);
  expect('mock: anon reads no scans rows', db.selectScans(null).length === 0);
  const bUsers = db.selectUsers('user-b');
  expect('mock: B reads at most own users row', bUsers.length === 1 && bUsers[0].id === 'user-b');
  expect('mock: B scans exclude A scan', db.selectScans('user-b').every((s) => s.id !== 'scan-a'));
  const board = db.leaderboard();
  expect('mock: leaderboard excludes opted-out user', board.every((u) => u.id !== 'user-c'));
  expect('mock: leaderboard ordered by score desc', board.map((u) => u.id).join() === 'user-a,user-b');
  expect('mock: first completed verification accepted', db.completeVerification('user-a', 'scan-a').error === null);
  expect('mock: duplicate completed verification rejected', db.completeVerification('user-a', 'scan-a').error === 'duplicate');
  const backup = db.backupShape();
  expect(
    'mock: backup counts match table rows',
    Object.entries(backup.tables).every(([t, rows]) => backup.counts[t] === rows.length),
  );
  console.log(`db-integration (mock): ${ran} assertions passed, no network used.`);
  console.log('Live proof needs: node tests/db-integration.mjs --live against staging (see header).');
}

// ---------- live mode (staging, read-only) ----------
async function runLive() {
  const url = (process.env.ECOVATE_STAGING_SUPABASE_URL || '').replace(/\/$/, '');
  const anonKey = process.env.ECOVATE_STAGING_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    console.error('FAIL - live mode needs ECOVATE_STAGING_SUPABASE_URL and ECOVATE_STAGING_SUPABASE_ANON_KEY');
    process.exit(1);
  }
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* refused below */ }
  if (host !== `${STAGING_REF}.supabase.co`) {
    console.error(`FAIL - refusing live DB test: host must be the staging project ${STAGING_REF}.supabase.co`);
    process.exit(1);
  }
  assertStagingTarget(url, 'staging Supabase URL');

  const get = async (path, token) => {
    const headers = { apikey: anonKey };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${url}/rest/v1/${path}`, { headers });
    const body = await res.json().catch(() => null);
    return { status: res.status, rows: Array.isArray(body) ? body : null };
  };

  for (const table of ['users', 'scans']) {
    const anon = await get(`${table}?select=id&limit=5`);
    expect(
      `live: anon ${table} returns empty or 401`,
      anon.status === 401 || (anon.status === 200 && anon.rows !== null && anon.rows.length === 0),
    );
  }

  const tokenB = process.env.ECOVATE_TOKEN_B;
  if (tokenB) {
    const bUsers = await get('users?select=id', tokenB);
    expect('live: B reads at most own users row', bUsers.status === 200 && bUsers.rows !== null && bUsers.rows.length <= 1);
    const bScans = await get('scans?select=id,user_id&limit=50', tokenB);
    expect('live: B scans query succeeds', bScans.status === 200 && bScans.rows !== null);
    const scanId = process.env.ECOVATE_SCAN_ID;
    if (scanId) {
      expect('live: B scans exclude A seeded scan', bScans.rows.every((s) => s.id !== scanId));
    } else {
      console.log('skip - ECOVATE_SCAN_ID unset, A-scan exclusion not checked');
    }
    if (bUsers.rows?.length === 1) {
      expect('live: B scans all belong to B', bScans.rows.every((s) => s.user_id === bUsers.rows[0].id));
    }
  } else {
    console.log('skip - ECOVATE_TOKEN_B unset, signed-in RLS checks not run');
  }
  console.log(`db-integration (live staging, read-only): ${ran} assertions passed.`);
}

if (live) await runLive();
else runMock();
