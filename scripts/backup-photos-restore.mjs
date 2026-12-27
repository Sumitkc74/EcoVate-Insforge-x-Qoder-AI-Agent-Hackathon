#!/usr/bin/env node
/**
 * Photo-backup restore dry run: verify a decrypted photos ZIP
 * and print the exact upload plan for a scratch/staging bucket.
 * Nothing is uploaded, ever — there is deliberately no --apply
 * (see docs/backup-restore.md: a real restore lands in a scratch
 * Supabase project first, by hand, after this plan checks out).
 *
 *   node scripts/backup-photos-restore.mjs ecovate-photos.zip
 *   node scripts/backup-photos-restore.mjs ecovate-photos.zip \
 *     --plan restore-plan.json --out photo-restore-plan.json
 *   node scripts/backup-photos-restore.mjs ecovate-photos.zip.age
 *
 * An age-encrypted file cannot be verified without the private
 * key, and this script never asks for or handles one: it reports
 * size + SHA-256 + that the manifest/counts/hashes inside are
 * unverifiable until the owner decrypts it locally, then exits 2.
 * Decrypt on your own machine (docs/backup-restore.md), then
 * re-run this on the decrypted ZIP.
 *
 * Checks on a decrypted ZIP (the format GET /api/backup/photos
 * writes: stored entries, manifest.json first, every other entry
 * name is the exact storage key in the private user-uploads
 * bucket):
 * - central directory parses; no duplicate or unsafe entry names
 *   (absolute, backslash, or `..` segments are refused);
 * - manifest.json present, bucket is user-uploads, its count and
 *   files list match the ZIP entries exactly (a mismatch means a
 *   truncated or edited archive — do not restore from it);
 * - every entry's CRC32 matches its bytes; SHA-256 per file is
 *   recorded in the --out plan;
 * - with --plan (from backup-restore-isolated.mjs), every
 *   photo_storage_keys entry the rows need exists in the ZIP.
 *   Extra ZIP files (orphans) are expected and only counted.
 *
 * Output is counts only by default (keys embed user ids);
 * --show-keys lists missing/extra keys, and the --out plan file
 * contains keys + hashes — keep it local, never commit it.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

export const BUCKET = 'user-uploads';
export const KNOWN_PREFIXES = ['scans', 'verifications', 'avatars'];
const CONTENT_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg',
  png: 'image/png', webp: 'image/webp',
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** True for an age-encrypted file (binary or armored header). */
export function isAgeEncrypted(buf) {
  const head = buf.subarray(0, 64).toString('latin1');
  return head.startsWith('age-encryption.org/v1') ||
    head.startsWith('-----BEGIN AGE ENCRYPTED FILE-----');
}

export function isSafeKey(key) {
  return typeof key === 'string' && key.length > 0 &&
    !key.startsWith('/') && !key.includes('\\') &&
    !key.split('/').some((seg) => seg === '..' || seg === '.' || seg === '');
}

export function contentTypeFor(key) {
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  return CONTENT_TYPES[ext] ?? null;
}

/**
 * Parse a ZIP buffer via its central directory. Returns
 * [{name, method, crc, size, data}] with data decompressed
 * (stored, or deflate for archives re-zipped by other tools).
 * Throws on any structural problem — a backup that does not
 * parse cleanly is not restored from, full stop.
 */
export function parseZip(buf) {
  // End of central directory: last 22+ bytes, comment allowed.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no end-of-central-directory record (truncated ZIP?)');
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) {
      throw new Error(`central directory corrupt at entry ${n}`);
    }
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const compressedSize = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const localAt = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    if (buf.readUInt32LE(localAt) !== 0x04034b50) {
      throw new Error(`local header corrupt for entry ${n}`);
    }
    const localNameLen = buf.readUInt16LE(localAt + 26);
    const localExtraLen = buf.readUInt16LE(localAt + 28);
    const dataAt = localAt + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataAt, dataAt + compressedSize);
    if (raw.length !== compressedSize) throw new Error(`entry ${n} truncated`);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw);
    else throw new Error(`entry ${n} uses unsupported compression method ${method}`);
    if (data.length !== size) throw new Error(`entry ${n} size mismatch`);
    entries.push({ name, method, crc, size, data });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * Verify decrypted ZIP entries against the manifest and,
 * optionally, the keys the restored rows need. Pure: returns
 * {ok, errors, warnings, manifest, files, missing, extra} where
 * files is the upload plan [{key, bytes, sha256, contentType,
 * bucket, prefix}] in manifest order.
 */
