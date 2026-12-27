// Photo-backup restore dry-run checks (item 8): manifest/count/
// CRC verification, missing-key cross-check, unsafe names, and
// age-encrypted files refused without touching a private key.
// Synthetic ZIPs only, stored entries like the backup route
// writes. No network, nothing uploaded.
// Run: node tests/backup-photos-restore.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };

const {
  parseZip, verifyPhotoZip, isAgeEncrypted, isSafeKey,
  contentTypeFor, crc32, parseArgs, BUCKET,
} = await import('../scripts/backup-photos-restore.mjs');

// Minimal stored-entry ZIP builder (mirrors src/lib/backup/zip-stream.ts).
function zipOf(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name);
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const crc = crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(body.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, eocd]);
}

const keys = ['scans/u1/a.jpg', 'verifications/u1/b.png', 'avatars/u2/c.webp'];
const manifest = (files, count = files.length, bucket = BUCKET) => JSON.stringify({
  exported_at: '2026-12-20T17:17:00.000Z', bucket, count, files,
});
const goodZip = zipOf([
  { name: 'manifest.json', data: manifest(keys) },
  ...keys.map((k) => ({ name: k, data: `bytes-of-${k}` })),
]);

{
  const r = verifyPhotoZip(parseZip(goodZip), keys.slice(0, 2));
  check('good ZIP verifies', r.ok && r.errors.length === 0);
  check('plan: exact keys into private bucket, content types by extension',
    r.files.length === 3 &&
    r.files.every((f) => f.bucket === 'user-uploads' &&
      f.uploadPath === `/storage/v1/object/user-uploads/${f.key}`) &&
    r.files.map((f) => f.contentType).join(',') ===
      'image/jpeg,image/png,image/webp');
  check('plan: per-file sha256 recorded',
    r.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)));
  check('extra orphan counted, not an error',
    r.missing.length === 0 && r.extra.join() === 'avatars/u2/c.webp');
}

{
  const r = verifyPhotoZip(parseZip(goodZip), [...keys, 'scans/u9/gone.jpg']);
  check('missing row key fails verification',
    !r.ok && r.missing.join() === 'scans/u9/gone.jpg');
}

{
  // Manifest promises a file the ZIP does not hold: truncated.
  const truncated = zipOf([
    { name: 'manifest.json', data: manifest([...keys, 'scans/u1/lost.jpg']) },
    ...keys.map((k) => ({ name: k, data: 'x' })),
  ]);
  const r = verifyPhotoZip(parseZip(truncated));
  check('manifest/ZIP count mismatch fails', !r.ok &&
    r.errors.some((e) => /absent from ZIP/.test(e)));
  const badCount = zipOf([
    { name: 'manifest.json', data: manifest(keys, 99) },
    ...keys.map((k) => ({ name: k, data: 'x' })),
  ]);
  check('manifest count field mismatch fails',
    !verifyPhotoZip(parseZip(badCount)).ok);
  const wrongBucket = zipOf([
    { name: 'manifest.json', data: manifest(keys, keys.length, 'other') },
    ...keys.map((k) => ({ name: k, data: 'x' })),
  ]);
  check('wrong bucket fails', !verifyPhotoZip(parseZip(wrongBucket)).ok);
}

{
  // Flip a photo byte after building: CRC must catch it.
  const corrupt = Buffer.from(goodZip);
  const at = corrupt.indexOf('bytes-of-scans/u1/a.jpg');
  corrupt[at] ^= 0xff;
  const r = verifyPhotoZip(parseZip(corrupt));
  check('corrupted entry fails CRC32', !r.ok &&
    r.errors.some((e) => /CRC32 mismatch/.test(e)));
  assert.throws(() => parseZip(goodZip.subarray(0, goodZip.length - 40)),
    /truncated|corrupt|no end/);
  passed += 1; console.log('ok - truncated ZIP refused at parse');
}

{
  const evil = zipOf([
    { name: 'manifest.json', data: manifest(['../escape.jpg']) },
    { name: '../escape.jpg', data: 'x' },
  ]);
  check('unsafe entry name refused', !verifyPhotoZip(parseZip(evil)).ok);
  check('safe-key rules', isSafeKey('scans/u1/a.jpg') &&
    !isSafeKey('/scans/u1/a.jpg') && !isSafeKey('scans\\u1\\a.jpg') &&
    !isSafeKey('scans//a.jpg') && !isSafeKey(''));
  check('content types', contentTypeFor('a/b.JPG') === 'image/jpeg' &&
    contentTypeFor('a/b.gif') === null);
}

check('age files detected, never decrypted here',
  isAgeEncrypted(Buffer.from('age-encryption.org/v1\n-> X25519 abc\n')) &&
  isAgeEncrypted(Buffer.from('-----BEGIN AGE ENCRYPTED FILE-----\n')) &&
  !isAgeEncrypted(goodZip));
check('no --apply mode exists', Boolean(parseArgs(['x.zip', '--apply']).error));
check('unknown argument refused', Boolean(parseArgs(['x.zip', '--force']).error));

{
  const script = readFileSync(
    new URL('../scripts/backup-photos-restore.mjs', import.meta.url), 'utf8');
  check('script never reads a private key or network',
    !/AGE-SECRET-KEY|fetch\(|https?:\/\//.test(script));
}

console.log(`\nbackup-photos-restore tests: ${passed} passed`);
