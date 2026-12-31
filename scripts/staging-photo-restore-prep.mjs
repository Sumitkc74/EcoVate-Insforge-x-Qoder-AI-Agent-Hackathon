#!/usr/bin/env node
/**
 * Staging photo-restore PREP: turn the encrypted photos backup
 * (+ optionally its decrypted ZIP, the row-restore plan, and a
 * listing of what is already in the staging bucket) into an
 * exact, batched, owner-run upload plan for staging.
 *
 * Nothing is uploaded, ever — no --apply/--upload, no network,
 * no env, no secrets, and the age private key is never asked
 * for or handled. Decrypting and uploading stay owner steps
 * (docs/backup-restore.md); this script only makes them
 * checkable before and after.
 *
 *   # Encrypted only (before decrypting): records size+SHA-256,
 *   # emits the owner checklist, exits 2 (blocked on decrypt).
 *   node scripts/staging-photo-restore-prep.mjs \
 *     --encrypted ecovate-photos-2026-12-26.zip.age \
 *     --target staging --out staging-photo-plan.json
 *
 *   # After decrypting locally: full verified batch plan.
 *   node scripts/staging-photo-restore-prep.mjs \
 *     --encrypted ecovate-photos-2026-12-26.zip.age \
 *     --decrypted ecovate-photos.zip \
 *     --plan restore-plan.json \
 *     --existing staging-bucket-listing.json \
 *     --target staging --out staging-photo-plan.json
 *
 * --existing is a local JSON listing of the staging bucket:
 * an array (or {files|objects:[...]}) of {key|name, bytes?,
 * sha256?}. Objects already present with identical size (and
 * hash, when given) become skip-identical; present-but-different
 * is a CONFLICT that blocks the plan (never overwrite silently —
 * a different object under a restored key means staging data or
 * a mismatched backup pair); absent objects form the batches.
 *
 * A decrypted ZIP without --plan is blocked, not ready: the
 * row-key cross-check never ran, so missing=0 would be unchecked.
 *
 * Target guard: --target must name staging/scratch (or the known
 * staging project ref/host/URL); production hosts/refs and
 * anything prod-looking are refused. This is a label guard
 * for a manual step, not proof of where the owner uploads —
 * the checklist still says confirm the project ref out loud.
 *
 * Stdout is counts only (keys embed user ids). The --out plan
 * contains keys + hashes: keep it local, never commit it.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUCKET, isAgeEncrypted, parseZip, sha256Hex, verifyPhotoZip,
} from './backup-photos-restore.mjs';

export const STAGING_REF = 'ppdtwqmpnrvstnksmdkb';
const PROD_MARKERS = [
  'bbjyzqowxnanwpplxogl', // production Supabase ref
  'ecovate.sumitkc74.com.np', // production app host
];
export const DEFAULT_BATCH_SIZE = 25;

/** Refuse prod-looking targets; require an explicit staging label. */
export function checkTarget(target) {
  if (!target || typeof target !== 'string') {
    return 'missing --target (name the staging/scratch target explicitly)';
  }
  const t = target.trim().toLowerCase();
  if (PROD_MARKERS.some((m) => t.includes(m)) || /\bprod(uction)?\b/.test(t)) {
    return `target ${JSON.stringify(target)} looks like production — refused`;
  }
  // The known staging project by ref, host, or URL — the forms an
  // owner naturally pastes from the dashboard. Exact match only:
  // a lookalike host embedding the ref is not accepted on this rule.
  const stagingForms = [
    STAGING_REF,
    `${STAGING_REF}.supabase.co`,
    `https://${STAGING_REF}.supabase.co`,
    `https://${STAGING_REF}.supabase.co/`,
  ];
  if (!stagingForms.includes(t) &&
      !t.includes('staging') && !t.includes('scratch')) {
    return `target ${JSON.stringify(target)} does not name staging/scratch — refused`;
  }
  return null;
}

/**
 * Classify verified ZIP files against an existing-bucket
 * listing. Pure. Returns {toUpload, skipIdentical, conflicts}
 * where conflicts carry {key, reason} and block the plan.
 */