export function verifyPhotoZip(entries, expectedKeys = null) {
  const errors = [];
  const warnings = [];
  const names = entries.map((e) => e.name);
  if (new Set(names).size !== names.length) errors.push('duplicate entry names in ZIP');
  for (const name of names) {
    if (!isSafeKey(name)) errors.push(`unsafe entry name refused: ${JSON.stringify(name)}`);
  }
  for (const e of entries) {
    if (crc32(e.data) !== e.crc) errors.push(`CRC32 mismatch: ${e.name}`);
  }

  const manifestEntry = entries.find((e) => e.name === 'manifest.json');
  let manifest = null;
  if (!manifestEntry) {
    errors.push('manifest.json missing (not an EcoVate photos backup?)');
  } else {
    try { manifest = JSON.parse(manifestEntry.data.toString('utf8')); }
    catch { errors.push('manifest.json is not valid JSON'); }
  }
  const photoEntries = entries.filter((e) => e.name !== 'manifest.json');
  if (manifest) {
    if (manifest.bucket !== BUCKET) {
      errors.push(`manifest bucket is ${JSON.stringify(manifest.bucket)}, expected ${BUCKET}`);
    }
    if (!Array.isArray(manifest.files)) {
      errors.push('manifest.files is not a list');
    } else {
      if (manifest.count !== manifest.files.length) {
        errors.push(`manifest count ${manifest.count} != manifest files ${manifest.files.length}`);
      }
      const inZip = new Set(photoEntries.map((e) => e.name));
      const inManifest = new Set(manifest.files);
      const onlyZip = [...inZip].filter((k) => !inManifest.has(k));
      const onlyManifest = [...inManifest].filter((k) => !inZip.has(k));
      if (onlyZip.length) errors.push(`${onlyZip.length} ZIP entr(ies) absent from manifest`);
      if (onlyManifest.length) {
        errors.push(`${onlyManifest.length} manifest file(s) absent from ZIP (truncated archive?)`);
      }
    }
  }

  const files = photoEntries.map((e) => {
    const contentType = contentTypeFor(e.name);
    if (!contentType) warnings.push(`unknown extension, no content type: ${e.name}`);
    const prefix = e.name.split('/')[0];
    if (!KNOWN_PREFIXES.includes(prefix)) {
      warnings.push(`outside known prefixes (${KNOWN_PREFIXES.join('/')}): ${e.name}`);
    }
    return {
      key: e.name, bytes: e.size, sha256: sha256Hex(e.data),
      contentType, bucket: BUCKET, prefix,
      uploadPath: `/storage/v1/object/${BUCKET}/${e.name}`,
    };
  });

  let missing = [];
  let extra = [];
  if (expectedKeys) {
    const have = new Set(files.map((f) => f.key));
    const want = new Set(expectedKeys.filter((k) => typeof k === 'string' && k));
    missing = [...want].filter((k) => !have.has(k)).sort();
    extra = [...have].filter((k) => !want.has(k)).sort();
    if (missing.length) {
      errors.push(`${missing.length} photo_storage_keys entr(ies) the rows need are absent from the ZIP`);
    }
  }
  return { ok: errors.length === 0, errors, warnings, manifest, files, missing, extra };
}

