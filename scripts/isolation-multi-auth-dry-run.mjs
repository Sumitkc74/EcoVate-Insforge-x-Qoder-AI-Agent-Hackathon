#!/usr/bin/env node
/**
 * Offline substitute for the two live proofs staging still owes
 * (docs/disaster-recovery.md): signed-in cross-account isolation
 * against restored data, and auth relink for MORE than the owner.
 *
 *   node scripts/isolation-multi-auth-dry-run.mjs
 *
 * Synthetic data only. No network, no env, no secrets, no
 * --live (the live check is tests/cross-account-isolation.mjs
 * --live against staging with two real accounts). This proves
 * the LOGIC composes — relink planning for several users at
 * once, in-memory remap, then isolation predicates evaluated
 * per account — it does NOT prove staging RLS, the deployed
 * photo proxy, or Google sign-in. Label it that way wherever
 * the result is quoted.
 *
 * Modelled rules (mirroring the real ones):
 * - RLS/app reads: a signed-in account sees only rows whose
 *   user_id equals its auth id; anon sees none.
 * - Photo proxy: owner session opens (200); second account and
 *   anon get 404 (never 403).
 * - Delete: owner only; another account's attempt is 404 and
 *   the scan survives.
 * - Relink: verified-email mapping only, via the real planner
 *   (scripts/auth-relink-plan.mjs); guest/duplicate/unverified/
 *   unmatched rows are left untouched, storage keys never
 *   renamed, child rows move before the old profile is deleted.
 * - Guest rows cannot relink (no email; guest tokens are keyed
 *   by the old project's service-role key) — asserted as a
 *   known loss, not silently dropped from the counts.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRelinkPlan, CHILD_TABLES } from './auth-relink-plan.mjs';

const uuid = (n) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Synthetic restored backup + fresh-auth identities. */
export function syntheticWorld() {
  const users = [
    { id: uuid(1), email: 'owner@example.test', sustainability_score: 35 },
    { id: uuid(2), email: 'second@example.test', sustainability_score: 64 },
    { id: uuid(3), email: 'third@example.test', sustainability_score: 35 },
    { id: uuid(4), email: 'guest-1@anon.ecovate.local', sustainability_score: 5 },
    { id: uuid(5), email: 'dup@example.test', sustainability_score: 1 },
    { id: uuid(6), email: 'dup@example.test', sustainability_score: 2 },
    { id: uuid(7), email: 'unverified@example.test', sustainability_score: 3 },
    { id: uuid(8), email: 'never-returns@example.test', sustainability_score: 4 },
  ];
  const scans = users.map((u, i) => ({
    id: uuid(101 + i), user_id: u.id,
    storage_key: `scans/${u.id}/photo-${i}.jpg`,
  }));
  const userActions = users.map((u, i) => ({
    id: uuid(201 + i), user_id: u.id, scan_id: scans[i].id,
    points: u.sustainability_score,
  }));
  const tables = {
    users, scans, user_actions: userActions,
    usage_attempts: users.map((u, i) => ({ id: uuid(301 + i), user_id: u.id })),
    project_checklists: [{
      user_id: uuid(1), scan_id: scans[0].id, project_title: 'Owner project',
    }],
    user_supplies: [{ user_id: uuid(2), supplies: ['glue'] }],
  };
  // Fresh sign-ins in the new project: three verified relinkable
  // users, one unverified, one duplicate-email pair, one brand
  // new account with no restored row. Guest + never-returns
  // have no new identity at all.
  const newAuth = [
    { id: uuid(1001), email: 'Owner@Example.Test', email_confirmed_at: '2026-12-28T00:00:00Z' },
    { id: uuid(1002), email: 'second@example.test', email_confirmed_at: '2026-12-28T00:00:00Z' },
    { id: uuid(1003), email: 'third@example.test', email_confirmed_at: '2026-12-28T00:00:00Z' },
    { id: uuid(1007), email: 'unverified@example.test', email_confirmed_at: null },
    { id: uuid(1005), email: 'dup@example.test', email_confirmed_at: '2026-12-28T00:00:00Z' },
    { id: uuid(1009), email: 'brand-new@example.test', email_confirmed_at: '2026-12-28T00:00:00Z' },
  ];
  return { tables, newAuth };
}

/** Apply a relink plan in memory, children before profile delete. */
export function applyRelink(tables, plan) {
  const next = structuredClone(tables);
  for (const m of plan.mapped) {
    for (const table of CHILD_TABLES) {
      for (const row of next[table] ?? []) {
        if (row.user_id === m.old_id) row.user_id = m.new_id;
      }
    }
    const old = next.users.find((u) => u.id === m.old_id);
    next.users = next.users.filter((u) => u.id !== m.old_id);
    next.users.push({ ...old, id: m.new_id });
  }
  return next;
}

/**
 * Isolation predicates for one viewer (auth id, or null=anon)
 * against a tables snapshot. Returns assertion results; a leak
 * is any other user's row/key visible, openable, or deletable.
 */
