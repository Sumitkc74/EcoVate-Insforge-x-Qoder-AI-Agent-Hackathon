#!/usr/bin/env node
// TrashNet material-identification benchmark wiring.
//
// TrashNet (Thung & Yang, Stanford CS229) is 2,527 resized
// (512x384) photos in six coarse classes: glass, paper,
// cardboard, plastic, metal, trash. Licence MIT (repo + HF
// card); cite the repository when publishing numbers:
// https://github.com/garythung/trashnet
// Images are downloaded into gitignored eval/data/ and are
// never committed. Labels are coarse material only — no
// packaging type, weight, proportions, or verify outcome —
// so score with `node eval/score.mjs --coarse ...` and do
// not claim PET-vs-HDPE or aluminium-vs-steel accuracy.
//
// Usage:
//   node scripts/trashnet-eval.mjs                 dry-run plan
//   node scripts/trashnet-eval.mjs --download      fetch+unzip (~43 MB)
//   node scripts/trashnet-eval.mjs --fixtures [--per-class 50] [--seed 42]
//   node scripts/trashnet-eval.mjs --smoke         pipeline check, no AI
// Then (spends quota, capped 20/run):
//   ECOVATE_PROVIDER_COMPARE_CONFIRM=spend node scripts/provider-compare.mjs \
//     --live --fixtures eval/fixtures-trashnet.jsonl --limit 20
//   node eval/score.mjs --coarse eval/fixtures-trashnet.jsonl eval/predictions-groq.jsonl
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
import { TRASHNET_CLASSES } from '../eval/coarse.mjs';

const DATA_DIR = 'eval/data/trashnet';
const ZIP_PATH = 'eval/data/dataset-resized.zip';
const FIXTURES_PATH = 'eval/fixtures-trashnet.jsonl';
const MANIFEST_PATH = 'eval/trashnet-manifest.json';
const SOURCE_URL = 'https://github.com/garythung/trashnet';
const DOWNLOAD_URL =
  'https://huggingface.co/datasets/garythung/trashnet/resolve/main/dataset-resized.zip';

// Known full-dataset totals for the resized TrashNet archive
// (2,527 images). These describe the source dataset, not the
// seeded sample written to the fixtures file.
export const TRASHNET_CLASS_COUNTS_TOTAL = {
  glass: 501,
  paper: 594,
  cardboard: 403,
  plastic: 482,
  metal: 410,
  trash: 137,
};

// Provenance metadata carried on every fixture row. Extra
// fields are ignored by eval/score.mjs and
// scripts/provider-compare.mjs, which read only
// id/image/label/needs_labelling/coarse_class. `split` is
// 'sample' because TrashNet has no official split used here:
// rows are a seeded stratified sample, not a test split.
export const TRASHNET_FIXTURE_METADATA = {
  dataset: 'trashnet',
  dataset_licence: 'MIT',
  label_provenance: 'folder class (Thung & Yang)',
  coarse_only: true,
  class_counts_total: TRASHNET_CLASS_COUNTS_TOTAL,
  image_dimensions_note: '512x384 resized',
  split: 'sample',
};

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