export function parseArgs(argv) {
  const out = { file: null, plan: null, out: null, showKeys: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--plan') out.plan = argv[++i] ?? null;
    else if (a === '--out') out.out = argv[++i] ?? null;
    else if (a === '--show-keys') out.showKeys = true;
    else if (a === '--apply') {
      return { error: '--apply does not exist: photo restore is manual into a scratch project (docs/backup-restore.md)' };
    } else if (a.startsWith('--')) return { error: `unknown argument: ${a}` };
    else if (!out.file) out.file = a;
    else return { error: `unexpected extra argument: ${a}` };
  }
  if (!out.file) return { error: 'usage: node scripts/backup-photos-restore.mjs <photos.zip[.age]> [--plan restore-plan.json] [--out photo-plan.json] [--show-keys]' };
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) { console.error(`FAIL ${args.error}`); return 2; }
  const buf = readFileSync(args.file);
  console.log(`file: ${path.basename(args.file)} (${buf.length} bytes)`);
  console.log(`sha256: ${sha256Hex(buf)}`);
  if (isAgeEncrypted(buf)) {
    console.log('age-encrypted: manifest, counts, and per-file hashes');
    console.log('cannot be verified without decrypting, and this script');
    console.log('never handles the private key. Owner step: decrypt');
    console.log('locally (docs/backup-restore.md), then re-run on the ZIP.');
    return 2;
  }
  let expectedKeys = null;
  if (args.plan) {
    const plan = JSON.parse(readFileSync(args.plan, 'utf8'));
    expectedKeys = plan.photo_storage_keys ?? null;
    if (!expectedKeys) {
      console.error('FAIL --plan file has no photo_storage_keys list');
      return 2;
    }
  }
  let result;
  try {
    result = verifyPhotoZip(parseZip(buf), expectedKeys);
  } catch (err) {
    console.error(`FAIL ${err.message}`);
    return 1;
  }
  const byPrefix = {};
  let totalBytes = 0;
  for (const f of result.files) {
    byPrefix[f.prefix] = (byPrefix[f.prefix] ?? 0) + 1;
    totalBytes += f.bytes;
  }
  console.log(`manifest: bucket=${result.manifest?.bucket ?? '?'} ` +
    `exported_at=${result.manifest?.exported_at ?? '?'} count=${result.manifest?.count ?? '?'}`);
  console.log(`photos: ${result.files.length} file(s), ${totalBytes} bytes ` +
    `(${Object.entries(byPrefix).map(([p, n]) => `${p}=${n}`).join(', ') || 'none'})`);
  if (expectedKeys) {
    console.log(`rows need: ${expectedKeys.length} key(s); missing=${result.missing.length}, extra/orphan=${result.extra.length}`);
    if (args.showKeys) {
      for (const k of result.missing) console.log(`  missing: ${k}`);
      for (const k of result.extra) console.log(`  extra: ${k}`);
    }
  }
  for (const w of result.warnings) console.log(`warning: ${w}`);
  for (const e of result.errors) console.error(`FAIL ${e}`);
  if (!result.ok) return 1;
  console.log(`upload plan (dry run, nothing uploaded): ${result.files.length} object(s) ` +
    `-> private bucket ${BUCKET}, exact keys, content type by extension, no upsert.`);
  console.log('Real restore: scratch Supabase project first, upload each entry');
  console.log('under its exact name, verify one scan/verification/avatar opens');
  console.log('through the app (docs/backup-restore.md).');
  if (args.out) {
    writeFileSync(args.out, `${JSON.stringify({
      source: path.basename(args.file), sha256: sha256Hex(buf),
      bucket: BUCKET, exported_at: result.manifest?.exported_at ?? null,
      count: result.files.length, total_bytes: totalBytes,
      missing: result.missing, extra: result.extra, files: result.files,
      note: 'Dry-run plan only. Contains storage keys (user ids): keep local, never commit.',
    }, null, 2)}\n`);
    console.log(`plan written: ${args.out} (contains keys — keep local)`);
  }
  return 0;
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(main());
