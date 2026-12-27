#!/usr/bin/env node
/**
 * Sidecar run-record for a benchmark predictions file
 * (docs/benchmark-reproducibility.md, "Deployed commit").
 *
 *   node scripts/eval-run-record.mjs \
 *     --predictions eval/predictions-gemini-heldout.jsonl \
 *     --fixtures eval/fixtures-trashnet-heldout.jsonl \
 *     --provider gemini --model gemini-3.5-flash-lite \
 *     --deployed-commit <40-hex | null> \
 *     [--date YYYY-MM-DD] [--cap-limit N] [--cap-used N] \
 *     [--note "..."] [--force]
 *
 * Writes <predictions>.run.json beside the predictions file
 * (e.g. predictions-gemini-heldout.jsonl.run.json): SHA-256,
 * byte size and row counts for both files, provider/model,
 * cap limit/used (null when not supplied), run date, and the
 * deployed commit. The commit is operator-supplied and never
 * guessed: pass the 40-hex SHA of the deployed app, or the
 * explicit word `null` when it was not recorded at run time
 * (past runs — never backfill by inference). Refuses to
 * overwrite an existing record without --force. No network,
 * no AI calls. The record contains no prediction/fixture rows,
 * so unlike the .jsonl files it is safe to commit.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 40-hex SHA (normalised lowercase) or explicit null; else throw. */
export function parseDeployedCommit(raw) {
  if (raw === 'null') return null;
  if (typeof raw === 'string' && /^[0-9a-fA-F]{40}$/.test(raw)) return raw.toLowerCase();
  throw new Error('--deployed-commit must be a 40-hex SHA or the explicit word null (never guessed)');
}

/** Non-negative integer or null when omitted / "null"; else throw. */
export function parseCap(raw, flag) {
  if (raw === undefined || raw === 'null') return null;
  if (!/^\d+$/.test(raw)) throw new Error(`${flag} must be a non-negative integer or null`);
  return Number(raw);
}

/** Prompt version string, or explicit null for past runs; else throw. */
export function parsePromptVersion(raw) {
  if (raw === 'null') return null;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  throw new Error('--prompt-version must be a non-empty version string or the explicit word null (never invented)');
}

/** YYYY-MM-DD, optionally a same-month range suffix (2026-12-24/25). */
export function parseRunDate(raw) {
  if (raw === undefined) return new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}(\/\d{2})?$/.test(raw)) {
    throw new Error('--date must be YYYY-MM-DD (or YYYY-MM-DD/DD for a run spanning two days)');
  }
  return raw;
}

export function describeJsonl(filePath, displayPath = filePath) {
  const buf = readFileSync(filePath);
  const lines = buf.toString('utf8').split('\n').filter((l) => l.trim() !== '');
  const rows = [];
  let unparseable = 0;
  for (const line of lines) {
    try { rows.push(JSON.parse(line)); } catch { unparseable += 1; }
  }
  const ids = rows.map((r) => r.id).filter((v) => typeof v === 'string');
  const providerModel = {};
  for (const r of rows) {
    if (r.provider || r.model) {
      const k = `${r.provider ?? '(none)'}/${r.model ?? '(none)'}`;
      providerModel[k] = (providerModel[k] ?? 0) + 1;
    }
  }
  const entry = {
    path: displayPath,
    sha256: createHash('sha256').update(buf).digest('hex'),
    bytes: buf.length,
    rows: rows.length,
    unparseable_rows: unparseable,
    unique_ids: new Set(ids).size,
    error_rows: rows.filter((r) => r.error).length,
  };
  if (Object.keys(providerModel).length) {
    entry.provider_model_counts = Object.fromEntries(
      Object.entries(providerModel).sort(([a], [b]) => a.localeCompare(b)));
  }
  return entry;
}

export function buildRunRecord(opts) {
  const deployedCommit = parseDeployedCommit(opts.deployedCommit);
  const record = {
    schema: 'ecovate-eval-run-record/v1',
    run_date: parseRunDate(opts.date),
    record_generated_at: new Date().toISOString(),
    provider: opts.provider,
    model: opts.model,
    prompt_version: parsePromptVersion(opts.promptVersion),
    deployed_commit: deployedCommit,
    cap: {
      limit: parseCap(opts.capLimit, '--cap-limit'),
      used: parseCap(opts.capUsed, '--cap-used'),
    },
    fixtures: describeJsonl(opts.fixtures),
    predictions: describeJsonl(opts.predictions),
  };
  if (record.prompt_version === null) {
    record.prompt_version_note =
      'Not recorded at run time; null by design — identify the prompt by ' +
      'file/label only, do not invent a version after the fact.';
  }
  if (deployedCommit === null) {
    record.deployed_commit_note =
      'Not recorded at run time; null by design — do not backfill by inference ' +
      '(docs/benchmark-reproducibility.md).';
  }
  if (opts.note) record.note = opts.note;
  return record;
}

function parseArgs(argv) {
  const opts = {};
  const valueFlags = {
    '--predictions': 'predictions', '--fixtures': 'fixtures',
    '--provider': 'provider', '--model': 'model',
    '--deployed-commit': 'deployedCommit', '--prompt-version': 'promptVersion', '--date': 'date',
    '--cap-limit': 'capLimit', '--cap-used': 'capUsed', '--note': 'note',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--force') { opts.force = true; continue; }
    if (a === '--help' || a === '-h') { opts.help = true; continue; }
    if (!(a in valueFlags)) throw new Error(`unknown argument: ${a}`);
    if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
    opts[valueFlags[a]] = argv[i + 1];
    i += 1;
  }
  return opts;
}

function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(`FAIL - ${e.message}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log('usage: node scripts/eval-run-record.mjs --predictions <file.jsonl> --fixtures <file.jsonl> --provider <p> --model <m> --deployed-commit <40-hex|null> --prompt-version <version|null> [--date YYYY-MM-DD] [--cap-limit N] [--cap-used N] [--note "..."] [--force]');
    return;
  }
  for (const k of ['predictions', 'fixtures', 'provider', 'model', 'deployedCommit', 'promptVersion']) {
    if (!opts[k]) {
      console.error(`FAIL - --${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} is required (deployed commit / prompt version: real value or explicit null, never guessed)`);
      process.exit(2);
    }
  }
  for (const k of ['predictions', 'fixtures']) {
    if (!existsSync(opts[k])) {
      console.error(`FAIL - ${k} file not found: ${opts[k]}`);
      process.exit(1);
    }
  }
  const out = `${opts.predictions}.run.json`;
  if (existsSync(out) && !opts.force) {
    console.error(`FAIL - ${out} already exists; refusing to overwrite without --force`);
    process.exit(1);
  }
  let record;
  try { record = buildRunRecord(opts); } catch (e) {
    console.error(`FAIL - ${e.message}`);
    process.exit(2);
  }
  const tags = record.predictions.provider_model_counts ?? {};
  const expected = `${opts.provider}/${opts.model}`;
  const mismatched = Object.keys(tags).filter((k) => k !== expected);
  if (mismatched.length) {
    console.error(`warning: prediction rows carry provider/model tags other than ${expected}: ${mismatched.join(', ')} (counts recorded in the sidecar)`);
  }
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${out} (fixtures ${record.fixtures.rows} rows, predictions ${record.predictions.rows} rows, deployed_commit ${record.deployed_commit ?? 'null'})`);
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