export function classifyExisting(files, existing) {
  const byKey = new Map();
  for (const entry of existing ?? []) {
    const key = entry?.key ?? entry?.name;
    if (typeof key === 'string' && key) byKey.set(key, entry);
  }
  const toUpload = [];
  const skipIdentical = [];
  const conflicts = [];
  for (const file of files) {
    const present = byKey.get(file.key);
    if (!present) { toUpload.push(file); continue; }
    const bytes = present.bytes ?? present.size;
    if (typeof present.sha256 === 'string' && present.sha256) {
      if (present.sha256.toLowerCase() === file.sha256) skipIdentical.push(file);
      else conflicts.push({ key: file.key, reason: 'present in staging bucket with a different SHA-256' });
    } else if (Number.isInteger(bytes)) {
      if (bytes === file.bytes) skipIdentical.push(file);
      else conflicts.push({ key: file.key, reason: `present in staging bucket with different size (${bytes} != ${file.bytes} bytes)` });
    } else {
      // Present but unverifiable: never assume identical.
      conflicts.push({ key: file.key, reason: 'present in staging bucket but listing has no size/hash to prove it identical' });
    }
  }
  return { toUpload, skipIdentical, conflicts };
}

/** Deterministic batches (manifest order) with a batch checksum. */
export function batchFiles(files, batchSize = DEFAULT_BATCH_SIZE) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
    throw new Error('batch size must be an integer 1-500');
  }
  const batches = [];
  for (let i = 0; i < files.length; i += batchSize) {
    const slice = files.slice(i, i + batchSize);
    batches.push({
      batch: batches.length + 1,
      count: slice.length,
      total_bytes: slice.reduce((n, f) => n + f.bytes, 0),
      // Lets the owner tick off a batch and later prove which
      // exact set was uploaded, without printing keys.
      batch_sha256: createHash('sha256')
        .update(slice.map((f) => `${f.key}\0${f.sha256}`).join('\n'))
        .digest('hex'),
      files: slice,
    });
  }
  return batches;
}

export function parseExisting(text) {
  const data = JSON.parse(text);
  const rows = Array.isArray(data) ? data : data?.files ?? data?.objects;
  if (!Array.isArray(rows)) {
    throw new Error('--existing must be a JSON array or {files|objects:[...]}');
  }
  return rows;
}

const OWNER_CHECKLIST = [
  'Confirm the staging project ref out loud in the Supabase dashboard before uploading anything; never upload to production.',
  'Bucket user-uploads must exist and be PRIVATE; do not make it public to make an upload work.',
  'Rows first: restored rows (or the row-restore plan) must be in staging before photos, so keys can be cross-checked.',
  'Do not run maintenance/orphan sweep --apply until photo restore + relink are verified (it could delete restored files).',
  'Upload each batch under exact keys, content type by extension, NO upsert/overwrite: an existing different object is a stop, not a replace.',
  'After each batch, tick off its batch_sha256; a resumed run re-runs this prep with a fresh --existing listing instead of re-uploading blind.',
];

const POST_VERIFY = [
  'Bucket object count equals skip-identical + uploaded (plus any pre-existing staging objects not in the plan — account for them by name).',
  'One scan photo, one verification photo, and one avatar open through the staging app signed in as their owner.',
  'The same photo URL returns 404 for a second account and for an anonymous request (tests/cross-account-isolation.mjs --live).',
  'History/dashboard show the restored scans/projects and leaderboard matches the row-restore plan recompute.',
  'Delete the decrypted ZIP and this plan file (keys embed user ids); keep only the .age backup.',
];