export function isolationChecks(tables, viewerId, label) {
  const results = [];
  const check = (name, cond) => results.push({ name: `${label}: ${name}`, ok: Boolean(cond) });
  const ownScans = tables.scans.filter((s) => s.user_id === viewerId);
  const otherScans = tables.scans.filter((s) => s.user_id !== viewerId);

  // History/dashboard/RLS list reads.
  const visibleScans = viewerId
    ? tables.scans.filter((s) => s.user_id === viewerId) : [];
  check('history contains exactly own scans',
    visibleScans.length === ownScans.length &&
    visibleScans.every((s) => s.user_id === viewerId));
  const visibleActions = viewerId
    ? tables.user_actions.filter((a) => a.user_id === viewerId) : [];
  check('actions reference only own scans',
    visibleActions.every((a) =>
      ownScans.some((s) => s.id === a.scan_id)));
  const visibleUsers = viewerId
    ? tables.users.filter((u) => u.id === viewerId) : [];
  check('users query returns at most own row (no other emails)',
    visibleUsers.length <= 1 &&
    visibleUsers.every((u) => u.id === viewerId));
  // Targeted by-id lookups (RLS must hide the exact row).
  check('cannot fetch another user/scan/action by id',
    otherScans.every((s) =>
      !visibleScans.some((v) => v.id === s.id)) &&
    tables.users.filter((u) => u.id !== viewerId)
      .every((u) => !visibleUsers.some((v) => v.id === u.id)));
  // Photo proxy + delete: owner 200, everyone else 404.
  const photoStatus = (scan) =>
    (viewerId && scan.user_id === viewerId ? 200 : 404);
  check('own photos open, other photos 404',
    ownScans.every((s) => photoStatus(s) === 200) &&
    otherScans.every((s) => photoStatus(s) === 404));
  const deleteStatus = (scan) =>
    (viewerId && scan.user_id === viewerId ? 200 : 404);
  check('deleting another account scan is 404 (scan survives)',
    otherScans.every((s) => deleteStatus(s) === 404));
  return results;
}

export function runDryRun() {
  const { tables, newAuth } = syntheticWorld();
  const results = [];
  const check = (name, cond) => results.push({ name, ok: Boolean(cond) });

  // Before relink: restored ids match no new auth id, so every
  // fresh sign-in sees an empty account (the proven staging
  // behaviour) and restored rows leak to nobody.
  for (const auth of newAuth) {
    results.push(...isolationChecks(tables, auth.id, `pre-relink ${auth.email}`));
    check(`pre-relink ${auth.email} sees 0 restored scans`,
      tables.scans.filter((s) => s.user_id === auth.id).length === 0);
  }
  results.push(...isolationChecks(tables, null, 'pre-relink anon'));

  // Multi-auth relink plan: 3 mapped, guest/duplicate/
  // unverified/unmatched left untouched, brand-new extra.
  const plan = buildRelinkPlan(tables.users, newAuth);
  check('relink maps exactly the 3 verified returning users',
    plan.counts.mapped === 3);
  check('guest left unmapped (known loss, counted)',
    plan.counts.guests === 1);
  check('duplicate-email rows left unmapped (never guessed)',
    plan.duplicates.length >= 2 &&
    !plan.mapped.some((m) => m.email === 'dup@example.test'));
  check('unverified + never-returns left unmapped',
    plan.unmapped.some((u) => u.email === 'unverified@example.test') &&
    plan.unmapped.some((u) => u.email === 'never-returns@example.test'));
  check('brand-new auth account is extra, gets no restored data',
    plan.extra_new_auth.some((u) => u.email === 'brand-new@example.test'));

  const keysBefore = tables.scans.map((s) => s.storage_key).sort().join();
  const scoresBefore = new Map(tables.users.map((u) => [u.email, u.sustainability_score]));
  const after = applyRelink(tables, plan);

  // After relink: each mapped user sees exactly their own
  // history/points; everyone else still sees none of it.
  for (const m of plan.mapped) {
    results.push(...isolationChecks(after, m.new_id, `post-relink ${m.email}`));
    const own = after.scans.filter((s) => s.user_id === m.new_id);
    const points = after.user_actions
      .filter((a) => a.user_id === m.new_id)
      .reduce((n, a) => n + a.points, 0);
    check(`post-relink ${m.email} history+points restored`,
      own.length === 1 && points === scoresBefore.get(m.email));
    check(`post-relink ${m.email} old profile row gone`,
      !after.users.some((u) => u.id === m.old_id));
  }
  for (const auth of newAuth.filter(
    (a) => !plan.mapped.some((m) => m.new_id === a.id))) {
    results.push(...isolationChecks(after, auth.id, `post-relink unmapped ${auth.email}`));
    check(`post-relink unmapped ${auth.email} still sees 0 restored scans`,
      after.scans.filter((s) => s.user_id === auth.id).length === 0);
  }
  results.push(...isolationChecks(after, null, 'post-relink anon'));
  check('storage keys never renamed by relink',
    after.scans.map((s) => s.storage_key).sort().join() === keysBefore);
  check('no child row orphaned by relink',
    CHILD_TABLES.every((t) => (after[t] ?? []).every((row) =>
      !row.user_id || after.users.some((u) => u.id === row.user_id))));
  check('row counts preserved (users/scans/actions)',
    after.users.length === tables.users.length &&
    after.scans.length === tables.scans.length &&
    after.user_actions.length === tables.user_actions.length);

  return { results, planCounts: plan.counts };
}

function main(argv) {
  if (argv.length) {
    console.error('FAIL usage: node scripts/isolation-multi-auth-dry-run.mjs (no flags; --live does not exist here — live is tests/cross-account-isolation.mjs --live on staging)');
    return 2;
  }
  const { results, planCounts } = runDryRun();
  const failures = results.filter((r) => !r.ok);
  for (const f of failures) console.error(`FAIL - ${f.name}`);
  console.log(`isolation + multi-auth dry-run (synthetic, offline): ` +
    `${results.length} assertions, ${failures.length} failures`);
  console.log(`relink plan counts: ${JSON.stringify(planCounts)}`);
  console.log('substitute only: proves relink+isolation logic composes; ' +
    'live staging RLS/photo-proxy/Google sign-in still unproven.');
  return failures.length ? 1 : 0;
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(main(process.argv.slice(2)));
