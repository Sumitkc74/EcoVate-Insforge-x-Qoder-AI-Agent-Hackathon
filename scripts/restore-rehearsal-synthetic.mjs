#!/usr/bin/env node
/**
 * Synthetic scratch-restore + auth-relink rehearsal
 * (review18 items 13/14). OFFLINE, synthetic data only: no
 * network, no env, no secrets, nothing written.
 *
 *   node scripts/restore-rehearsal-synthetic.mjs
 *
 * Walks the full recovery chain in memory with invented rows:
 *   1. build a checksummed backup in the /api/backup shape,
 *   2. validate it (counts, checksums, relationships),
 *   3. prove a tampered row and a cross-user orphan are refused,
 *   4. simulate the isolated restore (quarantine + leaderboard),
 *   5. plan the auth relink against invented new-auth rows
 *      (verified mapped; guest/unverified/duplicate untouched),
 *   6. apply the relink remap in memory exactly as the emitted
 *      SQL would (new profile row, children moved, old row
 *      deleted last) and re-validate relationships + scores.
 *
 * This proves the offline logic composes. It does NOT prove a
 * live scratch-project restore, photo upload/open through the
 * app, Google sign-in landing on a relinked id, or RLS against
 * restored data — those remain unproven until the owner runs
 * the scratch rehearsal in docs/disaster-recovery.md. Never
 * describe backups as "restore-proven" on this script alone.
 */
import assert from 'node:assert';
import { pathToFileURL } from 'node:url';
import {
  validateBackup, backupChecksums, RESTORE_ORDER,
} from './backup-restore-test.mjs';
import { simulateIsolatedRestore } from './backup-restore-isolated.mjs';
import { buildRelinkPlan, renderSql, CHILD_TABLES } from './auth-relink-plan.mjs';

const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Old (restored) ids 1..5, new-auth ids 101..105.
export function syntheticBackup() {
  const tables = {
    users: [
      { id: U(1), email: 'Ada@Example.com', name: 'Ada', sustainability_score: 30, leaderboard_opt_out: false },
      { id: U(2), email: 'ben@example.com', name: 'Ben', sustainability_score: 10, leaderboard_opt_out: false },
      { id: U(3), email: 'guest@anon.ecovate.local', name: null, sustainability_score: 5, leaderboard_opt_out: false },
      { id: U(4), email: 'unverified@example.com', name: 'Uma', sustainability_score: 0, leaderboard_opt_out: false },
      { id: U(5), email: 'dup@example.com', name: 'Dee', sustainability_score: 0, leaderboard_opt_out: false },
    ],
    scans: [
      { id: U(11), user_id: U(1), product_name: 'bottle', storage_key: `scans/${U(1)}/a.jpg` },
      { id: U(12), user_id: U(2), product_name: 'can', storage_key: `scans/${U(2)}/b.jpg` },
      { id: U(13), user_id: U(3), product_name: 'box', storage_key: null },
    ],
    user_actions: [
      { id: U(21), user_id: U(1), scan_id: U(11), action_type: 'diy_completed', impact_score: 30, storage_key: `verifications/${U(1)}/v.jpg` },
      { id: U(22), user_id: U(2), scan_id: U(12), action_type: 'diy_completed', impact_score: 10, storage_key: null },
      { id: U(23), user_id: U(3), scan_id: U(13), action_type: 'diy_completed', impact_score: 5, storage_key: null },
    ],
    usage_attempts: [
      { id: U(31), user_id: U(1), kind: 'scan' },
      { id: U(32), user_id: U(2), kind: 'verify' },
    ],
    project_checklists: [
      { user_id: U(1), scan_id: U(11), project_title: 'Planter', checked_steps: [0, 1] },
    ],
    user_supplies: [
      { user_id: U(1), supplies: ['glue'] },
      { user_id: U(2), supplies: [] },
    ],
    diy_idea_cache: [
      { cache_key: 'bottle|pet', ideas: [{ title: 'Planter' }] },
    ],
  };
  return {
    exported_at: '2026-12-27T00:00:00.000Z',
    export_window: {
      started_at: '2026-12-27T00:00:00.000Z',
      finished_at: '2026-12-27T00:00:04.000Z',
    },
    counts: Object.fromEntries(
      Object.entries(tables).map(([name, rows]) => [name, rows.length])),
    pagination: { page_size: 500, counts_verified: true },
    checksums: backupChecksums(tables),
    tables,
  };
}

export function syntheticNewAuth() {
  return [
    { id: U(101), email: 'ada@example.com', email_confirmed_at: '2026-12-27T01:00:00Z' },
    { id: U(102), email: 'ben@example.com', email_confirmed_at: '2026-12-27T01:00:00Z' },
    // Same email, never verified: must not be relinked.
    { id: U(104), email: 'unverified@example.com', email_confirmed_at: null },
    // Duplicate verified emails in new auth: never guess.
    { id: U(105), email: 'dup@example.com', email_confirmed_at: '2026-12-27T01:00:00Z' },
    { id: U(106), email: 'dup@example.com', email_confirmed_at: '2026-12-27T01:00:00Z' },
    // Fresh signup with no restored row.
    { id: U(107), email: 'new@example.com', email_confirmed_at: '2026-12-27T01:00:00Z' },
  ];
}

