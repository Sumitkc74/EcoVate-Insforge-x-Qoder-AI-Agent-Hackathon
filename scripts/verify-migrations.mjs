#!/usr/bin/env node
/**
 * Verify supabase/migrations: numbering is sequential, every
 * file is non-empty SQL, each consolidated copy is still
 * byte-identical to its original location (drift = failure),
 * and every table/column is defined before a later statement
 * indexes or alters it (0002 once indexed scans.image_hash,
 * which no migration created — fresh installs failed there).
 * Also asserts the tables/columns production code reads/writes
 * are all created somewhere in the sequence, that no numeric
 * prefix or slug is duplicated, that no non-SQL file hides in
 * the migrations folder, and that every created table gets RLS
 * enabled at or after its creation (explicit ALTER, or the
 * 0004 DO-loop array for tables created before 0004 — a table
 * created after the loop that only the loop names would slip
 * through unprotected, so order matters here).
 * Read-only and offline (a dry run): it never connects to
 * Supabase and never writes. --json prints the inventory
 * (migrations, tables+columns, RLS coverage, failures).
 *
 *   node scripts/verify-migrations.mjs [--json]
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

const args = process.argv.slice(2);
const json = args.includes('--json');
const unknown = args.filter((a) => !['--json', '--help', '-h'].includes(a));
if (args.includes('--help') || args.includes('-h')) {
  console.log('usage: node scripts/verify-migrations.mjs [--json]  (offline dry run, never connects)');
  process.exit(0);
}
if (unknown.length) {
  console.error(`Refusing: unknown argument(s) ${unknown.join(', ')}`);
  process.exit(2);
}

const failureList = [];
let failures = 0;
const fail = (msg) => {
  failures += 1;
  failureList.push(msg);
  if (!json) console.error(`FAIL ${msg}`);
};

if (!existsSync(dir)) {
  fail('supabase/migrations does not exist');
  if (json) console.log(JSON.stringify({ mode: 'offline-dry-run', failures: failureList }, null, 2));
  process.exit(1);
}
const entries = readdirSync(dir).sort();
for (const entry of entries) {
  if (!entry.endsWith('.sql')) fail(`${entry}: non-SQL file in supabase/migrations`);
}
const files = entries.filter((f) => f.endsWith('.sql'));
{
  const prefixes = new Map();
  const slugs = new Map();
  for (const file of files) {
    const m = file.match(/^(\d{4})_(.+)\.sql$/);
    if (!m) { fail(`${file}: name must be NNNN_slug.sql`); continue; }
    if (prefixes.has(m[1])) fail(`${file}: duplicate numeric prefix ${m[1]} (also ${prefixes.get(m[1])})`);
    if (slugs.has(m[2])) fail(`${file}: duplicate slug ${m[2]} (also ${slugs.get(m[2])})`);
    prefixes.set(m[1], file);
    slugs.set(m[2], file);
  }
}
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
  // DO $$...$$ blocks are catalog-guarded DDL (0017 generated
  // column): keep their ALTER TABLE statements, drop the rest.
  .replace(/DO\s+\$\$([\s\S]*?)\$\$/gi, (_, body) =>
    [...body.matchAll(/alter table public\.\w+[\s\S]*?(?=;)/gi)]
      .map((m) => `${m[0]};`).join('\n'))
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
      for (const add of m[2].matchAll(/add column (?:if not exists )?(\w+)/gi)) define(table, [add[1].toLowerCase()]);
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
  users: ['id', 'email', 'email_normalized', 'name', 'avatar', 'sustainability_score', 'leaderboard_opt_out', 'created_at'],
  scans: ['id', 'user_id', 'product_name', 'materials', 'carbon_footprint', 'recyclability_score', 'image_url', 'packaging_type', 'estimated_co2_saved', 'label_text', 'diy_ideas', 'corrected_weight_kg', 'corrected_material_breakdown', 'scan_error', 'image_hash', 'scan_source', 'material_condition', 'disposal_recommendation', 'packaging_size_band', 'created_at'],
  user_actions: ['id', 'user_id', 'scan_id', 'action_type', 'impact_score', 'image_url', 'feedback', 'project_title', 'verify_match_confidence', 'verify_code_seen', 'verify_code_ok', 'packaging_type', 'estimated_co2_saved', 'verify_photo_hash', 'verify_photo_dhash', 'verify_photo_sha256', 'verify_photo_dhash_band1', 'verify_photo_dhash_band2', 'verify_photo_dhash_band3', 'verify_photo_dhash_band4', 'verify_photo_dhash_band5', 'verify_photo_dhash_band6', 'verify_photo_crop_dhash', 'verify_photo_crop_dhash_band1', 'verify_photo_crop_dhash_band2', 'verify_photo_crop_dhash_band3', 'verify_photo_crop_dhash_band4', 'verify_photo_crop_dhash_band5', 'verify_photo_crop_dhash_band6', 'verify_outcome', 'verify_reason', 'created_at'],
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

// Duplicate-photo guard objects (0012/0013/0015): the exact-SHA
// unique index and the band-narrowed trigger must stay in the
// sequence — PostgREST cannot probe indexes/triggers, so this
// offline check plus the pg_indexes query in 0013 are the guard.
{
  const allSql = files.map((f) => readFileSync(path.join(dir, f), 'utf8')).join('\n');
  for (const needle of [
    'user_actions_one_award_per_photo_sha256',
    'CREATE UNIQUE INDEX IF NOT EXISTS user_actions_one_award_per_photo_sha256',
    'user_actions_reject_duplicate_photo',
    'pg_advisory_xact_lock',
    'verify_photo_dhash_band6 = substr(candidate_dhash, 15, 2)',
    // 0022 crop bands + cross-comparing trigger.
    'verify_photo_crop_dhash_band6 = substr(candidate_crop_dhash, 15, 2)',
    'verify_photo_crop_dhash_band1 = substr(candidate_dhash, 1, 3)',
    'user_actions_photo_crop_band1_idx',
    // 0015 fail-closed: unexpected trigger errors reject the
    // award (retryable) instead of warning and allowing it.
    'duplicate-photo check unavailable, retry',
    "ERRCODE = 'serialization_failure'",
    // 0016 scan disposal columns + opt-out/email indexes.
    'material_condition',
    'disposal_recommendation',
    'users_leaderboard_opt_out_idx',
    'users_email_lower_idx',
    // 0017 normalized-email opt-out + packaging size band.
    'email_normalized',
    'leaderboard_opted_out',
    'users_email_normalized_opt_out_idx',
    'packaging_size_band',
  ]) {
    if (!allSql.includes(needle)) fail(`required migration object missing: ${needle}`);
  }
}

// --- RLS coverage, in migration order ---------------------------
// A table counts as covered only if RLS is enabled in its own
// migration or a later one: an explicit ALTER, or a DO-loop array
// naming it in a file at/after its creation (0004's loop skips
// tables that do not exist yet, so naming a later table there
// protects nothing).
const createdIn = new Map(); // table -> file index
const rlsIn = new Map(); // table -> earliest covering file index
files.forEach((file, i) => {
  const sql = readFileSync(path.join(dir, file), 'utf8');
  for (const m of sql.matchAll(/create table if not exists public\.(\w+)/gi)) {
    const table = m[1].toLowerCase();
    if (!createdIn.has(table)) createdIn.set(table, i);
  }
  for (const m of sql.matchAll(/alter table public\.(\w+) enable row level security/gi)) {
    const table = m[1].toLowerCase();
    if (!rlsIn.has(table)) rlsIn.set(table, i);
  }
  // DO-loop form: foreach t in array array['a','b',...] loop ...
  // execute format('alter table public.%I enable row level security', t)
  for (const loop of sql.matchAll(/array\s*\[([^\]]+)\][\s\S]{0,600}?enable row level security/gi)) {
    for (const name of loop[1].matchAll(/'(\w+)'/g)) {
      const table = name[1].toLowerCase();
      if (!rlsIn.has(table)) rlsIn.set(table, i);
    }
  }
});
for (const [table, createdIdx] of createdIn) {
  const rlsIdx = rlsIn.get(table);
  if (rlsIdx === undefined) {
    fail(`table ${table} is created in ${files[createdIdx]} but RLS is never enabled`);
  } else if (rlsIdx < createdIdx) {
    fail(`table ${table}: RLS enabled in ${files[rlsIdx]} before creation in ${files[createdIdx]} (loop would skip it)`);
  }
}

if (json) {
  console.log(JSON.stringify({
    mode: 'offline-dry-run',
    migrations: files,
    tables: Object.fromEntries(
      [...defined.entries()].sort().map(([t, cols]) => [t, [...cols].sort()]),
    ),
    rls: Object.fromEntries(
      [...createdIn.keys()].sort().map((t) => [t, {
        created_in: files[createdIn.get(t)],
        rls_enabled_in: rlsIn.has(t) ? files[rlsIn.get(t)] : null,
      }]),
    ),
    failures: failureList,
    note: 'Offline only: proves the migration sequence is self-consistent, not that production ran it. Live staging probe is scripts/validate-db-config.mjs --live.',
  }, null, 2));
}
if (failures) {
  if (!json) console.error(`verify-migrations: ${failures} failure(s)`);
  process.exit(1);
}
if (!json) {
  console.log(
    `verify-migrations: ${files.length} migrations OK, in order, no drift, ` +
    `${createdIn.size} tables all RLS-enabled (offline dry run, nothing connected).`,
  );
}
