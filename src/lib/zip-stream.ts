/**
 * Minimal streaming ZIP writer (stored entries, no compression).
 *
 * The repo has no zip dependency, and adding one for a single
 * backup route would be heavier than the format itself: a stored
 * entry is a local header, the raw bytes, and a central-directory
 * record. Photos are JPEG / PNG / WebP and barely compress
 * anyway, so stored loses almost nothing.
 *
 * Entries are emitted as Uint8Array chunks through an async
 * generator, so a route can stream the archive to the client
 * without buffering the whole ZIP in memory. Each entry's bytes
 * must be fully in hand before its header is written (the header
 * carries the CRC32 and sizes), so callers download one file at
 * a time and yield it; the writer never holds more than one
 * entry plus the small central directory.
 *
 * No ZIP64: uploads are capped at 5 MB and the bucket is far
 * below the 4 GB offset limit. The running offset is still
 * guarded — if it ever approached 4 GB the archive fails loudly
 * instead of emitting a corrupt one.
 */

export interface ZipEntryInput {
  // Archive path, e.g. 'scans/<uuid>.jpg' or 'manifest.json'.
  name: string;
  data: Uint8Array;
}

const LOCAL_HEADER_SIG = 0x04034b50;
const CENTRAL_HEADER_SIG = 0x02014b50;
const END_SIG = 0x06054b50;
const VERSION = 20;
// Bit 11: filenames are UTF-8.
const FLAGS_UTF8 = 0x0800;
const METHOD_STORED = 0;

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function u16(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value, true);
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// DOS date/time fields, from the current time. All entries in one
// archive share the same timestamp.
function dosDateTime(now: Date): { time: number; date: number } {
  const time =
    ((now.getHours() & 31) << 11) |
    ((now.getMinutes() & 63) << 5) |
    ((now.getSeconds() >> 1) & 31);
  const date =
    (((now.getFullYear() - 1980) & 127) << 9) |
    (((now.getMonth() + 1) & 15) << 5) |
    (now.getDate() & 31);
  return { time, date };
}

interface CentralRecord {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  time: number;
  date: number;
}

export async function* zipArchive(
  entries: AsyncIterable<ZipEntryInput>,
): AsyncGenerator<Uint8Array, void, void> {
  const { time, date } = dosDateTime(new Date());
  const central: CentralRecord[] = [];
  let offset = 0;

  for await (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;
    if (offset + 30 + name.length + size > 0xffffffff) {
      throw new Error('ZIP archive would exceed the 4 GB limit');
    }
    central.push({ name, crc, size, offset, time, date });
    yield concat([
      u32(LOCAL_HEADER_SIG),
      u16(VERSION),
      u16(FLAGS_UTF8),
      u16(METHOD_STORED),
      u16(time),
      u16(date),
      u32(crc),
      u32(size),
      u32(size),
      u16(name.length),
      u16(0),
      name,
    ]);
    offset += 30 + name.length;
    yield entry.data;
    offset += size;
  }

  const centralStart = offset;
  for (const record of central) {
    yield concat([
      u32(CENTRAL_HEADER_SIG),
      u16(VERSION),
      u16(VERSION),
      u16(FLAGS_UTF8),
      u16(METHOD_STORED),
      u16(record.time),
      u16(record.date),
      u32(record.crc),
      u32(record.size),
      u32(record.size),
      u16(record.name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(record.offset),
      record.name,
    ]);
    offset += 46 + record.name.length;
  }
  const centralSize = offset - centralStart;

  yield concat([
    u32(END_SIG),
    u16(0),
    u16(0),
    u16(central.length),
    u16(central.length),
    u32(centralSize),
    u32(centralStart),
    u16(0),
  ]);
}
