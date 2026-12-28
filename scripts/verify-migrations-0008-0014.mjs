#!/usr/bin/env node
/**
 * Verify migrations 0008-0017 still contain the objects they
 * (filename kept at 0008-0014: maintenance.mjs and tests
 * reference it; coverage now includes 0015, 0016 and 0017)
 * exist to create, and that the final leaderboard functions
 * match docs/leaderboard.sql (migration drift).
 *
 * scripts/verify-migrations.mjs covers numbering, byte-identical
 * copies, defined-before-use and RLS coverage for the whole
 * sequence. This script is the per-migration complement for the
 * repair/extension migrations: a file edited down to a no-op
 * (or a grant dropped) would pass those checks while silently
 * un-fixing production. Substring/regex level on purpose — it
 * catches deletions and renames, not SQL semantics. Behaviour
 * is covered by tests/leaderboard-equivalence.test.mjs and
 * friends; verifying a live database is
 * docs/migration-verification.md.
 *
 * Read-only and offline: it never connects to Supabase.
 *
 *   node scripts/verify-migrations-0008-0014.mjs
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'supabase', 'migrations');

let failures = 0;
const fail = (msg) => { failures += 1; console.error(`FAIL ${msg}`); };

const EXPECTED = {
  '0008_analytics_rank_fix.sql': [
    /CREATE OR REPLACE FUNCTION public\.user_analytics\(p_user_id uuid\)/i,
    /PARTITION BY a\.scan_id, a\.action_type/,
    /GRANT EXECUTE ON FUNCTION public\.user_analytics\(uuid\) TO service_role/i,
    /REVOKE ALL ON FUNCTION public\.user_analytics\(uuid\) FROM anon/i,
  ],
  '0009_durable_rate_limit.sql': [
    /CREATE TABLE IF NOT EXISTS public\.rate_limit_buckets/i,
    /CREATE OR REPLACE FUNCTION public\.check_rate_limit\(/i,
    /CREATE OR REPLACE FUNCTION public\.prune_rate_limit_buckets\(\)/i,
    /ENABLE ROW LEVEL SECURITY/i,
    /GRANT EXECUTE ON FUNCTION public\.check_rate_limit\(text, integer, integer\) TO service_role/i,
    /GRANT EXECUTE ON FUNCTION public\.prune_rate_limit_buckets\(\) TO service_role/i,
    /REVOKE ALL ON TABLE public\.rate_limit_buckets FROM anon/i,
  ],
  '0010_ai_metrics_cache_cost.sql': [
    /ADD COLUMN IF NOT EXISTS cache_hit/i,
    /ADD COLUMN IF NOT EXISTS cost_usd/i,
    /ADD COLUMN IF NOT EXISTS input_tokens/i,
    /ADD COLUMN IF NOT EXISTS output_tokens/i,
    /ADD COLUMN IF NOT EXISTS cost_status/i,
  ],
  // 0011 is superseded by 0014 for the partition key, but it is
  // still the migration that put the guard on the all-time
  // board; keep it intact for databases replaying in order.
  '0011_leaderboard_double_count_guard.sql': [
    /CREATE OR REPLACE FUNCTION public\.leaderboard_top20\(\)/i,
    /CREATE OR REPLACE FUNCTION public\.leaderboard_period_top20\(p_since timestamptz\)/i,
    /completion_rank > 1/,
  ],
  '0012_duplicate_photo_bands.sql': [
    /verify_photo_dhash_band6/,
    /user_actions_photo_band1_idx/,
    /CREATE OR REPLACE FUNCTION public\.reject_duplicate_awarded_photo\(\)/i,
    /CREATE TRIGGER user_actions_reject_duplicate_photo/i,
    /pg_advisory_xact_lock/,
  ],
  '0013_duplicate_photo_exact_sha.sql': [
    /user_actions_one_award_per_photo_sha256/,
    /CREATE OR REPLACE FUNCTION public\.reject_duplicate_awarded_photo\(\)/i,
    /CREATE TRIGGER user_actions_reject_duplicate_photo/i,
  ],
  '0015_duplicate_trigger_fail_closed.sql': [
    /CREATE OR REPLACE FUNCTION public\.reject_duplicate_awarded_photo\(\)/i,
    /CREATE TRIGGER user_actions_reject_duplicate_photo/i,
    /pg_advisory_xact_lock/,
    /verify_photo_dhash_band6 = substr\(candidate_dhash, 15, 2\)/,
    /duplicate-photo check unavailable, retry/,
    /ERRCODE = 'serialization_failure'/,
    /ERRCODE = 'unique_violation'/,
  ],
  '0016_scan_disposal.sql': [
    /ADD COLUMN IF NOT EXISTS material_condition/i,
    /'clean','contaminated','mixed_materials','unknown'/,
    /ADD COLUMN IF NOT EXISTS disposal_recommendation/i,
    /'recycle','compost','general_waste','retail_drop_off','specialist_collection','check_local_rules','unknown'/,
    /CREATE INDEX IF NOT EXISTS users_leaderboard_opt_out_idx/i,
    /CREATE INDEX IF NOT EXISTS users_email_lower_idx/i,
  ],
  '0017_normalized_email_opt_out.sql': [
    /ADD COLUMN email_normalized TEXT/i,
    /GENERATED ALWAYS AS \(NULLIF\(LOWER\(BTRIM\(email\)\), ''\)\) STORED/i,
    /CREATE INDEX IF NOT EXISTS users_email_normalized_opt_out_idx/i,
    /CREATE OR REPLACE FUNCTION public\.leaderboard_opted_out\(/i,
    /REVOKE ALL ON FUNCTION public\.leaderboard_opted_out\(uuid\[\], text\[\]\) FROM anon/i,
    /GRANT EXECUTE ON FUNCTION public\.leaderboard_opted_out\(uuid\[\], text\[\]\) TO service_role/i,
    /ADD COLUMN IF NOT EXISTS packaging_size_band/i,
  ],
  '0014_leaderboard_per_user_dedupe.sql': [
    /CREATE OR REPLACE FUNCTION public\.leaderboard_top20\(\)/i,
    /CREATE OR REPLACE FUNCTION public\.leaderboard_period_top20\(p_since timestamptz\)/i,
    /PARTITION BY a\.user_id, a\.scan_id, a\.action_type/,
    /GRANT EXECUTE ON FUNCTION public\.leaderboard_top20\(\) TO service_role/i,
    /GRANT EXECUTE ON FUNCTION public\.leaderboard_period_top20\(timestamptz\) TO service_role/i,
    /REVOKE ALL ON FUNCTION public\.leaderboard_period_top20\(timestamptz\) FROM anon/i,
  ],
};

for (const [file, patterns] of Object.entries(EXPECTED)) {
  const filePath = path.join(dir, file);
  if (!existsSync(filePath)) { fail(`missing migration ${file}`); continue; }
  const sql = readFileSync(filePath, 'utf8');
  for (const re of patterns) {
    if (!re.test(sql)) fail(`${file}: expected object missing (${re})`);
  }
  // The per-user partition must appear in BOTH leaderboard
  // functions, not just one board, and the old scan-first
  // partition must be gone.
  // 0015 exists to remove the warn-and-allow path: a
  // RAISE WARNING anywhere in it re-opens unchecked awards.
  // (Comments stripped first: 0015's header names the old
  // RAISE WARNING behaviour it removes.)
  if (file.startsWith('0015_') &&
      /RAISE\s+WARNING/i.test(sql.replace(/--[^\n]*/g, ''))) {
    fail(`${file}: RAISE WARNING present — 0015 must fail closed, not warn and allow`);
  }
  if (file.startsWith('0014_')) {
    const n = (sql.match(/PARTITION BY a\.user_id, a\.scan_id, a\.action_type/g) || []).length;
    if (n !== 2) fail(`${file}: per-user partition in ${n} function(s), expected 2`);
    if (/PARTITION BY a\.scan_id/.test(sql)) fail(`${file}: old scan-first partition still present`);
  }
}