// Deterministic PRNG so a sample is reproducible from its seed.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Minimal zip reader (store + deflate entries, which is all
// this archive uses) so no unzip binary or new dependency is
// needed on any platform. Entry paths are confined to dest.
export function extractZip(buffer, dest) {
  const destRoot = resolve(dest);
  // End-of-central-directory record: scan back for signature.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i >= buffer.length - 66000; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file (no end-of-central-directory)');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  let written = 0;
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('corrupt zip central directory');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen);
    offset += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const target = resolve(destRoot, name);
    if (!target.startsWith(destRoot + sep)) throw new Error(`zip entry escapes destination: ${name}`);
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) data = compressed;
    else if (method === 8) data = inflateRawSync(compressed);
    else throw new Error(`unsupported zip compression method ${method} for ${name}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
    written += 1;
  }
  return written;
}

// The resized archive nests class folders under a top folder
// (dataset-resized/<class>/*.jpg); find the folder that holds
// the class directories wherever it sits.
export function findClassRoot(root) {
  if (!existsSync(root)) return null;
  const hasClasses = (dir) =>
    TRASHNET_CLASSES.some((c) => existsSync(join(dir, c)));
  if (hasClasses(root)) return root;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory() && hasClasses(join(root, entry.name))) {
      return join(root, entry.name);
    }
  }
  return null;
}

export function buildFixtures(classRoot, perClass, seed) {
  const rand = mulberry32(seed);
  const fixtures = [];
  const counts = {};
  for (const cls of TRASHNET_CLASSES) {
    const dir = join(classRoot, cls);
    const files = existsSync(dir)
      ? readdirSync(dir).filter((f) => /\.(jpe?g|png)$/i.test(f)).sort()
      : [];
    // Seeded shuffle, then take the stratified sample.
    const shuffled = [...files];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const picked = shuffled.slice(0, perClass);
    counts[cls] = { available: files.length, picked: picked.length };
    for (const file of picked) {
      fixtures.push({
        id: `trashnet-${cls}-${file.replace(/\.[^.]+$/, '')}`,
        // Relative to the fixtures file (eval/), as
        // provider-compare resolves it.
        image: join('data', 'trashnet', classRoot.slice(DATA_DIR.length).replace(/^[\\/]/, ''), cls, file)
          .split(sep).join('/'),
        label: { packaging_type: null, materials: [cls] },
        needs_labelling: false,
        source: 'trashnet',
        coarse_class: cls,
        ...TRASHNET_FIXTURE_METADATA,
        sample_seed: seed,
        per_class: perClass,
      });
    }
  }
  return { fixtures, counts };
}

async function download() {
  mkdirSync('eval/data', { recursive: true });
  console.log(`Downloading ${DOWNLOAD_URL} (~43 MB)…`);
  const res = await fetch(DOWNLOAD_URL);
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  writeFileSync(ZIP_PATH, buffer);
  const written = extractZip(buffer, DATA_DIR);
  console.log(JSON.stringify({ downloaded_bytes: buffer.length, files_extracted: written, data_dir: DATA_DIR }, null, 2));
}

// Committed provenance record for the generated sample. It
// carries dataset metadata only — no images and no fixture
// rows — so the sample is reproducible from the seed without
// committing the gitignored fixtures or dataset.
export function buildManifest(fixtures, perClass, seed) {
  const generatedCounts = {};
  for (const cls of TRASHNET_CLASSES) {
    generatedCounts[cls] = fixtures.filter((f) => f.coarse_class === cls).length;
  }
  return {
    dataset: 'trashnet',
    dataset_name: 'TrashNet',
    dataset_licence: 'MIT',
    citation: 'Thung & Yang, TrashNet (Stanford CS229)',
    source_url: SOURCE_URL,
    download_url: DOWNLOAD_URL,
    label_provenance: 'folder class (Thung & Yang)',
    coarse_only: true,
    split: 'sample',
    image_dimensions_note: '512x384 resized',
    class_counts_total: TRASHNET_CLASS_COUNTS_TOTAL,
    total_images: Object.values(TRASHNET_CLASS_COUNTS_TOTAL)
      .reduce((sum, n) => sum + n, 0),
    sample_seed: seed,
    per_class: perClass,
    generated_count: fixtures.length,
    generated_counts: generatedCounts,
    fixtures: FIXTURES_PATH,
    note: 'Seeded stratified sample, not an official TrashNet split. '
      + 'Fixtures and images are gitignored and never committed; '
      + 'regenerate with: node scripts/trashnet-eval.mjs --fixtures '
      + `--per-class ${perClass} --seed ${seed}`,
  };
}

function generateFixtures() {
  const perClass = Math.max(1, Math.floor(Number(opt('--per-class', '25')) || 25));
  const seed = Math.floor(Number(opt('--seed', '42')) || 42);
  const classRoot = findClassRoot(DATA_DIR);
  if (!classRoot) {
    console.error(`No TrashNet class folders under ${DATA_DIR}. Run --download first.`);
    process.exit(2);
  }
  const { fixtures, counts } = buildFixtures(classRoot, perClass, seed);
  writeFileSync(FIXTURES_PATH, fixtures.map((f) => JSON.stringify(f)).join('\n') + '\n');
  writeFileSync(MANIFEST_PATH, JSON.stringify(buildManifest(fixtures, perClass, seed), null, 2) + '\n');
  console.log(JSON.stringify({
    fixtures: FIXTURES_PATH, manifest: MANIFEST_PATH,
    total: fixtures.length, per_class: perClass, seed, counts,
    note: 'Coarse material labels only. Score with eval/score.mjs --coarse.',
  }, null, 2));
}

// Pipeline smoke with no AI and no quota: synthetic predictions
// (label material, with every 5th deliberately wrong) prove
// fixtures -> scorer wiring. These are NOT model results.
function smoke() {
  if (!existsSync(FIXTURES_PATH)) generateFixtures();
  const fixtures = readFileSync(FIXTURES_PATH, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const preds = fixtures.map((f, i) => ({
    id: f.id,
    packaging_type: null,
    materials: i % 5 === 4 ? ['glass'] : f.label.materials,
    provider: 'smoke-synthetic',
    model: 'not-a-model',
    latency_ms: 1,
  }));
  const predsPath = 'eval/data/smoke-predictions.jsonl';
  writeFileSync(predsPath, preds.map((p) => JSON.stringify(p)).join('\n') + '\n');
  const out = execFileSync('node', ['eval/score.mjs', '--coarse', FIXTURES_PATH, predsPath], { encoding: 'utf8' });
  console.log(out);
  console.log('Smoke only: synthetic predictions, no AI called, no quota spent.');
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isMain) {
  if (args.includes('--download')) await download();
  else if (args.includes('--fixtures')) generateFixtures();
  else if (args.includes('--smoke')) smoke();
  else {
    console.log(JSON.stringify({
      mode: 'dry-run',
      dataset: 'TrashNet resized (2,527 images, 6 coarse classes, MIT)',
      source: DOWNLOAD_URL,
      data_dir: DATA_DIR,
      fixtures: FIXTURES_PATH,
      downloaded: Boolean(findClassRoot(DATA_DIR)),
      note: 'No network, no AI. --download fetches images into gitignored eval/data/; --fixtures samples them; --smoke checks scoring without AI.',
    }, null, 2));
  }
}
