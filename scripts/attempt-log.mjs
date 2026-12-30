// Immutable provider attempt log for benchmark runners.
//
// Why: prediction files are resumable working files — error
// rows are dropped and retried on resume, 401/429 stops record
// nothing, and a 503-then-success looks identical to a clean
// first-try success. Provider failure rate, retry count, cap
// stops and total quota spend therefore cannot be reconstructed
// from the final predictions file, and "0 provider failures in
// file" has repeatedly needed a footnote. This log is the
// append-only record of EVERY attempt, kept beside the
// predictions file as `<out>.attempts.jsonl`.
//
// Immutability design (tamper-evident, not tamper-proof):
// - Append-only: opened O_APPEND, each entry written once and
//   fsynced; runners never rewrite, truncate or drop entries,
//   including on resume (resume continues the chain).
// - Hash chain: entry_hash = SHA-256 of the canonical JSON of
//   the entry without entry_hash, which includes prev_hash
//   (the previous entry's hash; genesis is 64 zeros) and a
//   strictly increasing seq. Editing, reordering, inserting or
//   deleting any entry breaks every later hash.
// - Truncation of the tail is only detectable against an
//   external anchor: runners print {attempts, head_hash} at
//   exit; record that pair in eval/RESULTS.md / the run
//   manifest. verifyAttemptLog() checks the chain; comparing
//   its head_hash with the recorded anchor checks the tail.
// - No secrets, no images, no raw provider bodies: fixture id,
//   provider/model, status, outcome class, latency, cap
//   counters, and a SHA-256 of the prediction row written
//   (null when no row was written) are enough to audit spend
//   and failures without leaking anything.
//
// Canonical JSON: recursively key-sorted, no whitespace, UTF-8.
// The Python connector runner (custom.ecovate benchmark.py)
// implements the identical canonicalisation and chain, so logs
// from either runner verify with scripts/verify-attempt-log.mjs.
// Numeric fields are integers only (latency rounded), so JS and
// Python serialise them identically.
import {
  appendFileSync, closeSync, existsSync, fsyncSync,
  mkdirSync, openSync, readFileSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname } from "node:path";

export const ATTEMPT_LOG_SCHEMA = "ecovate-provider-attempt/v1";
export const GENESIS_HASH = "0".repeat(64);

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

export const sha256Hex = (text) =>
  createHash("sha256").update(text, "utf8").digest("hex");

export function entryHash(entryWithoutHash) {
  return sha256Hex(canonicalJson(entryWithoutHash));
}

export function readAttemptLog(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((l) => l.trim())
    .map((l, i) => {
      try { return JSON.parse(l); } catch {
        throw new Error(`${path}:${i + 1} is not valid JSON`);
      }
    });
}

/** Verify seq, prev_hash linkage and every entry_hash. Pure. */
export function verifyAttemptEntries(entries) {
  const problems = [];
  let prev = GENESIS_HASH;
  entries.forEach((e, i) => {
    if (e.schema !== ATTEMPT_LOG_SCHEMA) {
      problems.push(`entry ${i + 1}: schema ${JSON.stringify(e.schema)}`);
    }
    if (e.seq !== i + 1) problems.push(`entry ${i + 1}: seq ${e.seq}, expected ${i + 1}`);
    if (e.prev_hash !== prev) {
      problems.push(`entry ${i + 1}: prev_hash does not match previous entry_hash (edit/reorder/delete?)`);
    }
    const { entry_hash, ...rest } = e;
    if (entry_hash !== entryHash(rest)) {
      problems.push(`entry ${i + 1}: entry_hash mismatch (entry was edited)`);
    }
    prev = entry_hash;
  });
  return {
    ok: problems.length === 0,
    attempts: entries.length,
    head_hash: entries.length ? entries[entries.length - 1].entry_hash : GENESIS_HASH,
    problems,
  };
}

export function verifyAttemptLog(path) {
  return verifyAttemptEntries(readAttemptLog(path));
}

/**
 * Open (or resume) the attempt log at `path`. Existing entries
 * are verified before appending — a broken chain refuses to
 * extend, so tampering cannot be papered over by a later run.
 * Returns {runId, append(fields), close(), summary()}.
 *
 * append fields: fixture_id, provider, model (or null),
 * attempt_for_fixture (1-based), http_status (or null),
 * outcome: success | provider_error | cap_429 | auth_401 |
 * network_error | skipped_unreadable, latency_ms (int or null),
 * cap_used / cap_limit (int or null), error_class (short
 * sanitised string or null), prediction_sha256 (or null).
 */
export function openAttemptLog(path, { runId = randomUUID() } = {}) {
  const existing = readAttemptLog(path);
  const check = verifyAttemptEntries(existing);
  if (!check.ok) {
    throw new Error(
      `attempt log ${path} fails verification, refusing to append: ${check.problems.join("; ")}`);
  }
  mkdirSync(dirname(path) || ".", { recursive: true });
  const fd = openSync(path, "a");
  let seq = existing.length;
  let prev = check.head_hash;
  const counts = new Map();
  for (const e of existing) {
    if (e.fixture_id) counts.set(e.fixture_id, (counts.get(e.fixture_id) ?? 0) + 1);
  }
  let closed = false;
  return {
    runId,
    path,
    /** Attempts already logged for a fixture (across resumes). */
    countFor(fixtureId) { return counts.get(fixtureId) ?? 0; },
    append(fields) {
      if (closed) throw new Error("attempt log already closed");
      const entry = {
        schema: ATTEMPT_LOG_SCHEMA,
        seq: seq + 1,
        run_id: runId,
        ts: new Date().toISOString(),
        fixture_id: fields.fixture_id ?? null,
        provider: fields.provider ?? null,
        model: fields.model ?? null,
        attempt_for_fixture: fields.attempt_for_fixture ?? 1,
        http_status: fields.http_status ?? null,
        outcome: fields.outcome,
        latency_ms: fields.latency_ms == null
          ? null : Math.round(fields.latency_ms),
        cap_used: fields.cap_used ?? null,
        cap_limit: fields.cap_limit ?? null,
        error_class: fields.error_class
          ? String(fields.error_class).slice(0, 120) : null,
        prediction_sha256: fields.prediction_sha256 ?? null,
        prev_hash: prev,
      };
      entry.entry_hash = entryHash(entry);
      appendFileSync(fd, `${JSON.stringify(entry)}\n`);
      fsyncSync(fd);
      seq += 1;
      prev = entry.entry_hash;
      if (entry.fixture_id) {
        counts.set(entry.fixture_id, (counts.get(entry.fixture_id) ?? 0) + 1);
      }
      return entry;
    },
    summary() {
      return { attempt_log: path, attempts: seq, head_hash: prev, run_id: runId };
    },
    close() {
      if (!closed) { closeSync(fd); closed = true; }
    },
  };
}

/** SHA-256 of a prediction row as written (canonical JSON). */
export const predictionRowHash = (row) => sha256Hex(canonicalJson(row));
