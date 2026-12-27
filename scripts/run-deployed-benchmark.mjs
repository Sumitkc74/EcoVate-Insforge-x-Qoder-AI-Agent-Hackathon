#!/usr/bin/env node
// Run the TrashNet material benchmark against the DEPLOYED
// EcoVate app, where the Gemini/Groq keys live in Vercel —
// no provider keys needed on this machine.
//
// DRY RUN BY DEFAULT: prints the plan and makes no calls.
// Live run (spends deployment AI quota; the route hard-caps
// 40 calls/day default; owner may raise BENCHMARK_DAILY_CAP env
// temporarily for a larger run, then remove it to restore 40):
//   ECOVATE_BACKUP_TOKEN=... \
//   ECOVATE_BENCHMARK_CONFIRM=spend \
//     node scripts/run-deployed-benchmark.mjs --live
//       [--providers gemini,groq] [--limit 20] [--pace-ms 6500]
//       [--fixtures eval/fixtures-trashnet.jsonl] [--out-dir eval]
//       [--base-url https://ecovate.sumitkc74.com.np]
//
// The token comes from ECOVATE_BACKUP_TOKEN env only, is sent
// as the X-Backup-Token header, and is never printed. Selection
// is stratified round-robin by coarse_class, paced like
// provider-compare.mjs. Writes predictions-<provider>.jsonl
// (failed calls included as empty materials, so the score
// counts them), then scores each file with eval/score.mjs
// --coarse and prints the result.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const live = flag('--live');
const fixturesPath = opt('--fixtures', 'eval/fixtures-trashnet.jsonl');
const outDir = opt('--out-dir', 'eval');
const baseUrl = (opt('--base-url', process.env.ECOVATE_BASE_URL || 'https://ecovate.sumitkc74.com.np')).replace(/\/$/, '');
const limitRaw = Number(opt('--limit', '20'));
const limit = Number.isFinite(limitRaw) ? Math.min(300, Math.max(1, Math.floor(limitRaw))) : 20;
const paceRaw = Number(opt('--pace-ms', '6500'));
const paceMs = Number.isFinite(paceRaw) ? Math.min(60000, Math.max(0, Math.floor(paceRaw))) : 6500;
const providers = opt('--providers', 'gemini,groq')
  .split(',').map((p) => p.trim().toLowerCase()).filter(Boolean);
const unknown = providers.filter((p) => !['gemini', 'groq'].includes(p));
if (unknown.length || providers.length === 0) {
  console.error(`--providers must be a comma list of gemini,groq (got: ${providers.join(',') || 'none'})`);
  process.exit(2);
}

let fixtures;
try {
  fixtures = readFileSync(fixturesPath, 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l));
} catch (err) {
  console.error(`cannot read fixtures ${fixturesPath}: ${err.message}`);
  process.exit(2);
}
const labelled = fixtures.filter((f) => !f.needs_labelling && (f.label?.packaging_type || f.label?.materials?.length));
// Stratified round-robin by class, same as provider-compare.
const groups = new Map();
for (const f of labelled) {
  const key = f.coarse_class || f.label?.materials?.[0] || 'unknown';
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(f);
}
const selected = [];
for (let round = 0; selected.length < Math.min(limit, labelled.length); round += 1) {
  for (const rows of groups.values()) {
    if (rows[round] && selected.length < limit) selected.push(rows[round]);
  }
}
const selectedByClass = {};
for (const f of selected) {
  const key = f.coarse_class || f.label?.materials?.[0] || 'unknown';
  selectedByClass[key] = (selectedByClass[key] || 0) + 1;
}

