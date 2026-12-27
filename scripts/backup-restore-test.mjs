#!/usr/bin/env node
/**
 * Backup restore test — DRY RUN by default.
 *
 * Validates a decrypted /api/backup JSON export (the weekly
 * age-encrypted download, decrypted locally first) and prints
 * the restore plan: per-table row counts and the insert order a
 * real restore would use. It never connects to Supabase and
 * never writes anything.
 *
 *   node scripts/backup-restore-test.mjs [path-to-backup.json]
 *
 * With no path it validates a small built-in sample so the
 * check itself can be smoke-tested. A real restore is a manual,
 * owner-run operation against a scratch project first — see
 * docs/ops-monitoring.md. There is deliberately no --apply
 * flag: restoring over production must not be one typo away.
 * For a fuller in-memory restore simulation (unique indexes,
 * leaderboard recompute, quarantine list) see
 * scripts/backup-restore-isolated.mjs.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Core tables every backup must carry (older backups predate
// the extra tables below and must still validate).
export const BACKUP_TABLES = ['users', 'scans', 'user_actions', 'usage_attempts'];
// Also exported by GET /api/backup since review-24; validated
// (declared counts + primary-key duplicates) whenever present,
// and listed after their parents in the restore order.
export const BACKUP_EXTRA_TABLES = ['project_checklists', 'user_supplies', 'diy_idea_cache'];
// Primary-key columns per table (diy_idea_cache and the
// checklist/supply tables have no `id` column).
export const BACKUP_PRIMARY_KEYS = {
  users: ['id'], scans: ['id'], user_actions: ['id'], usage_attempts: ['id'],
  project_checklists: ['user_id', 'scan_id', 'project_title'],
  user_supplies: ['user_id'], diy_idea_cache: ['cache_key'],
};
// Parents before children, so foreign keys resolve on insert.
export const RESTORE_ORDER = ['users', 'scans', 'user_actions', 'usage_attempts',
  'project_checklists', 'user_supplies', 'diy_idea_cache'];

export const SAMPLE_BACKUP = {
  exported_at: '2026-01-01T00:00:00.000Z',
  counts: { users: 1, scans: 1, user_actions: 1, usage_attempts: 0 },
  tables: {
    users: [{ id: 'sample-user' }],
    scans: [{ id: 'sample-scan', user_id: 'sample-user' }],
    user_actions: [{ id: 'sample-action', user_id: 'sample-user', scan_id: 'sample-scan' }],
    usage_attempts: [],
  },
};

/**
 * Pure validation of a parsed backup object.
 * Returns { failures: string[], photos: number }.
 * Also catches duplicate ids and usage_attempts orphans, which a
 * real insert would reject on the primary key / foreign key.
 */
export function validateBackup(backup) {
  const failures = [];
  const fail = (msg) => failures.push(msg);
  if (!backup || typeof backup !== 'object') {
    return { failures: ['backup is not a JSON object'], photos: 0 };
  }
  if (!backup.exported_at || Number.isNaN(Date.parse(backup.exported_at))) {
    fail('exported_at missing or not a date');
  }
  const tables = backup.tables ?? {};
  // A table present in the file but unknown to the validator
  // means the export grew a table the restore plan ignores —
  // flag it instead of silently dropping those rows.
  for (const table of Object.keys(tables)) {
    if (!(table in BACKUP_PRIMARY_KEYS)) {
      fail(`tables.${table} is not a known backup table; validator/restore plan must be updated`);
    }
  }
  for (const table of [...BACKUP_TABLES, ...BACKUP_EXTRA_TABLES]) {
    if (!Array.isArray(tables[table])) {
      // Extra tables may be absent in older backups; core may not.
      if (BACKUP_TABLES.includes(table)) fail(`tables.${table} missing or not an array`);
      continue;
    }
    const declared = backup.counts?.[table];
    if (declared !== tables[table].length) {
      fail(`counts.${table}=${declared} but ${tables[table].length} rows present`);
    }
    const keyColumns = BACKUP_PRIMARY_KEYS[table];
    const seen = new Set();
    for (const row of tables[table]) {
      if (!row || typeof row !== 'object' ||
          keyColumns.some((col) => row[col] === undefined || row[col] === null)) {
        fail(`tables.${table} has a row without its primary key (${keyColumns.join('+')})`);
        break;
      }
      const key = keyColumns.map((col) => String(row[col])).join('\u0000');
      if (seen.has(key)) {
        fail(keyColumns.length === 1 && keyColumns[0] === 'id'
          ? `tables.${table} has duplicate id ${key}`
          : `tables.${table} has duplicate primary key ${key.replaceAll('\u0000', '+')}`);
      }
      seen.add(key);
    }
  }
  // Newer exports record that counts were verified against the
  // exact database count per page; if the marker is present it
  // must say so (an explicit false is a truncated export).
  if (backup.pagination && backup.pagination.counts_verified !== true) {
    fail('pagination.counts_verified is not true; export was not count-verified');
  }
  // Referential sanity a restore would depend on.
  const userIds = new Set((tables.users ?? []).map((r) => r.id));
  const scanIds = new Set((tables.scans ?? []).map((r) => r.id));
  for (const scan of tables.scans ?? []) {
    if (scan.user_id && !userIds.has(scan.user_id)) fail(`scan ${scan.id} references missing user`);
  }
  for (const action of tables.user_actions ?? []) {
    if (action.user_id && !userIds.has(action.user_id)) fail(`action ${action.id} references missing user`);
    if (action.scan_id && !scanIds.has(action.scan_id)) fail(`action ${action.id} references missing scan`);
  }
  for (const attempt of tables.usage_attempts ?? []) {
    if (attempt.user_id && !userIds.has(attempt.user_id)) {
      fail(`usage_attempt ${attempt.id} references missing user`);
    }
    if (attempt.scan_id && !scanIds.has(attempt.scan_id)) {
      fail(`usage_attempt ${attempt.id} references missing scan`);
    }
  }
  const photos = (tables.scans ?? []).filter((r) => r.storage_key).length
    + (tables.user_actions ?? []).filter((r) => r.storage_key).length;
  return { failures, photos };
}

function main() {
  const file = process.argv[2];
  let backup = SAMPLE_BACKUP;
  if (file) {
    try {
      backup = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      console.error(`Could not read/parse ${file}: ${error.message}`);
      console.error('Decrypt the .age file first; this script only reads plain JSON.');
      process.exit(1);
    }
  }
  const { failures, photos } = validateBackup(backup);
  for (const msg of failures) console.error(`FAIL ${msg}`);
  if (failures.length) {
    console.error(`backup-restore-test: ${failures.length} failure(s) — do not restore from this file.`);
    process.exit(1);
  }
  console.log(`backup-restore-test (dry run${file ? `, ${file}` : ', built-in sample'}): OK`);
  console.log(`  exported_at: ${backup.exported_at}`);
  for (const table of RESTORE_ORDER) {
    if (Array.isArray(backup.tables[table])) {
      console.log(`  would insert ${backup.tables[table].length} rows into ${table}`);
    }
  }
  console.log(`  ${photos} row(s) carry a storage_key (photos restore separately from the ZIP export)`);
  console.log('  Nothing was written. Real restore: scratch project first, see docs/ops-monitoring.md.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
