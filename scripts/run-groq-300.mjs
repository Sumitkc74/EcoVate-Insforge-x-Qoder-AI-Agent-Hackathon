#!/usr/bin/env node
/**
 * Groq 300-image TrashNet run — resumable, DRY RUN by default.
 *
 *   node scripts/run-groq-300.mjs                 # plan, no calls
 *   node scripts/run-groq-300.mjs --score-only    # score existing file
 *   ECOVATE_BACKUP_TOKEN=<redacted> \
 *   ECOVATE_BENCHMARK_CONFIRM=spend \
 *     node scripts/run-groq-300.mjs --live [--max-calls 40]
 *       [--pace-ms 6500] [--out eval/predictions-groq-300.jsonl]
 *       [--fixtures eval/fixtures-trashnet.jsonl]
 *       [--base-url https://ecovate.sumitkc74.com.np]
 *
 * Why a separate runner: run-deployed-benchmark.mjs rewrites
 * predictions-<provider>.jsonl at the end, so a quota stop at
 * call 200 of 300 would lose the run. This runner appends each
 * Groq row to eval/predictions-groq-300.jsonl as soon as it
 * lands (append + fsync) and, on restart, skips fixture ids
 * already recorded. Rows recorded with an `error` (provider
 * failure counted as empty) are retried on the next invocation:
 * they are dropped from the file first, so the final file has
 * exactly one row per fixture. A 401 (bad token) or 429 (daily
 * cap) stops the run WITHOUT recording that fixture, so it is
 * retried later instead of scored as a miss.
 *
 * Selection is the same stratified round-robin as the Gemini
 * 300 run, all 300 labelled fixtures (50/class), provider
 * forced to groq so the numbers are one model, comparable with
 * eval/predictions-gemini-300.jsonl. The 20-row smoke file
 * eval/predictions-groq.jsonl is not reused or overwritten.
 *
 * CAP NOTE (owner action, this script changes no env): the
 * benchmark route caps BENCHMARK_DAILY_CAP calls per rolling
 * 24h, default 40 (src/lib/benchmark-cap.ts). A 300-call Groq
 * run therefore needs the owner to temporarily raise
 * BENCHMARK_DAILY_CAP in Vercel (e.g. 340 = 300 + that day's
 * earlier claims), redeploy, run, then remove it to restore
 * 40. Without that, --live stops cleanly at the 429 and each
 * later day resumes where it left off (~8 days at 40/day);
 * --max-calls chunks a run deliberately under the cap.
 * The token comes from ECOVATE_BENCHMARK_TOKEN (sent as
 * X-Benchmark-Token) or ECOVATE_BACKUP_TOKEN (X-Backup-Token),
 * env only, never printed.
 */
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAttemptLog, predictionRowHash, writeRunManifest } from './attempt-log.mjs';

export const GROQ_300_DEFAULT_OUT = 'eval/predictions-groq-300.jsonl';

/** Stratified round-robin by coarse_class (same as the Gemini 300 run). */
export function stratifiedOrder(fixtures) {
  const groups = new Map();
  for (const f of fixtures) {
    const key = f.coarse_class || f.label?.materials?.[0] || 'unknown';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  const ordered = [];
  for (let round = 0; ordered.length < fixtures.length; round += 1) {
    for (const rows of groups.values()) if (rows[round]) ordered.push(rows[round]);
  }
  return ordered;
}

/**
 * Split existing prediction rows into kept (final) and retryable
 * (error rows and duplicate ids after the first). Pure.
 */
export function partitionExisting(rows) {
  const kept = [];
  const retryIds = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row.id !== 'string') continue;
    if (row.error || seen.has(row.id)) { retryIds.push(row.id); continue; }
    seen.add(row.id);
    kept.push(row);
  }
  return { kept, retryIds, doneIds: seen };
}

/** Fixtures still to call, in stratified order. Pure. */
export function remainingFixtures(fixtures, doneIds) {
  return stratifiedOrder(fixtures).filter((f) => !doneIds.has(f.id));
}