const plan = {
  mode: live ? 'live' : 'dry-run',
  endpoint: `${baseUrl}/api/benchmark/material`,
  fixtures: fixturesPath,
  labelled: labelled.length,
  selected: selected.length,
  selected_by_class: selectedByClass,
  providers,
  calls: selected.length * providers.length,
  pace_ms: paceMs,
  token_present: Boolean(process.env.ECOVATE_BACKUP_TOKEN),
};
if (!live) {
  console.log(JSON.stringify({
    ...plan,
    note: 'Dry run: no calls, no quota spent. Live needs --live, ECOVATE_BENCHMARK_CONFIRM=spend and ECOVATE_BACKUP_TOKEN.',
  }, null, 2));
  process.exit(0);
}
if (process.env.ECOVATE_BENCHMARK_CONFIRM !== 'spend') {
  console.error('Refusing live run: set ECOVATE_BENCHMARK_CONFIRM=spend to spend deployment quota.');
  process.exit(2);
}
if (!process.env.ECOVATE_BACKUP_TOKEN) {
  console.error('Missing ECOVATE_BACKUP_TOKEN env. Nothing spent.');
  process.exit(2);
}
if (selected.length === 0) {
  console.error('No labelled fixtures selected. Nothing spent.');
  process.exit(2);
}

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
function fixtureDataUrl(fixture) {
  const path = isAbsolute(fixture.image) ? fixture.image : resolve(dirname(fixturesPath), fixture.image);
  if (!existsSync(path)) return null;
  const mime = MIME[extname(path).toLowerCase()];
  if (!mime) return null;
  return `data:${mime};base64,${readFileSync(path).toString('base64')}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(outDir, { recursive: true });
let callsMade = 0;
let stopped = null;
for (const provider of providers) {
  const rows = [];
  for (const fixture of selected) {
    if (stopped) break;
    const image = fixtureDataUrl(fixture);
    if (!image) {
      console.error(`skip ${fixture.id}: image not readable (${fixture.image})`);
      continue;
    }
    if (callsMade > 0 && paceMs > 0) await sleep(paceMs);
    callsMade += 1;
    const started = Date.now();
    try {
      const res = await fetch(`${baseUrl}/api/benchmark/material`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Backup-Token': process.env.ECOVATE_BACKUP_TOKEN,
        },
        body: JSON.stringify({ image, provider }),
        signal: AbortSignal.timeout(90000),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) {
        stopped = '401 Unauthorized — token rejected; stopping. Check ECOVATE_BACKUP_TOKEN matches BACKUP_TOKEN in Vercel.';
        break;
      }
      if (res.status === 429) {
        stopped = '429 — benchmark daily cap reached; stopping. Remaining fixtures not run.';
        break;
      }
      if (!res.ok) {
        // Counted in the score as a provider failure: it is a
        // benchmark result, not a skip and not a trash claim.
        rows.push({
          id: fixture.id, packaging_type: null, materials: [],
          provider, model: json.model || null,
          latency_ms: json.latency_ms ?? Date.now() - started,
          error: `HTTP ${res.status}`,
        });
        console.error(`${provider} ${fixture.id}: HTTP ${res.status} (counted as provider failure)`);
        continue;
      }
      rows.push({
        id: fixture.id,
        packaging_type: json.packaging_type ?? null,
        materials: Array.isArray(json.materials) ? json.materials : [],
        ...(json.uncertain ? { uncertain: true } : {}),
        ...(json.condition ? { condition: json.condition } : {}),
        provider: json.provider || provider,
        model: json.model || null,
        latency_ms: json.latency_ms ?? Date.now() - started,
      });
      console.log(`${provider} ${fixture.id}: ${json.material || 'unknown'} (${json.latency_ms}ms, cap ${json.daily_cap?.used ?? '?'}/${json.daily_cap?.limit ?? 40})`);
    } catch (err) {
      rows.push({
        id: fixture.id, packaging_type: null, materials: [],
        provider, model: null, latency_ms: Date.now() - started,
        error: String(err.message || err).slice(0, 200),
      });
      console.error(`${provider} ${fixture.id}: ${err.message} (counted as provider failure)`);
    }
  }
  const out = join(outDir, `predictions-${provider}.jsonl`);
  writeFileSync(out, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  console.log(`${provider}: wrote ${rows.length} predictions to ${out}`);
  if (rows.length) {
    const scored = spawnSync(
      process.execPath,
      // A capped/stopped run is partial: score it flagged as
      // such; a quotable final file must pass strict scoring.
      ['eval/score.mjs', '--coarse', '--allow-partial', fixturesPath, out],
      { encoding: 'utf8' },
    );
    console.log(`--- score ${provider} ---\n${scored.stdout || scored.stderr}`);
  }
  if (stopped) break;
}
if (stopped) {
  console.error(stopped);
  process.exit(1);
}
console.log('Done. Record date, n, per-class P/R/F1, latency and models in eval/RESULTS.md.');
