#!/usr/bin/env node
/**
 * Isolated backup-restore simulation — DRY RUN, always.
 *
 *   node scripts/backup-restore-isolated.mjs [backup.json]
 *   node scripts/backup-restore-isolated.mjs backup.json --out plan.json
 *   node scripts/backup-restore-isolated.mjs --out=plan.json backup.json
 *
 * Argument parsing is strict on purpose: an unknown flag, a
 * missing --out value, two input files, or --out pointing at the
 * input file itself all refuse (exit 2) instead of silently
 * validating the built-in sample or overwriting the backup with
 * the plan. Procedure: docs/backup-restore.md.
 *
 * Restores a decrypted /api/backup export into a throwaway
 * in-memory database (fresh Maps, parents first) and reports
 * exactly what a real restore into a scratch Supabase project
 * would hit:
 *   - shape/count/duplicate-id/FK validation (shared with
 *     backup-restore-test.mjs)
 *   - rows a current unique index would reject, quarantined
 *     instead of inserted: a second diy_completed for the same
 *     (user_id, scan_id) (user_actions_one_completed) and a
 *     second awarded row reusing a verify_photo_hash
 *     (user_actions_one_award_per_photo_hash). Old backups can
 *     legitimately contain these; a real restore must decide
 *     on them, not discover them mid-insert.
 *   - leaderboard recompute from the restored rows with the
 *     per-user+scan double-count guard, compared with the users
 *     sustainability_score cache when present (drift is
 *     reported, not hidden — scores are summed from actions)
 *   - photo manifest: rows carrying storage_key, which restore
 *     separately from the /api/backup/photos ZIP
 *   - SHA-256 of the backup file, so the validated file can be
 *     matched to the file later restored
 *
 * Isolation is the point: no Supabase connection, no network,
 * no --apply flag, and any restore-target env var pointing at
 * the production project is refused even though nothing would
 * be written. The only file ever written is the optional --out
 * plan JSON. With no argument a built-in sample (including one
 * duplicate completion) exercises the quarantine path.
 */
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BACKUP_PRIMARY_KEYS, RESTORE_ORDER, validateBackup } from './backup-restore-test.mjs';
import { PROD_REF } from './validate-db-config.mjs';

