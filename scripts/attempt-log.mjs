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
// Run isolation (review 2026-12-30): opening a log takes an
// exclusive lockfile (<path>.lock, O_EXCL) so two benchmark
// processes cannot interleave appends and corrupt the chain.
// The holder heartbeats the lock (a 300-image run at 7s pace
// outlives any fixed stale window) and release/append verify
// lock ownership by token, so an active run is never taken
// over; only a lock whose heartbeat stopped AND whose pid is
// gone may be taken over. Each entry carries deployed_commit +
// prompt_version when the route reports them, so attempts are
// never pooled across versions unattributed. Runners write a
// run manifest (<out>.manifest.json) at exit linking the
// predictions file hash, this log's head_hash (the external
// truncation anchor), fixtures hash and result artifact.
//
// Canonical JSON: recursively key-sorted, no whitespace, UTF-8.
// The Python connector runner (custom.ecovate benchmark.py)
// implements the identical canonicalisation and chain, so logs
// from either runner verify with scripts/verify-attempt-log.mjs.
// Numeric fields are integers only (latency rounded), so JS and
// Python serialise them identically.
import {
  appendFileSync, closeSync, existsSync, fsyncSync,
  mkdirSync, openSync, readFileSync, renameSync, statSync,
  unlinkSync, writeFileSync,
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

export function verifyAttemptLog(path, { anchorHeadHash = null, anchorAttempts = null } = {}) {
  const result = verifyAttemptEntries(readAttemptLog(path));
  if (anchorHeadHash !== null && result.head_hash !== anchorHeadHash) {
    result.ok = false;
    result.problems.push(
      `head_hash ${result.head_hash} != anchor ${anchorHeadHash} (tail truncated or extended since the anchor was recorded)`);
  }
  if (anchorAttempts !== null && result.attempts !== anchorAttempts) {
    result.ok = false;
    result.problems.push(
      `attempts ${result.attempts} != anchor ${anchorAttempts}`);
  }
  return result;
}

export const fileSha256 = (path) =>
  existsSync(path)
    ? createHash("sha256").update(readFileSync(path)).digest("hex")
    : null;

/**
 * Write the run manifest linking every artifact of a benchmark
 * run: predictions file, attempt log (with head_hash anchor),
 * fixtures, and the scored result artifact when given. Written
 * atomically (tmp + rename) and safe to commit — hashes and
 * counts only, no rows. Overwritten on each resume so the
 * anchor always describes the latest state.
 */
export function writeRunManifest({
  manifestPath, predictionsPath, attemptLogPath, fixturesPath = null,
  resultPath = null, provider = null, deployedCommit = null,
  promptVersions = [], summary = null,
}) {
  const attempts = attemptLogPath ? verifyAttemptLog(attemptLogPath) : null;
  // Attribution is derived from the attempt log itself, not
  // only from what the caller remembers: historical attempts
  // with no commit/prompt stay visibly unattributed instead
  // of being silently pooled under the latest deployment.
  const entries = attemptLogPath ? readAttemptLog(attemptLogPath) : [];
  const deployedCommits = [...new Set(
    entries.map((e) => e.deployed_commit).filter(Boolean))];
  const loggedPromptVersions = [...new Set(
    entries.map((e) => e.prompt_version).filter(Boolean))];
  const manifest = {
    schema: "ecovate-benchmark-run-manifest/v1",
    generated_at: new Date().toISOString(),
    provider,
    deployed_commit: deployedCommit
      ?? (deployedCommits.length === 1
        && entries.every((e) => e.deployed_commit) ? deployedCommits[0] : null),
    deployed_commits: deployedCommits,
    prompt_versions: [...new Set([
      ...promptVersions.filter(Boolean), ...loggedPromptVersions])],
    attribution: {
      attempts: entries.length,
      attempts_with_deployed_commit:
        entries.filter((e) => e.deployed_commit).length,
      attempts_with_prompt_version:
        entries.filter((e) => e.prompt_version).length,
      unattributed_attempts:
        entries.filter((e) => !e.deployed_commit || !e.prompt_version).length,
    },
    predictions: predictionsPath
      ? { path: predictionsPath, sha256: fileSha256(predictionsPath) } : null,
    fixtures: fixturesPath
      ? { path: fixturesPath, sha256: fileSha256(fixturesPath) } : null,
    attempt_log: attemptLogPath ? {
      path: attemptLogPath,
      sha256: fileSha256(attemptLogPath),
      attempts: attempts?.attempts ?? null,
      head_hash: attempts?.head_hash ?? null,
      chain_ok: attempts?.ok ?? null,
    } : null,
    result: resultPath
      ? { path: resultPath, sha256: fileSha256(resultPath) } : null,
    run: summary,
  };
  mkdirSync(dirname(manifestPath) || ".", { recursive: true });
  const tmp = `${manifestPath}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(tmp, manifestPath);
  return manifest;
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
export function openAttemptLog(path, {
  runId = randomUUID(), lock = true, staleLockMs = 30 * 60 * 1000,
  heartbeatMs = 60 * 1000,
} = {}) {
  mkdirSync(dirname(path) || ".", { recursive: true });
  const lockPath = `${path}.lock`;
  const lockToken = randomUUID();
  let lockHeld = false;
  let heartbeatTimer = null;
  const readLock = () => {
    try { return JSON.parse(readFileSync(lockPath, "utf8")); }
    catch { return null; }
  };
  const writeLock = () => {
    const tmp = `${lockPath}.tmp-${process.pid}-${lockToken}`;
    writeFileSync(tmp, JSON.stringify({
      pid: process.pid, run_id: runId, token: lockToken,
      ts: new Date().toISOString(),
      heartbeat_ts: new Date().toISOString(),
    }));
    renameSync(tmp, lockPath);
  };
  const heartbeat = () => {
    if (!lockHeld) return false;
    const holder = readLock();
    if (!holder || holder.token !== lockToken) {
      lockHeld = false;
      return false;
    }
    writeLock();
    return true;
  };
  if (lock) {
    for (let attempt = 0; attempt < 3 && !lockHeld; attempt += 1) {
      try {
        const lockFd = openSync(lockPath, "wx");
        writeFileSync(lockFd, JSON.stringify({
          pid: process.pid, run_id: runId, token: lockToken,
          ts: new Date().toISOString(),
          heartbeat_ts: new Date().toISOString(),
        }));
        closeSync(lockFd);
        lockHeld = true;
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
        const holder = readLock();
        const heartbeatAgeMs = holder?.heartbeat_ts
          ? Date.now() - Date.parse(holder.heartbeat_ts)
          : Date.now() - statSync(lockPath).mtimeMs;
        let pidAlive = false;
        if (holder?.pid) {
          try { process.kill(holder.pid, 0); pidAlive = true; }
          catch (e) { pidAlive = e.code === "EPERM"; }
        }
        if (heartbeatAgeMs <= staleLockMs || pidAlive) {
          throw new Error(
            `attempt log ${path} is locked by another benchmark process (${JSON.stringify(holder).slice(0, 200)}); refusing to append concurrently`);
        }
        unlinkSync(lockPath); // heartbeat stopped, pid gone: crashed runner
      }
    }
    if (!lockHeld) throw new Error(`attempt log ${path}: could not acquire lock`);
    if (heartbeatMs > 0) {
      heartbeatTimer = setInterval(heartbeat, heartbeatMs);
      heartbeatTimer.unref?.();
    }
  }
  const releaseLock = () => {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (lockHeld) {
      // Only remove our own lock: a taken-over lock belongs to
      // the new holder and must survive our close.
      if (readLock()?.token === lockToken) {
        try { unlinkSync(lockPath); } catch { /* already gone */ }
      }
      lockHeld = false;
    }
  };
  let existing;
  try {
    existing = readAttemptLog(path);
  } catch (err) { releaseLock(); throw err; }
  const check = verifyAttemptEntries(existing);
  if (!check.ok) {
    releaseLock();
    throw new Error(
      `attempt log ${path} fails verification, refusing to append: ${check.problems.join("; ")}`);
  }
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
    heartbeat,
    append(fields) {
      if (closed) throw new Error("attempt log already closed");
      if (lock && !heartbeat()) {
        throw new Error(`attempt log ${path}: lock ownership lost; refusing to append`);
      }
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
        deployed_commit: fields.deployed_commit ?? null,
        prompt_version: fields.prompt_version ?? null,
        image_bytes: fields.image_bytes ?? null,
        wall_ms: fields.wall_ms == null ? null : Math.round(fields.wall_ms),
        claim_ms: fields.claim_ms == null ? null : Math.round(fields.claim_ms),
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
      if (!closed) { closeSync(fd); closed = true; releaseLock(); }
    },
  };
}

/** SHA-256 of a prediction row as written (canonical JSON). */
export const predictionRowHash = (row) => sha256Hex(canonicalJson(row));
