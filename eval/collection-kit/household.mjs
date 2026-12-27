// Household smartphone dataset: labelling-CSV validator and
// CSV -> eval fixtures converter.
//
// Status: collection kit only. No household dataset exists
// yet (docs/eval/household-smartphone-protocol.md). The
// template and synthetic example beside this file are marked
// EXAMPLE / SYNTHETIC in every row and must never be scored
// as, or pooled with, real data. This tool enforces that:
//   --real   rejects any row not marked REAL
//   default  reports the record_status mix so a dry run can
//            never be mistaken for a real run
//
// Usage:
//   node eval/collection-kit/household.mjs validate <labels.csv> [--real]
//   node eval/collection-kit/household.mjs to-fixtures <labels.csv> [--real] > fixtures.jsonl
// Then score with the existing scorer, unchanged:
//   node eval/score.mjs fixtures.jsonl predictions.jsonl
import { readFileSync } from 'node:fs';
import { parseCsv, splitList, isYes } from './csv.mjs';

export const PACKAGING_TYPES = [
  'bottle', 'box', 'bag', 'jar', 'can', 'wrapper', 'container', 'carton', 'other',
];
// EcoVate material vocabulary (src/lib/recycling-guidance.ts,
// predictions files). 'aluminium' is accepted and normalised
// to 'aluminum'; 'unknown' is a label, never a guess.
export const MATERIALS = [
  'pet plastic', 'hdpe plastic', 'mixed plastic', 'glass', 'aluminum',
  'steel', 'paper', 'cardboard', 'tetra pak', 'bioplastic', 'unknown',
];
export const LIGHTING = ['bright-daylight', 'typical-indoor', 'low-indoor-evening'];
export const BACKGROUND = ['plain', 'cluttered'];
export const FRAMING = ['centred', 'partial-angled', 'distant'];
export const CONDITION_TAGS = [
  'clean-dry', 'crushed-deformed', 'label-unreadable-or-absent',
  'food-residue-or-wet', 'label-on', 'label-off',
];
export const REQUIRED_COLUMNS = [
  'record_status', 'item_id', 'photo_filename', 'household_id',
  'phone_model', 'phone_os', 'capture_date', 'product_key',
  'packaging_type', 'primary_material', 'materials',
  'lighting', 'background', 'framing', 'condition_tags',
  'labeller1_packaging_type', 'labeller1_primary_material',
  'labeller2_packaging_type', 'labeller2_primary_material',
  'ambiguous', 'consent_publication', 'exif_stripped',
];

const normMaterial = (m) => {
  const v = m.trim().toLowerCase();
  return v === 'aluminium' ? 'aluminum' : v;
};