export const ISOLATED_SAMPLE = {
  exported_at: '2026-01-01T00:00:00.000Z',
  counts: { users: 2, scans: 2, user_actions: 3, usage_attempts: 1 },
  tables: {
    users: [
      { id: 'u1', email: 'u1@example.test', sustainability_score: 12 },
      { id: 'u2', email: 'u2@example.test', sustainability_score: 13 },
    ],
    scans: [
      { id: 's1', user_id: 'u1', storage_key: 'u1/s1.jpg' },
      { id: 's2', user_id: 'u2' },
    ],
    user_actions: [
      { id: 'a1', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-01T00:00:00Z' },
      // Duplicate completion: the unique index would reject this.
      { id: 'a2', user_id: 'u1', scan_id: 's1', action_type: 'diy_completed', impact_score: 12, created_at: '2026-01-02T00:00:00Z' },
      { id: 'a3', user_id: 'u2', scan_id: 's2', action_type: 'diy_completed', impact_score: 13, created_at: '2026-01-01T00:00:00Z', storage_key: 'u2/a3.jpg' },
    ],
    usage_attempts: [{ id: 't1', user_id: 'u1', kind: 'scan', scan_id: 's1' }],
  },
};

/**
 * Simulate the restore. Pure: takes the parsed backup, returns
 * { failures, inserted, quarantined, scores, drift, photos }.
 * Quarantined rows are reported, not counted as failures — the
 * backup is restorable once the owner decides on those rows.
 */
export function simulateIsolatedRestore(backup) {
  const { failures } = validateBackup(backup);
  // Photo manifest from the rows: scan/action storage_key plus
  // user avatar_storage_key (validateBackup counts only the
  // first two). These keys are what must be present as entries
  // in the /api/backup/photos ZIP (its manifest.json lists every
  // archived key, including orphans no row references, so the
  // ZIP may legitimately hold more keys than this list).
  const photoKeys = [...new Set([
    ...(backup?.tables?.scans ?? []).map((r) => r?.storage_key),
    ...(backup?.tables?.user_actions ?? []).map((r) => r?.storage_key),
    ...(backup?.tables?.users ?? []).map((r) => r?.avatar_storage_key),
  ].filter((k) => typeof k === 'string' && k.length > 0))].sort();
  const photos = photoKeys.length;
  const tables = backup?.tables ?? {};
  const db = Object.fromEntries(RESTORE_ORDER.map((t) => [t, new Map()]));
  const quarantined = [];
  const completedKeys = new Set();
  const awardedHashes = new Set();

  for (const table of RESTORE_ORDER) {
    for (const row of tables[table] ?? []) {
      // Key by the table's primary key (checklists/supplies/
      // diy_idea_cache have no `id` column).
      const rowKey = BACKUP_PRIMARY_KEYS[table]
        .map((col) => String(row?.[col] ?? '')).join('\u0000');
      if (db[table].has(rowKey)) continue; // duplicate key already a failure
      if (table === 'user_actions' && row.action_type === 'diy_completed') {
        const key = `${row.user_id}:${row.scan_id}`;
        if (row.scan_id && completedKeys.has(key)) {
          quarantined.push({ table, id: row.id, reason: 'second diy_completed for user+scan (user_actions_one_completed)' });
          continue;
        }
        if (row.verify_photo_hash && awardedHashes.has(`${row.user_id}:${row.verify_photo_hash}`)) {
          quarantined.push({ table, id: row.id, reason: 'awarded verify_photo_hash reused (user_actions_one_award_per_photo_hash)' });
          continue;
        }
        if (row.scan_id) completedKeys.add(key);
        if (row.verify_photo_hash) awardedHashes.add(`${row.user_id}:${row.verify_photo_hash}`);
      }
      db[table].set(rowKey, row);
    }
  }

  // Leaderboard recompute with the double-count guard: only the
  // first diy_completed per user+scan earns points (quarantined
  // rows never landed, and the guard also covers any that
  // slipped by). Keyed by user too, like the SQL partition and
  // the TS fallback: another user's completion of the same
  // scan_id is their own award.
  const seenScans = new Set();
  const scores = {};
  const actions = [...db.user_actions.values()]
    .sort((x, y) => String(x.created_at ?? '').localeCompare(String(y.created_at ?? '')));
  for (const action of actions) {
    if (action.action_type === 'diy_completed' && action.scan_id) {
      const key = `${action.user_id}:${action.scan_id}`;
      if (seenScans.has(key)) continue;
      seenScans.add(key);
    }
    scores[action.user_id] = (scores[action.user_id] ?? 0) + (Number(action.impact_score) || 0);
  }
  const drift = [];
  for (const user of db.users.values()) {
    if (typeof user.sustainability_score === 'number'
      && user.sustainability_score !== (scores[user.id] ?? 0)) {
      drift.push({ user_id: user.id, cached: user.sustainability_score, recomputed: scores[user.id] ?? 0 });
    }
  }
  const inserted = Object.fromEntries(RESTORE_ORDER.map((t) => [t, db[t].size]));
  return { failures, inserted, quarantined, scores, drift, photos, photoKeys };
}

/**
 * Strict CLI parsing. Returns { file, outPath } (either may be
 * null); throws an Error with a usage message on anything
 * ambiguous. Exported for offline tests.
 *
 * Regression this guards: the old parser located the input as
 * "first arg that is not --out's value", which with no --out at
 * all excluded argv[0] — so `script backup.json` silently
 * validated the built-in sample and reported success for a file
 * it never read.
 */
export function parseIsolatedArgs(args) {
  let file = null;
  let outPath = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--apply' || arg === '--live') {
      throw new Error('Refusing: this script is an isolated dry run and has no apply/live mode.');
    }
    if (arg === '--out' || arg.startsWith('--out=')) {
      if (outPath !== null) throw new Error('usage: --out given twice');
      const value = arg === '--out' ? args[i + 1] : arg.slice('--out='.length);
      if (!value || value.startsWith('--')) throw new Error('usage: --out needs a plan file path');
      outPath = value;
      if (arg === '--out') i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`usage: unknown option ${arg}`);
    } else if (file !== null) {
      throw new Error('usage: exactly one backup file (or none for the built-in sample)');
    } else {
      file = arg;
    }
  }
  if (file && outPath && path.resolve(file) === path.resolve(outPath)) {
    throw new Error('Refusing: --out is the input backup file; the plan would overwrite the backup.');
  }
  return { file, outPath };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('usage: node scripts/backup-restore-isolated.mjs [backup.json] [--out plan.json]');
    console.log('Isolated dry run only: no network, no apply mode. No file = built-in sample.');
    console.log('See docs/backup-restore.md for the full restore procedure.');
    return;
  }
  let file;
  let outPath;
  try {
    ({ file, outPath } = parseIsolatedArgs(args));
  } catch (error) {
    console.error(error.message);
    console.error('usage: node scripts/backup-restore-isolated.mjs [backup.json] [--out plan.json]');
    process.exit(2);
  }
  // Even though nothing is written, refuse a production target in
  // the environment so a copied command line cannot normalise it.
  for (const name of ['ECOVATE_RESTORE_TARGET_URL', 'ECOVATE_STAGING_SUPABASE_URL', 'DB_VALIDATE_URL']) {
    if ((process.env[name] || '').includes(PROD_REF)) {
      console.error(`Refusing: ${name} points at the production project. Restore into a scratch project first.`);
      process.exit(1);
    }
  }

  let backup = ISOLATED_SAMPLE;
  let sha256 = null;
  if (file) {
    let raw;
    try {
      raw = readFileSync(file);
      backup = JSON.parse(raw.toString('utf8'));
    } catch (error) {
      console.error(`Could not read/parse ${file}: ${error.message}`);
      console.error('Decrypt the .age file first; this script only reads plain JSON.');
      process.exit(1);
    }
    sha256 = createHash('sha256').update(raw).digest('hex');
  }

  const result = simulateIsolatedRestore(backup);
  for (const msg of result.failures) console.error(`FAIL ${msg}`);
  if (result.failures.length) {
    console.error(`backup-restore-isolated: ${result.failures.length} failure(s) — do not restore from this file.`);
    process.exit(1);
  }
  const plan = {
    mode: 'isolated-dry-run',
    source: file ?? 'built-in sample',
    sha256,
    exported_at: backup.exported_at,
    restore_order: RESTORE_ORDER,
    would_insert: result.inserted,
    quarantined: result.quarantined,
    leaderboard_recomputed: result.scores,
    score_cache_drift: result.drift,
    photo_rows_with_storage_key: result.photos,
    photo_storage_keys: result.photoKeys,
    note: 'Nothing written, no network. Every photo_storage_keys entry must exist in the photos ZIP manifest (the ZIP may hold extra orphan files). Real restore: scratch Supabase project, migrations in order, insert in restore_order, decide quarantined rows, restore photos from the ZIP into the user-uploads bucket, verify leaderboard, only then consider production. See docs/backup-restore.md.',
  };
  console.log(JSON.stringify(plan, null, 2));
  if (outPath) {
    // Write via a sibling temp file + rename so a crash mid-write
    // cannot leave a truncated plan that looks complete.
    const tmpPath = `${outPath}.tmp-${process.pid}`;
    try {
      writeFileSync(tmpPath, `${JSON.stringify(plan, null, 2)}\n`);
      renameSync(tmpPath, outPath);
    } catch (error) {
      console.error(`Could not write plan to ${outPath}: ${error.message}`);
      process.exit(1);
    }
    console.error(`plan written to ${outPath}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
