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
import { createHash } from 'node:crypto';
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


// Canonical JSON + SHA-256, byte-identical to
// src/lib/backup/checksums.ts (cross-checked hash-for-hash in
// tests/review18-ops.test.mjs). Integrity against accidental
// corruption/editing, not authenticity — age encryption and
// local-only decrypted copies provide that.
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(',')}}`;
}

export const sha256Canonical = (value) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');

export function backupChecksums(tables) {
  const perTable = {};
  for (const name of Object.keys(tables).sort()) {
    perTable[name] = sha256Canonical(tables[name]);
  }
  const overall = sha256Canonical(
    Object.keys(perTable).sort().map((name) => ({
      table: name, rows: tables[name].length, sha256: perTable[name],
    })),
  );
  return { algorithm: 'sha256-canonical-json-v1', tables: perTable, overall };
}

/**
 * Pure validation of a parsed backup object.
 * Returns { failures: string[], photos: number }.
 * Also catches duplicate ids and usage_attempts orphans, which a
 * real insert would reject on the primary key / foreign key.
 */
export function validateBackup(backup) {
  const failures = [];
  const warnings = [];
  const fail = (msg) => failures.push(msg);
  if (!backup || typeof backup !== 'object') {
    return { failures: ['backup is not a JSON object'], warnings, photos: 0 };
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
  // Content checksums (newer exports): recompute per table and
  // overall; any mismatch means rows were edited/corrupted
  // after export — refuse. Older backups without checksums
  // still validate (counts/relationships only), which the CLI
  // prints so the weaker guarantee is visible, not silent.
  if (backup.checksums !== undefined) {
    if (backup.checksums?.algorithm !== 'sha256-canonical-json-v1') {
      fail(`checksums.algorithm=${backup.checksums?.algorithm} is not sha256-canonical-json-v1`);
    } else {
      const expected = backupChecksums(
        Object.fromEntries(Object.entries(tables).filter(([, rows]) => Array.isArray(rows))),
      );
      for (const [table, hash] of Object.entries(expected.tables)) {
        if (backup.checksums.tables?.[table] !== hash) {
          fail(`checksums.tables.${table} mismatch; rows changed after export`);
        }
      }
      for (const table of Object.keys(backup.checksums.tables ?? {})) {
        if (!(table in expected.tables)) {
          fail(`checksums.tables.${table} has no matching table in the backup`);
        }
      }
      if (backup.checksums.overall !== expected.overall) {
        fail('checksums.overall mismatch; backup changed after export');
      }
    }
  }
  // Export window, when present, must be a sane interval; a
  // long window means a wider cross-table seam (sequential
  // export, not a transactional snapshot).
  if (backup.export_window !== undefined) {
    const { started_at: started, finished_at: finished } = backup.export_window ?? {};
    if (Number.isNaN(Date.parse(started)) || Number.isNaN(Date.parse(finished)) ||
        Date.parse(finished) < Date.parse(started)) {
      fail('export_window is not a valid started_at <= finished_at interval');
    }
  }
  // Snapshot consistency (newer exports): the route re-exports
  // every table and requires identical per-table checksums
  // (src/lib/backup/snapshot-consistency.ts). When the marker is
  // present it must claim a verified second pass by the known
  // method — an unverified/unknown marker is not evidence.
  // Absence (older backup) is a warning: sequential export, a
  // write mid-export may straddle tables undetected.
  if (backup.snapshot_consistency !== undefined) {
    const sc = backup.snapshot_consistency ?? {};
    if (sc.method !== 'second-pass-checksum-recheck-v1') {
      fail(`snapshot_consistency.method=${sc.method} is not second-pass-checksum-recheck-v1`);
    }
    if (sc.second_pass_verified !== true) {
      fail('snapshot_consistency.second_pass_verified is not true; export straddled a write');
    }
    if (!Number.isInteger(sc.attempts) || sc.attempts < 1 || sc.attempts > 2) {
      fail(`snapshot_consistency.attempts=${sc.attempts} is not 1 or 2`);
    }
    if (!Array.isArray(sc.changed_tables_on_retry) ||
        sc.changed_tables_on_retry.some((t) => !(t in BACKUP_PRIMARY_KEYS))) {
      fail('snapshot_consistency.changed_tables_on_retry is not a list of known tables');
    }
    if (sc.attempts === 1 && Array.isArray(sc.changed_tables_on_retry) &&
        sc.changed_tables_on_retry.length > 0) {
      fail('snapshot_consistency claims attempt 1 but lists changed tables');
    }
  } else if (backup.checksums !== undefined) {
    warnings.push('snapshot_consistency absent: sequential export without second-pass recheck; a mid-export write may straddle tables');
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
  // Extra tables' foreign keys, plus same-owner consistency the
  // FKs alone do not enforce: an action/checklist pointing at
  // another user's scan would restore cleanly yet leak/mix
  // history across accounts.
  const scanOwner = new Map((tables.scans ?? []).map((r) => [r.id, r.user_id]));
  for (const action of tables.user_actions ?? []) {
    if (action.scan_id && scanOwner.has(action.scan_id) &&
        action.user_id && scanOwner.get(action.scan_id) !== action.user_id) {
      fail(`action ${action.id} belongs to a different user than its scan`);
    }
  }
  for (const row of tables.project_checklists ?? []) {
    if (row.user_id && !userIds.has(row.user_id)) {
      fail(`project_checklist (${row.user_id},${row.scan_id}) references missing user`);
    }
    if (row.scan_id && !scanIds.has(row.scan_id)) {
      fail(`project_checklist (${row.user_id},${row.scan_id}) references missing scan`);
    } else if (row.scan_id && row.user_id && scanOwner.get(row.scan_id) !== row.user_id) {
      fail(`project_checklist (${row.user_id},${row.scan_id}) belongs to a different user than its scan`);
    }
  }
  for (const row of tables.user_supplies ?? []) {
    if (row.user_id && !userIds.has(row.user_id)) {
      fail(`user_supplies ${row.user_id} references missing user`);
    }
  }
  // Duplicate normalized emails: relink-by-email and the
  // leaderboard person key both assume one row per person;
  // duplicates are restorable but must be decided before a
  // relink, so surface them here. Guests share no real email.
  const emailOwners = new Map();
  for (const user of tables.users ?? []) {
    const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (!email || email.endsWith('@anon.ecovate.local')) continue;
    if (emailOwners.has(email)) {
      // Warning, not failure: merged duplicate rows exist in
      // real data and restore fine; only email relink is blocked.
      warnings.push(`users ${emailOwners.get(email)} and ${user.id} share normalized email ${email}; resolve before auth relink`);
    } else emailOwners.set(email, user.id);
  }
  const photos = (tables.scans ?? []).filter((r) => r.storage_key).length
    + (tables.user_actions ?? []).filter((r) => r.storage_key).length;
  return { failures, warnings, photos };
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
  const { failures, warnings, photos } = validateBackup(backup);
  for (const msg of warnings) console.error(`WARN ${msg}`);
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
  console.log(backup.checksums
    ? '  checksums: per-table + overall SHA-256 verified'
    : '  checksums: ABSENT (older backup) — counts/relationships only, weaker guarantee');
  console.log(backup.snapshot_consistency
    ? `  snapshot: second-pass recheck verified (attempts=${backup.snapshot_consistency.attempts})`
    : '  snapshot: no second-pass recheck marker (older backup) — sequential-export seam unchecked');
  console.log(`  ${photos} row(s) carry a storage_key (photos restore separately from the ZIP export)`);
  console.log('  Nothing was written. Real restore: scratch project first, see docs/ops-monitoring.md.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