export function validateHouseholdCsv(text, { real = false } = {}) {
  const { header, records } = parseCsv(text);
  const errors = [];
  const warnings = [];
  for (const col of REQUIRED_COLUMNS) {
    if (!header.includes(col)) errors.push(`missing column: ${col}`);
  }
  if (errors.length) return { errors, warnings, records, summary: null };

  const seenIds = new Set();
  const seenPhotos = new Set();
  const byStatus = {};
  const byType = {};
  const households = new Set();
  const phones = new Set();
  const products = new Map();
  let disagreements = 0;
  let ambiguous = 0;

  for (const r of records) {
    const at = `line ${r._line} (${r.item_id || 'no item_id'})`;
    const status = r.record_status.toUpperCase();
    byStatus[status] = (byStatus[status] || 0) + 1;
    if (!['EXAMPLE', 'SYNTHETIC', 'REAL'].includes(status)) {
      errors.push(`${at}: record_status must be EXAMPLE, SYNTHETIC or REAL`);
    }
    if (real && status !== 'REAL') {
      errors.push(`${at}: --real run but record_status is ${status || '(blank)'} — example/synthetic rows are never real data`);
    }
    if (!r.item_id) errors.push(`${at}: item_id is required`);
    if (seenIds.has(r.item_id)) errors.push(`${at}: duplicate item_id`);
    seenIds.add(r.item_id);
    if (!r.photo_filename) errors.push(`${at}: photo_filename is required (one as-scanned photo per item)`);
    if (seenPhotos.has(r.photo_filename)) errors.push(`${at}: duplicate photo_filename — second angles are evidence, not a second item`);
    seenPhotos.add(r.photo_filename);
    for (const col of ['household_id', 'phone_model', 'phone_os', 'product_key']) {
      if (!r[col]) errors.push(`${at}: ${col} is required (quota/split tracking)`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.capture_date)) {
      errors.push(`${at}: capture_date must be YYYY-MM-DD`);
    }
    const type = r.packaging_type.toLowerCase();
    if (!PACKAGING_TYPES.includes(type)) {
      errors.push(`${at}: packaging_type "${r.packaging_type}" not in ${PACKAGING_TYPES.join('/')}`);
    } else byType[type] = (byType[type] || 0) + 1;
    const materials = splitList(r.materials).map(normMaterial);
    if (materials.length === 0) errors.push(`${at}: materials is required (use unknown, never guess)`);
    for (const m of materials) {
      if (!MATERIALS.includes(m)) errors.push(`${at}: material "${m}" not in EcoVate vocabulary`);
    }
    const primary = normMaterial(r.primary_material);
    if (!MATERIALS.includes(primary)) errors.push(`${at}: primary_material "${r.primary_material}" not in EcoVate vocabulary`);
    if (materials.length && !materials.includes(primary)) {
      errors.push(`${at}: primary_material must be one of materials`);
    }
    if (!LIGHTING.includes(r.lighting.toLowerCase())) errors.push(`${at}: lighting must be one of ${LIGHTING.join('/')}`);
    if (!BACKGROUND.includes(r.background.toLowerCase())) errors.push(`${at}: background must be one of ${BACKGROUND.join('/')}`);
    if (!FRAMING.includes(r.framing.toLowerCase())) errors.push(`${at}: framing must be one of ${FRAMING.join('/')}`);
    for (const tag of splitList(r.condition_tags).map((t) => t.toLowerCase())) {
      if (!CONDITION_TAGS.includes(tag)) errors.push(`${at}: condition tag "${tag}" not in ${CONDITION_TAGS.join('/')}`);
    }
    // Two independent labellers, labels never from EcoVate output.
    for (const who of ['labeller1', 'labeller2']) {
      if (!PACKAGING_TYPES.includes(r[`${who}_packaging_type`].toLowerCase())) {
        errors.push(`${at}: ${who}_packaging_type missing/invalid — two independent labellers required`);
      }
      if (!MATERIALS.includes(normMaterial(r[`${who}_primary_material`]))) {
        errors.push(`${at}: ${who}_primary_material missing/invalid`);
      }
    }
    if (r.labeller1_packaging_type.toLowerCase() !== r.labeller2_packaging_type.toLowerCase()
      || normMaterial(r.labeller1_primary_material) !== normMaterial(r.labeller2_primary_material)) {
      disagreements += 1;
      if (!isYes(r.ambiguous) && !r.adjudication_note) {
        warnings.push(`${at}: labellers disagree and no adjudication_note/ambiguous flag recorded`);
      }
    }
    if (isYes(r.ambiguous)) ambiguous += 1;
    if (!isYes(r.exif_stripped)) errors.push(`${at}: exif_stripped must be yes before storage (GPS included)`);
    if (!/^(yes|no)$/i.test(r.consent_publication)) {
      errors.push(`${at}: consent_publication must be yes or no (written consent, default private)`);
    }
    households.add(r.household_id);
    phones.add(r.phone_model);
    products.set(r.product_key, (products.get(r.product_key) || 0) + 1);
  }
  for (const [product, n] of products) {
    if (n > 4) warnings.push(`product "${product}" has ${n} items (protocol cap: 4)`);
  }
  const summary = {
    rows: records.length,
    byStatus,
    byType,
    households: households.size,
    phoneModels: phones.size,
    distinctProducts: products.size,
    labellerDisagreements: disagreements,
    ambiguous,
    quotaNote: 'reporting quota is 240 items / 30 per packaging type / 10 households / 5 phone models (protocol); below that, counts only',
  };
  return { errors, warnings, records, summary };
}

// Convert labelled rows to the existing eval/fixtures.jsonl
// schema so eval/score.mjs works unchanged. Ambiguous rows
// are kept, flagged, and marked needs_labelling so the scorer
// skips them from headline accuracy but they stay counted in
// the manifest/validator summary.
export function toFixtures(records) {
  return records.map((r) => ({
    id: r.item_id,
    image: r.photo_filename,
    label: {
      packaging_type: r.packaging_type.toLowerCase(),
      materials: splitList(r.materials).map(normMaterial),
    },
    needs_labelling: isYes(r.ambiguous),
    source: 'household-smartphone',
    record_status: r.record_status.toUpperCase(),
    household_id: r.household_id,
    phone_model: r.phone_model,
    product_key: r.product_key,
    ambiguous: isYes(r.ambiguous),
  }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, path] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const real = process.argv.includes('--real');
  if (!['validate', 'to-fixtures'].includes(cmd) || !path) {
    console.error('usage: node eval/collection-kit/household.mjs validate|to-fixtures <labels.csv> [--real]');
    process.exit(2);
  }
  const { errors, warnings, records, summary } =
    validateHouseholdCsv(readFileSync(path, 'utf8'), { real });
  for (const w of warnings) console.error(`warning: ${w}`);
  if (errors.length) {
    for (const e of errors) console.error(`error: ${e}`);
    console.error(`FAILED: ${errors.length} error(s) — no fixtures written`);
    process.exit(1);
  }
  if (cmd === 'to-fixtures') {
    for (const row of toFixtures(records)) console.log(JSON.stringify(row));
  } else {
    console.log(JSON.stringify({ ok: true, real, ...summary }, null, 2));
    if (!real) console.log('NOTE: not a --real run. EXAMPLE/SYNTHETIC rows are a dry run, never a dataset or a result.');
  }
}