export function buildPrepPlan({
  target, encrypted, decrypted = null, expectedKeys = null,
  planExportedAt = null, existing = null,
  batchSize = DEFAULT_BATCH_SIZE,
}) {
  const targetError = checkTarget(target);
  if (targetError) return { ok: false, status: 'refused', errors: [targetError] };

  const plan = {
    kind: 'ecovate-staging-photo-restore-prep',
    target, bucket: BUCKET,
    encrypted: encrypted
      ? { file: encrypted.file, bytes: encrypted.bytes, sha256: encrypted.sha256 }
      : null,
    owner_checklist: OWNER_CHECKLIST,
    post_verify: POST_VERIFY,
    note: 'Prep only: nothing uploaded, no secrets handled. Plan contains storage keys (user ids) when decrypted — keep local, never commit.',
  };

  if (!decrypted) {
    // Encrypted-only: honest blocked state, exact owner steps.
    return {
      ...plan, ok: false, status: 'blocked-on-owner-decrypt',
      errors: [],
      owner_steps: [
        'On your own machine, decrypt with your age private key (never paste it anywhere):',
        '  age -d -i C:\\Users\\Acer\\ecovate-age-key.txt -o ecovate-photos.zip <the .zip.age file>',
        'Re-run this script with --decrypted ecovate-photos.zip (plus --plan restore-plan.json from backup-restore-isolated.mjs, and --existing if staging bucket already holds objects).',
        'Only a plan with status ready-to-upload may be uploaded from, batch by batch.',
      ],
    };
  }

  const result = verifyPhotoZip(decrypted.entries, expectedKeys);
  const warnings = [...result.warnings];
  const errors = [...result.errors];
  if (!expectedKeys) {
    // Without the row plan the missing-key cross-check never ran,
    // so missing=0 would mean "unchecked", not "all present".
    // Never call that ready-to-upload (docs/backup-restore.md:
    // only a ready plan may be uploaded from).
    errors.push(
      'no row plan (--plan restore-plan.json from ' +
      'backup-restore-isolated.mjs): photo keys the restored ' +
      'rows need were not cross-checked, so this plan is not ' +
      'ready to upload from');
  }
  // Pair seam: JSON rows and photos ZIP should be one backup run.
  const manifestAt = result.manifest?.exported_at ?? null;
  if (planExportedAt && manifestAt &&
      Math.abs(Date.parse(planExportedAt) - Date.parse(manifestAt)) > 24 * 3600e3) {
    warnings.push(
      `row plan exported_at ${planExportedAt} and photos manifest ${manifestAt} ` +
      'differ by over a day — mismatched backup pair? Expect missing/extra photos.');
  }
  if (encrypted?.file && manifestAt) {
    const dateInName = encrypted.file.match(/(\d{4}-\d{2}-\d{2})/)?.[1];
    if (dateInName && !manifestAt.startsWith(dateInName)) {
      warnings.push(
        `encrypted filename date ${dateInName} != manifest exported_at ${manifestAt} — confirm this is the intended backup pair.`);
    }
  }

  const classified = existing
    ? classifyExisting(result.files, existing)
    : { toUpload: result.files, skipIdentical: [], conflicts: [] };
  for (const c of classified.conflicts) {
    errors.push(`conflict: ${c.key} — ${c.reason}; resolve by hand, do not overwrite`);
  }
  const batches = batchFiles(classified.toUpload, batchSize);
  const ok = errors.length === 0;
  return {
    ...plan,
    ok,
    status: ok ? 'ready-to-upload' : 'blocked-verification-failed',
    errors, warnings,
    manifest_exported_at: manifestAt,
    counts: {
      photos_in_zip: result.files.length,
      rows_need_keys: expectedKeys ? new Set(expectedKeys).size : null,
      missing_keys: result.missing.length,
      extra_orphan_files: result.extra.length,
      skip_identical: classified.skipIdentical.length,
      conflicts: classified.conflicts.length,
      to_upload: classified.toUpload.length,
      batches: batches.length,
    },
    missing: result.missing,
    extra: result.extra,
    skip_identical: classified.skipIdentical.map((f) => f.key),
    conflicts: classified.conflicts,
    batches,
  };
}

