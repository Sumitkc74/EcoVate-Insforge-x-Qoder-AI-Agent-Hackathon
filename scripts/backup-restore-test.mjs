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
 */
import { readFileSync } from 'node:fs';

const TABLES = ['users', 'scans', 'user_actions', 'usage_attempts'];
// Parents before children, so foreign keys resolve on insert.
const RESTORE_ORDER = ['users', 'scans', 'user_actions', 'usage_attempts'];

const SAMPLE = {
  exported_at: '2026-01-01T00:00:00.000Z',
  counts: { users: 1, scans: 1, user_actions: 1, usage_attempts: 0 },
  tables: {
    users: [{ id: 'sample-user' }],
    scans: [{ id: 'sample-scan', user_id: 'sample-user' }],
    user_actions: [{ id: 'sample-action', user_id: 'sample-user', scan_id: 'sample-scan' }],
    usage_attempts: [],
  },
};

const file = process.argv[2];
let backup = SAMPLE;
if (file) {
  try {
    backup = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`Could not read/parse ${file}: ${error.message}`);
    console.error('Decrypt the .age file first; this script only reads plain JSON.');
    process.exit(1);
  }
}

let failures = 0;
const fail = (msg) => { failures += 1; console.error(`FAIL ${msg}`); };

if (!backup || typeof backup !== 'object') fail('backup is not a JSON object');
if (!backup.exported_at || Number.isNaN(Date.parse(backup.exported_at))) {
  fail('exported_at missing or not a date');
}
const tables = backup.tables ?? {};
for (const table of TABLES) {
  if (!Array.isArray(tables[table])) { fail(`tables.${table} missing or not an array`); continue; }
  const declared = backup.counts?.[table];
  if (declared !== tables[table].length) {
    fail(`counts.${table}=${declared} but ${tables[table].length} rows present`);
  }
  for (const row of tables[table]) {
    if (!row || typeof row !== 'object' || !('id' in row)) {
      fail(`tables.${table} has a row without an id`);
      break;
    }
  }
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
const photos = (tables.scans ?? []).filter((r) => r.storage_key).length;

if (failures) {
  console.error(`backup-restore-test: ${failures} failure(s) — do not restore from this file.`);
  process.exit(1);
}
console.log(`backup-restore-test (dry run${file ? `, ${file}` : ', built-in sample'}): OK`);
console.log(`  exported_at: ${backup.exported_at}`);
for (const table of RESTORE_ORDER) console.log(`  would insert ${tables[table].length} rows into ${table}`);
console.log(`  ${photos} scan row(s) carry a storage_key (photos restore separately from the ZIP export)`);
console.log('  Nothing was written. Real restore: scratch project first, see docs/ops-monitoring.md.');