function parseArgs(argv) {
  const opt = (name, fallback) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  const known = ['--live', '--score-only', '--max-calls', '--pace-ms', '--out', '--fixtures', '--base-url', '--attempt-log'];
  const unknown = argv.filter((a) => a.startsWith('--') && !known.includes(a));
  if (unknown.length) {
    console.error(`unknown flags: ${unknown.join(' ')} (see header)`);
    process.exit(2);
  }
  const maxRaw = Number(opt('--max-calls', '300'));
  const paceRaw = Number(opt('--pace-ms', '6500'));
  return {
    live: argv.includes('--live'),
    scoreOnly: argv.includes('--score-only'),
    maxCalls: Number.isFinite(maxRaw) ? Math.min(300, Math.max(1, Math.floor(maxRaw))) : 300,
    paceMs: Number.isFinite(paceRaw) ? Math.min(60000, Math.max(0, Math.floor(paceRaw))) : 6500,
    out: opt('--out', GROQ_300_DEFAULT_OUT),
    fixturesPath: opt('--fixtures', 'eval/fixtures-trashnet.jsonl'),
    baseUrl: opt('--base-url', process.env.ECOVATE_BASE_URL || 'https://ecovate.sumitkc74.com.np').replace(/\/$/, ''),
    // Immutable attempt log (scripts/attempt-log.mjs): every
    // HTTP attempt, hash-chained, never dropped on resume.
    attemptLog: opt('--attempt-log', null),
  };
}

function loadJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function score(out, fixturesPath) {
  // Partial by design until 300/300: --allow-partial scores the
  // in-progress file (flagged partial); duplicates still reject.
  const scored = spawnSync(process.execPath, ['eval/score.mjs', '--coarse', '--allow-partial', fixturesPath, out], { encoding: 'utf8' });
  console.log(`--- score groq (${out}) ---\n${scored.stdout || scored.stderr}`);
  return scored.status === 0;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let fixtures;
  try {
    fixtures = loadJsonl(opts.fixturesPath)
      .filter((f) => !f.needs_labelling && (f.label?.packaging_type || f.label?.materials?.length));
  } catch (err) {
    console.error(`cannot read fixtures ${opts.fixturesPath}: ${err.message}`);
    process.exit(2);
  }
  const existing = existsSync(opts.out) ? loadJsonl(opts.out) : [];
  const { kept, retryIds, doneIds } = partitionExisting(existing);
  const remaining = remainingFixtures(fixtures, doneIds);
  const byClass = {};
  for (const f of remaining) byClass[f.coarse_class || 'unknown'] = (byClass[f.coarse_class || 'unknown'] ?? 0) + 1;
  const callsThisRun = Math.min(opts.maxCalls, remaining.length);

  const plan = {
    mode: opts.scoreOnly ? 'score-only' : opts.live ? 'live' : 'dry-run',
    provider: 'groq',
    endpoint: `${opts.baseUrl}/api/benchmark/material`,
    fixtures: opts.fixturesPath,
    labelled: fixtures.length,
    out: opts.out,
    already_recorded: kept.length,
    error_rows_to_retry: retryIds.length,
    remaining: remaining.length,
    remaining_by_class: byClass,
    calls_this_run: opts.scoreOnly ? 0 : callsThisRun,
    pace_ms: opts.paceMs,
    estimated_pace_minutes: Math.round((callsThisRun * opts.paceMs) / 600) / 100,
    token_present: Boolean(process.env.ECOVATE_BENCHMARK_TOKEN || process.env.ECOVATE_BACKUP_TOKEN),
    attempt_log: opts.attemptLog || `${opts.out}.attempts.jsonl`,
    cap_note: 'Route cap BENCHMARK_DAILY_CAP defaults to 40/day in Vercel. For one 300-call run the owner must temporarily raise it (e.g. 340), redeploy, then remove it to restore 40. Otherwise this runner stops at the 429 and resumes on later days; progress is kept in the out file.',
  };
  if (opts.scoreOnly) {
    console.log(JSON.stringify(plan, null, 2));
    if (!kept.length) { console.error(`nothing recorded in ${opts.out} yet`); process.exit(1); }
    process.exit(score(opts.out, opts.fixturesPath) ? 0 : 1);
  }
  if (!opts.live) {
    console.log(JSON.stringify({
      ...plan,
      note: 'Dry run: no calls, no quota spent, out file untouched. Live needs --live, ECOVATE_BENCHMARK_CONFIRM=spend and ECOVATE_BENCHMARK_TOKEN or ECOVATE_BACKUP_TOKEN.',
    }, null, 2));
    return;
  }
  if (process.env.ECOVATE_BENCHMARK_CONFIRM !== 'spend') {
    console.error('Refusing live run: set ECOVATE_BENCHMARK_CONFIRM=spend to spend deployment quota.');
    process.exit(2);
  }
  const tokenHeader = process.env.ECOVATE_BENCHMARK_TOKEN
    ? ['X-Benchmark-Token', process.env.ECOVATE_BENCHMARK_TOKEN]
    : process.env.ECOVATE_BACKUP_TOKEN
      ? ['X-Backup-Token', process.env.ECOVATE_BACKUP_TOKEN]
      : null;
  if (!tokenHeader) {
    console.error('Missing ECOVATE_BENCHMARK_TOKEN / ECOVATE_BACKUP_TOKEN env. Nothing spent.');
    process.exit(2);
  }
  if (remaining.length === 0) {
    console.log(`All ${fixtures.length} fixtures already recorded in ${opts.out}. Scoring.`);
    process.exit(score(opts.out, opts.fixturesPath) ? 0 : 1);
  }

  // Drop retryable rows before appending, so the file always
  // holds at most one row per fixture.
  mkdirSync(dirname(opts.out) || '.', { recursive: true });
  if (retryIds.length) {
    writeFileSync(opts.out, kept.map((r) => JSON.stringify(r)).join('\n') + (kept.length ? '\n' : ''));
    console.log(`dropped ${retryIds.length} error/duplicate row(s) for retry`);
  }
  const fd = openSync(opts.out, 'a');
  const attemptLog = openAttemptLog(opts.attemptLog || `${opts.out}.attempts.jsonl`);
  const logAttempt = (fixture, fields) => {
    attemptLog.append({ fixture_id: fixture.id, provider: 'groq',
      attempt_for_fixture: attemptLog.countFor(fixture.id) + 1, ...fields });
  };
  const appendRow = (row) => {
    appendFileSync(fd, `${JSON.stringify(row)}\n`);
    fsyncSync(fd);
  };

  const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let callsMade = 0;
  let stopped = null;
  try {
    for (const fixture of remaining.slice(0, opts.maxCalls)) {
      const imagePath = isAbsolute(fixture.image) ? fixture.image : resolve(dirname(opts.fixturesPath), fixture.image);
      const mime = MIME[extname(imagePath).toLowerCase()];
      if (!existsSync(imagePath) || !mime) {
        console.error(`skip ${fixture.id}: image not readable (${fixture.image}) — not recorded, fix and resume`);
        logAttempt(fixture, { outcome: 'skipped_unreadable', error_class: 'image_not_readable' });
        continue;
      }
      if (callsMade > 0 && opts.paceMs > 0) await sleep(opts.paceMs);
      callsMade += 1;
      const started = Date.now();
      let res;
      let json;
      try {
        res = await fetch(`${opts.baseUrl}/api/benchmark/material`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [tokenHeader[0]]: tokenHeader[1] },
          body: JSON.stringify({
            image: `data:${mime};base64,${readFileSync(imagePath).toString('base64')}`,
            provider: 'groq',
          }),
          signal: AbortSignal.timeout(90000),
        });
        json = await res.json().catch(() => ({}));
      } catch (err) {
        const row = {
          id: fixture.id, packaging_type: null, materials: [], provider: 'groq',
          model: null, latency_ms: Date.now() - started,
          error: String(err.message || err).slice(0, 200),
        };
        appendRow(row);
        logAttempt(fixture, { outcome: 'network_error', latency_ms: row.latency_ms,
          error_class: err.name || 'network', prediction_sha256: predictionRowHash(row) });
        console.error(`groq ${fixture.id}: ${err.message} (recorded as error, retried on resume)`);
        continue;
      }
      if (res.status === 401) {
        logAttempt(fixture, { outcome: 'auth_401', http_status: 401, latency_ms: Date.now() - started, error_class: 'unauthorized' });
        stopped = '401 Unauthorized — token rejected; stopping without recording. Check the token matches Vercel, then resume.';
        break;
      }
      if (res.status === 429) {
        logAttempt(fixture, { outcome: 'cap_429', http_status: 429, latency_ms: Date.now() - started,
          cap_used: json.daily_cap?.used ?? null, cap_limit: json.daily_cap?.limit ?? null, error_class: 'daily_cap' });
        stopped = '429 — benchmark daily cap reached; stopping without recording. Resume after the cap window, or raise BENCHMARK_DAILY_CAP in Vercel temporarily (see header), then remove it.';
        break;
      }
      if (!res.ok) {
        const row = {
          id: fixture.id, packaging_type: null, materials: [], provider: 'groq',
          model: json.model || null, latency_ms: json.latency_ms ?? Date.now() - started,
          error: `HTTP ${res.status}`,
        };
        appendRow(row);
        logAttempt(fixture, { outcome: 'provider_error', http_status: res.status,
          model: row.model, latency_ms: row.latency_ms, error_class: `http_${res.status}`,
          cap_used: json.daily_cap?.used ?? null, cap_limit: json.daily_cap?.limit ?? null,
          deployed_commit: json.deployed_commit ?? null,
          prompt_version: json.prompt_version ?? null,
          wall_ms: Date.now() - started,
          prediction_sha256: predictionRowHash(row) });
        console.error(`groq ${fixture.id}: HTTP ${res.status} (recorded as error, retried on resume)`);
        continue;
      }
      const row = {
        id: fixture.id,
        packaging_type: json.packaging_type ?? null,
        materials: Array.isArray(json.materials) ? json.materials : [],
        provider: json.provider || 'groq',
        model: json.model || null,
        latency_ms: json.latency_ms ?? Date.now() - started,
        // Provenance + physical observation + disposal, when
        // the route returns them (dropping prompt_version made
        // past runs unattributable to a prompt).
        ...(json.prompt_version ? { prompt_version: json.prompt_version } : {}),
        ...(json.condition ? { condition: json.condition } : {}),
        ...('recyclable' in json ? { recyclable: json.recyclable } : {}),
        ...(json.disposal_recommendation ? { disposal_recommendation: json.disposal_recommendation } : {}),
        ...(json.primary_material ? { primary_material: json.primary_material } : {}),
        ...(Array.isArray(json.secondary_materials) ? { secondary_materials: json.secondary_materials } : {}),
        ...(json.item ? { item: json.item } : {}),
        ...(json.construction ? { construction: json.construction } : {}),
        ...(json.separability ? { separability: json.separability } : {}),
        ...(json.rule_id ? { rule_id: json.rule_id } : {}),
        ...(Array.isArray(json.uncertainties) ? { uncertainties: json.uncertainties } : {}),
        ...(json.deployed_commit ? { deployed_commit: json.deployed_commit } : {}),
        ...(json.claim_ms != null ? { claim_ms: json.claim_ms } : {}),
      };
      appendRow(row);
      logAttempt(fixture, { outcome: 'success', http_status: res.status,
        model: row.model, latency_ms: row.latency_ms,
        cap_used: json.daily_cap?.used ?? null, cap_limit: json.daily_cap?.limit ?? null,
        deployed_commit: json.deployed_commit ?? null,
        prompt_version: json.prompt_version ?? null,
        wall_ms: Date.now() - started,
        prediction_sha256: predictionRowHash(row) });
      console.log(`groq ${fixture.id}: ${json.material || 'unknown'} (${json.latency_ms}ms, cap ${json.daily_cap?.used ?? '?'}/${json.daily_cap?.limit ?? 40}, recorded ${kept.length + callsMade}/${fixtures.length})`);
    }
  } finally {
    closeSync(fd);
    // Anchor for tail-truncation detection: record attempts +
    // head_hash in eval/RESULTS.md with the run.
    console.log(JSON.stringify(attemptLog.summary()));
    attemptLog.close();
    // Run manifest: links predictions + attempt-log head_hash
    // anchor + fixtures, so tail truncation is detectable
    // against a committed file.
    const manifest = writeRunManifest({
      manifestPath: `${opts.out}.manifest.json`,
      predictionsPath: opts.out,
      attemptLogPath: opts.attemptLog || `${opts.out}.attempts.jsonl`,
      fixturesPath: opts.fixturesPath,
      provider: 'groq',
    });
    console.log(JSON.stringify({ manifest: `${opts.out}.manifest.json`,
      head_hash: manifest.attempt_log.head_hash }));
  }

  const recordedNow = partitionExisting(loadJsonl(opts.out)).kept.length;
  console.log(`recorded ${recordedNow}/${fixtures.length} in ${opts.out} (${callsMade} calls this run)`);
  if (recordedNow > 0) score(opts.out, opts.fixturesPath);
  if (stopped) {
    console.error(stopped);
    process.exit(1);
  }
  if (recordedNow >= fixtures.length) {
    console.log('Groq 300 complete. Record date, n=300, per-class P/R/F1, latency and model in eval/RESULTS.md; restore BENCHMARK_DAILY_CAP to 40 (remove the env) if it was raised.');
  } else {
    console.log('Partial run kept. Re-run the same command to resume; recorded fixtures are skipped.');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