export function parseArgs(argv) {
  const out = {
    encrypted: null, decrypted: null, plan: null, existing: null,
    target: null, out: null, batchSize: DEFAULT_BATCH_SIZE,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--encrypted') out.encrypted = argv[++i] ?? null;
    else if (a === '--decrypted') out.decrypted = argv[++i] ?? null;
    else if (a === '--plan') out.plan = argv[++i] ?? null;
    else if (a === '--existing') out.existing = argv[++i] ?? null;
    else if (a === '--target') out.target = argv[++i] ?? null;
    else if (a === '--out') out.out = argv[++i] ?? null;
    else if (a === '--batch-size') out.batchSize = Number(argv[++i]);
    else if (a === '--apply' || a === '--upload') {
      return { error: `${a} does not exist: photo restore upload is an owner step into staging (docs/backup-restore.md)` };
    } else return { error: `unknown argument: ${a}` };
  }
  if (!out.encrypted && !out.decrypted) {
    return { error: 'usage: node scripts/staging-photo-restore-prep.mjs --encrypted <photos.zip.age> [--decrypted <photos.zip>] [--plan restore-plan.json] [--existing listing.json] --target staging [--out plan.json] [--batch-size 25]' };
  }
  if (!Number.isInteger(out.batchSize) || out.batchSize < 1 || out.batchSize > 500) {
    return { error: '--batch-size must be an integer 1-500' };
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) { console.error(`FAIL ${args.error}`); return 2; }

  let encrypted = null;
  if (args.encrypted) {
    const buf = readFileSync(args.encrypted);
    if (!isAgeEncrypted(buf)) {
      console.error('FAIL --encrypted file is not age-encrypted; pass the .zip.age backup (or use --decrypted for a plain ZIP)');
      return 2;
    }
    encrypted = {
      file: path.basename(args.encrypted),
      bytes: buf.length, sha256: sha256Hex(buf),
    };
    console.log(`encrypted: ${encrypted.file} (${encrypted.bytes} bytes) sha256=${encrypted.sha256}`);
  }
  let decrypted = null;
  if (args.decrypted) {
    const buf = readFileSync(args.decrypted);
    if (isAgeEncrypted(buf)) {
      console.error('FAIL --decrypted file is still age-encrypted; decrypt it locally first (this script never handles the private key)');
      return 2;
    }
    try {
      decrypted = { entries: parseZip(buf) };
    } catch (err) {
      console.error(`FAIL decrypted ZIP does not parse: ${err.message}`);
      return 1;
    }
  }
  let expectedKeys = null;
  let planExportedAt = null;
  if (args.plan) {
    const rowPlan = JSON.parse(readFileSync(args.plan, 'utf8'));
    expectedKeys = rowPlan.photo_storage_keys ?? null;
    planExportedAt = rowPlan.exported_at ?? null;
    if (!expectedKeys) {
      console.error('FAIL --plan file has no photo_storage_keys list');
      return 2;
    }
  }
  const existing = args.existing
    ? parseExisting(readFileSync(args.existing, 'utf8')) : null;

  const plan = buildPrepPlan({
    target: args.target, encrypted, decrypted,
    expectedKeys, planExportedAt, existing, batchSize: args.batchSize,
  });
  console.log(`target: ${args.target ?? '(missing)'}  status: ${plan.status}`);
  if (plan.counts) {
    console.log(`photos: ${plan.counts.photos_in_zip} in ZIP, ` +
      `${plan.counts.to_upload} to upload in ${plan.counts.batches} batch(es), ` +
      `${plan.counts.skip_identical} already identical, ` +
      `${plan.counts.conflicts} conflict(s), missing=${plan.counts.missing_keys}, ` +
      `extra/orphan=${plan.counts.extra_orphan_files}`);
    for (const b of plan.batches ?? []) {
      console.log(`  batch ${b.batch}: ${b.count} file(s), ${b.total_bytes} bytes, batch_sha256=${b.batch_sha256.slice(0, 16)}…`);
    }
  }
  for (const step of plan.owner_steps ?? []) console.log(step);
  for (const w of plan.warnings ?? []) console.log(`warning: ${w}`);
  for (const e of plan.errors ?? []) console.error(`FAIL ${e}`);
  if (args.out) {
    writeFileSync(args.out, `${JSON.stringify(plan, null, 2)}\n`);
    console.log(`plan written: ${args.out} (contains keys when decrypted — keep local)`);
  }
  console.log('nothing uploaded; no secrets read.');
  if (plan.status === 'ready-to-upload') return 0;
  if (plan.status === 'blocked-on-owner-decrypt') return 2;
  return 1;
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(main());