/** Apply a relink plan to in-memory tables as renderSql would. */
export function applyRelinkInMemory(tables, plan) {
  const out = structuredClone(tables);
  for (const m of plan.mapped) {
    const old = out.users.find((u) => u.id === m.old_id);
    assert(old, `old user ${m.old_id} present before relink`);
    out.users.push({ ...old, id: m.new_id, email: m.email });
  }
  for (const table of CHILD_TABLES) {
    for (const row of out[table] ?? []) {
      const m = plan.mapped.find((x) => x.old_id === row.user_id);
      if (m) row.user_id = m.new_id;
    }
  }
  const oldIds = new Set(plan.mapped.map((m) => m.old_id));
  out.users = out.users.filter((u) => !oldIds.has(u.id));
  return out;
}

export function runRehearsal() {
  const steps = [];
  const ok = (name, cond) => { assert(cond, name); steps.push(name); };

  const backup = syntheticBackup();
  const clean = validateBackup(backup);
  ok('synthetic backup validates (counts+checksums+relationships)',
    clean.failures.length === 0);

  const tampered = structuredClone(backup);
  tampered.tables.users[0].sustainability_score = 9999;
  ok('tampered row refused by checksum',
    validateBackup(tampered).failures.some((f) => f.includes('checksums')));

  const crossUser = structuredClone(backup);
  crossUser.tables.user_actions[0].user_id = U(2);
  crossUser.checksums = backupChecksums(crossUser.tables);
  ok('cross-user action/scan refused by relationship check',
    validateBackup(crossUser).failures.some((f) => f.includes('different user')));

  const orphan = structuredClone(backup);
  orphan.tables.project_checklists[0].scan_id = U(99);
  orphan.checksums = backupChecksums(orphan.tables);
  ok('checklist orphan refused',
    validateBackup(orphan).failures.some((f) => f.includes('project_checklist')));

  const isolated = simulateIsolatedRestore(backup);
  ok('isolated restore plan covers every table in restore order',
    RESTORE_ORDER.every((t) => isolated.inserted[t] === backup.tables[t].length));

  const plan = buildRelinkPlan(backup.tables.users, syntheticNewAuth());
  ok('verified users mapped (2)', plan.counts.mapped === 2);
  ok('guest left unmapped', plan.counts.guests === 1);
  ok('unverified + duplicate left unmapped, fresh signup extra',
    plan.unmapped.some((u) => u.reason === 'new_auth_email_not_verified')
    && plan.duplicates.some((d) => d.reason === 'duplicate_email_in_new_auth')
    && plan.extra_new_auth.some((e) => e.email === 'new@example.com'));
  const sql = renderSql(plan);
  ok('relink SQL is transactional with guards, children before delete',
    sql.includes('begin;') && sql.includes('commit;')
    && sql.indexOf('update public.scans') < sql.indexOf('delete from public.users'));

  const relinked = applyRelinkInMemory(backup.tables, plan);
  const after = validateBackup({
    ...backup,
    counts: Object.fromEntries(
      Object.entries(relinked).map(([n, r]) => [n, r.length])),
    checksums: backupChecksums(relinked),
    tables: relinked,
  });
  ok('post-relink tables re-validate (relationships intact)',
    after.failures.length === 0);
  const ada = relinked.users.find((u) => u.email === 'ada@example.com');
  ok('relinked user keeps score/history under new id',
    ada.id === U(101) && ada.sustainability_score === 30
    && relinked.scans.filter((s) => s.user_id === U(101)).length === 1
    && relinked.user_actions.filter((a) => a.user_id === U(101)).length === 1
    && relinked.project_checklists[0].user_id === U(101)
    && relinked.user_supplies.some((s) => s.user_id === U(101)));
  ok('guest/unverified/duplicate rows untouched by relink',
    [U(3), U(4), U(5)].every((id) => relinked.users.some((u) => u.id === id)));
  ok('storage keys unchanged (old-id folders kept)',
    relinked.scans[0].storage_key === `scans/${U(1)}/a.jpg`);

  return { steps, plan_counts: plan.counts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { steps, plan_counts } = runRehearsal();
  for (const s of steps) console.log(`ok - ${s}`);
  console.log(`relink plan counts: ${JSON.stringify(plan_counts)}`);
  console.log('SYNTHETIC rehearsal only — live scratch restore, photo '
    + 'open-through-app, Google sign-in relink and RLS on restored '
    + 'data remain UNPROVEN (docs/disaster-recovery.md).');
}
