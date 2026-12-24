#!/usr/bin/env node
/**
 * Verify supabase/migrations: numbering is sequential, every
 * file is non-empty SQL, and each consolidated copy is still
 * byte-identical to its original location (drift = failure).
 * Read-only and offline: it never connects to Supabase.
 *
 *   node scripts/verify-migrations.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'supabase', 'migrations');

const ORIGINALS = {
  '0001_initial_schema.sql': 'supabase-schema.sql',
  '0002_concurrency_constraints.sql': 'docs/concurrency-constraints.sql',
  '0003_leaderboard_top20.sql': 'docs/leaderboard.sql',
  '0004_rls_fix.sql': 'docs/rls-fix.sql',
  '0005_ops_persistence.sql': 'docs/ops-persistence.sql',
  '0006_security_privacy.sql': 'docs/security-privacy.sql',
  '0007_analytics.sql': 'docs/analytics.sql',
};

let failures = 0;
const fail = (msg) => { failures += 1; console.error(`FAIL ${msg}`); };

if (!existsSync(dir)) {
  fail('supabase/migrations does not exist');
  process.exit(1);
}
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
if (files.length === 0) fail('no migration files found');
files.forEach((file, i) => {
  const expected = String(i + 1).padStart(4, '0');
  if (!file.startsWith(`${expected}_`)) fail(`${file}: expected prefix ${expected}_`);
  const sql = readFileSync(path.join(dir, file), 'utf8');
  if (sql.trim().length < 20) fail(`${file}: suspiciously short`);
  if (/\b(drop\s+table|truncate)\b/i.test(sql)) fail(`${file}: destructive statement needs explicit review`);
  const original = ORIGINALS[file];
  if (original) {
    const originalPath = path.join(root, original);
    if (!existsSync(originalPath)) fail(`${file}: original ${original} missing`);
    else if (readFileSync(originalPath, 'utf8') !== sql) {
      fail(`${file}: drifted from ${original} — edit both or neither`);
    }
  }
});
for (const file of Object.keys(ORIGINALS)) {
  if (!files.includes(file)) fail(`missing migration ${file}`);
}
if (failures) {
  console.error(`verify-migrations: ${failures} failure(s)`);
  process.exit(1);
}
console.log(`verify-migrations: ${files.length} migrations OK, in order, no drift.`);