// Final-state drift: the last migration defining the leaderboard
// functions (0014) must carry exactly the docs/leaderboard.sql
// bodies, so replaying migrations and running the docs file
// land on the same deployed functions.
{
  const bodies = (sql) => [...sql.matchAll(/\$\$([\s\S]*?)\$\$/g)].map((m) => m[1]);
  const docsPath = path.join(root, 'docs', 'leaderboard.sql');
  const finalPath = path.join(dir, '0014_leaderboard_per_user_dedupe.sql');
  if (existsSync(docsPath) && existsSync(finalPath)) {
    const docsBodies = bodies(readFileSync(docsPath, 'utf8'));
    const finalBodies = bodies(readFileSync(finalPath, 'utf8'));
    if (JSON.stringify(docsBodies) !== JSON.stringify(finalBodies)) {
      fail('0014 leaderboard function bodies drifted from docs/leaderboard.sql — edit both or neither');
    }
  } else {
    fail('docs/leaderboard.sql or 0014 missing for drift check');
  }
}

if (failures) {
  console.error(`verify-migrations-0008-0014: ${failures} failure(s)`);
  process.exit(1);
}
console.log('verify-migrations-0008-0014: 10 migrations (0008-0017) OK, objects present, 0015 fails closed, 0016/0017 columns present, leaderboard bodies match docs.');
