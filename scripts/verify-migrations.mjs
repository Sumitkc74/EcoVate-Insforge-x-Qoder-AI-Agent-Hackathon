#!/usr/bin/env node
/**
 * Verify supabase/migrations: numbering is sequential, every
 * file is non-empty SQL, each consolidated copy is still
 * byte-identical to its original location (drift = failure),
 * and every table/column is defined before a later statement
 * indexes or alters it (0002 once indexed scans.image_hash,
 * which no migration created — fresh installs failed there).
 * Also asserts the tables/columns production code reads/writes
 * are all created somewhere in the sequence.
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

// --- Defined-before-use + code-required objects -----------------
// Strip comments and function bodies ($$...$$) so only DDL counts.
const strip = (sql) => sql
  .replace(/--[^\n]*/g, '')
  .replace(/\$\$[\s\S]*?\$\$/g, '$$ $$');
const defined = new Map(); // table -> Set(columns)
const define = (table, cols) => {
  if (!defined.has(table)) defined.set(table, new Set());
  cols.forEach((c) => defined.get(table).add(c));
};
for (const file of files) {
  const sql = strip(readFileSync(path.join(dir, file), 'utf8'));
  // Walk statements in order; a statement may define then be used
  // by the next one in the same file.
  for (const stmt of sql.split(';')) {
    const s = stmt.trim();
    let m;
    if ((m = s.match(/create table if not exists public\.(\w+)\s*\(([\s\S]*)\)$/i))) {
      // Split on top-level commas only (numeric(10,4) has one).
      const parts = []; let depth = 0; let cur = '';
      for (const ch of m[2]) {
        if (ch === '(') depth += 1;
        if (ch === ')') depth -= 1;
        if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
      }
      if (cur.trim()) parts.push(cur);
      const cols = parts.map((line) => line.trim().split(/\s+/)[0].toLowerCase())
        .filter((w) => /^[a-z0-9_]+$/.test(w) && !['primary', 'constraint', 'unique', 'check', 'foreign'].includes(w));
      define(m[1].toLowerCase(), cols);
    } else if ((m = s.match(/alter table public\.(\w+)([\s\S]*)$/i))) {
      const table = m[1].toLowerCase();
      if (!defined.has(table)) fail(`${file}: ALTER TABLE ${table} before it is created`);
      for (const add of m[2].matchAll(/add column if not exists (\w+)/gi)) define(table, [add[1].toLowerCase()]);
    } else if ((m = s.match(/create (?:unique )?index if not exists \w+\s+on public\.(\w+)\s*\(([^)]+)\)/i))) {
      const table = m[1].toLowerCase();
      if (!defined.has(table)) { fail(`${file}: index on ${table} before it is created`); continue; }
      for (const col of m[2].split(',').map((c) => c.trim().split(/\s+/)[0].toLowerCase())) {
        if (/^[a-z0-9_]+$/.test(col) && !defined.get(table).has(col)) {
          fail(`${file}: index references ${table}.${col}, never created by an earlier migration`);
        }
      }
    }
  }
}
// Tables/columns production code (.from/.select/.insert/.upsert in
// src/) depends on. Extend when code starts using a new one.
const REQUIRED = {
  users: ['id', 'email', 'name', 'avatar', 'sustainability_score', 'leaderboard_opt_out', 'created_at'],
  scans: ['id', 'user_id', 'product_name', 'materials', 'carbon_footprint', 'recyclability_score', 'image_url', 'packaging_type', 'estimated_co2_saved', 'label_text', 'diy_ideas', 'corrected_weight_kg', 'corrected_material_breakdown', 'scan_error', 'image_hash', 'scan_source', 'created_at'],
  user_actions: ['id', 'user_id', 'scan_id', 'action_type', 'impact_score', 'image_url', 'feedback', 'project_title', 'verify_match_confidence', 'verify_code_seen', 'verify_code_ok', 'packaging_type', 'estimated_co2_saved', 'verify_photo_hash', 'verify_photo_dhash', 'verify_photo_sha256', 'verify_photo_dhash_band1', 'verify_photo_dhash_band2', 'verify_photo_dhash_band3', 'verify_photo_dhash_band4', 'verify_photo_dhash_band5', 'verify_photo_dhash_band6', 'verify_outcome', 'verify_reason', 'created_at'],
  usage_attempts: ['id', 'user_id', 'kind', 'scan_id', 'created_at'],
  alert_events: ['id', 'route', 'kind', 'created_at'],
  ai_metrics: ['id', 'route', 'outcome', 'provider', 'latency_ms', 'unavailable', 'created_at'],
  provider_circuit: ['provider', 'open_until', 'reason', 'updated_at'],
  diy_idea_cache: ['cache_key', 'ideas', 'updated_at'],
  project_checklists: ['user_id', 'scan_id', 'project_title', 'checked_steps', 'updated_at'],
  user_supplies: ['user_id', 'supplies', 'updated_at'],
};
for (const [table, cols] of Object.entries(REQUIRED)) {
  if (!defined.has(table)) { fail(`code-required table ${table} is never created`); continue; }
  for (const col of cols) {
    if (!defined.get(table).has(col)) fail(`code-required column ${table}.${col} is never created`);
  }
}

if (failures) {
  console.error(`verify-migrations: ${failures} failure(s)`);
  process.exit(1);
}
console.log(`verify-migrations: ${files.length} migrations OK, in order, no drift.`);
