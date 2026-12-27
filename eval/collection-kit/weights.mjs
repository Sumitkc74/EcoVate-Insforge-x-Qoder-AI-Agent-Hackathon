// Measured-weights entry validator + error-vs-estimate report.
//
// Status: collection kit only. No measured weights exist yet
// (docs/eval/weights-validation-protocol.md); the assumed
// table below mirrors ASSUMED_WEIGHT_KG_BY_PACKAGING in
// src/lib/emission-factors.ts (checked 2026-12-26, also in
// eval/thresholds.mjs). Template/synthetic rows beside this
// file are marked EXAMPLE / SYNTHETIC in every row and must
// never be reported as measurements: --real rejects them.
//
// Usage:
//   node eval/collection-kit/weights.mjs <weights.csv> [--real]
// Exit 1 on validation errors; the report is still printed so
// the collector can see what to re-weigh.
import { readFileSync } from 'node:fs';
import { parseCsv, splitList } from './csv.mjs';

// Grams, mirror of the shipped assumed table (see header).
export const ASSUMED_GRAMS = Object.freeze({
  bottle: 50, box: 100, bag: 20, jar: 80,
  can: 30, wrapper: 10, container: 60, carton: 80,
});
export const REQUIRED_COLUMNS = [
  'record_status', 'item_id', 'date', 'collector', 'packaging_type',
  'materials', 'nominal_size', 'reading1_g', 'reading2_g', 'reading3_g',
  'components', 'photo_filename', 'scale_model', 'scale_resolution_g',
  'calibration_known_g', 'calibration_reading_g', 'notes',
];

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
// Nearest-rank quartiles; stated here so IQRs are reproducible.
const quantile = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};
const round = (x, dp = 1) => (x === null ? null : Math.round(x * 10 ** dp) / 10 ** dp);

export function parseComponents(value) {
  // "pet plastic:24.1;hdpe plastic:2.3" -> [{material, grams}]
  return splitList(value).map((part) => {
    const [material, grams] = part.split(':').map((s) => (s ?? '').trim());
    return { material: material.toLowerCase(), grams: Number(grams) };
  });
}

export function validateWeightsCsv(text, { real = false } = {}) {
  const { header, records } = parseCsv(text);
  const errors = [];
  const warnings = [];
  for (const col of REQUIRED_COLUMNS) {
    if (!header.includes(col)) errors.push(`missing column: ${col}`);
  }
  if (errors.length) return { errors, warnings, rows: [], report: null };

  const rows = [];
  const seenIds = new Set();
  for (const r of records) {
    const at = `line ${r._line} (${r.item_id || 'no item_id'})`;
    const status = r.record_status.toUpperCase();
    if (!['EXAMPLE', 'SYNTHETIC', 'REAL'].includes(status)) {
      errors.push(`${at}: record_status must be EXAMPLE, SYNTHETIC or REAL`);
    }
    if (real && status !== 'REAL') {
      errors.push(`${at}: --real run but record_status is ${status || '(blank)'} — example/synthetic rows are never measurements`);
    }
    if (!r.item_id) errors.push(`${at}: item_id is required`);
    if (seenIds.has(r.item_id)) errors.push(`${at}: duplicate item_id`);
    seenIds.add(r.item_id);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) errors.push(`${at}: date must be YYYY-MM-DD`);
    const type = r.packaging_type.toLowerCase();
    if (!(type in ASSUMED_GRAMS) && type !== 'other') {
      errors.push(`${at}: packaging_type "${r.packaging_type}" must be one of ${Object.keys(ASSUMED_GRAMS).join('/')}/other`);
    }
    const readings = [r.reading1_g, r.reading2_g, r.reading3_g].map(Number);
    if (readings.some((x) => !Number.isFinite(x) || x <= 0)) {
      errors.push(`${at}: three positive readings (reading1_g..reading3_g) are required — weigh each item 3 times`);
      continue;
    }
    const total = median(readings);
    const spread = Math.max(...readings) - Math.min(...readings);
    const unstable = spread > 0.5 || spread > 0.02 * total;
    if (unstable) warnings.push(`${at}: unstable readings (spread ${round(spread, 2)} g) — re-weigh once, keep the flag + note`);
    const components = r.components ? parseComponents(r.components) : [];
    let componentMismatch = false;
    let dominantShare = null;
    if (components.length) {
      if (components.some((c) => !c.material || !Number.isFinite(c.grams) || c.grams < 0)) {
        errors.push(`${at}: components must look like "pet plastic:24.1;hdpe plastic:2.3"`);
      } else {
        const sum = components.reduce((a, c) => a + c.grams, 0);
        componentMismatch = Math.abs(sum - total) > Math.max(0.02 * total, 0.5);
        if (componentMismatch) {
          warnings.push(`${at}: components sum ${round(sum)} g vs total ${round(total)} g — re-weigh components; row kept, excluded from component-share stats`);
        } else if (components.length === 2) {
          dominantShare = Math.max(...components.map((c) => c.grams)) / total;
        }
      }
    }
    // Calibration: within ±0.2 g or ±1% of known mass, larger wins.
    const known = Number(r.calibration_known_g);
    const calibReading = Number(r.calibration_reading_g);
    if (!Number.isFinite(known) || known <= 0 || !Number.isFinite(calibReading)) {
      errors.push(`${at}: calibration_known_g and calibration_reading_g are required (session-start check)`);
    } else if (Math.abs(calibReading - known) > Math.max(0.2, 0.01 * known)) {
      errors.push(`${at}: calibration failed (known ${known} g, read ${calibReading} g) — do not weigh until it passes`);
    }
    const resolution = Number(r.scale_resolution_g);
    if (!r.scale_model || !Number.isFinite(resolution) || resolution <= 0) {
      errors.push(`${at}: scale_model and scale_resolution_g are required`);
    } else if (resolution > 0.1) {
      warnings.push(`${at}: scale resolution ${resolution} g is coarser than the protocol's 0.1 g (a ~10 g wrapper cannot be resolved)`);
    }
    rows.push({
      item_id: r.item_id, status, type, total_g: total,
      nominal_size: r.nominal_size, unstable, componentMismatch, dominantShare,
    });
  }

  // Per-type error vs the assumed estimate. The decision rule
  // is pre-committed (protocol): propose the rounded measured
  // median if the assumed value is outside the measured IQR or
  // >30% from the median — but only judge a type at n >= 30.
  const byType = {};
  for (const type of [...Object.keys(ASSUMED_GRAMS), 'other']) {
    const typed = rows.filter((r) => r.type === type);
    if (!typed.length) continue;
    const totals = typed.map((r) => r.total_g);
    const med = median(totals);
    const q1 = quantile(totals, 0.25);
    const q3 = quantile(totals, 0.75);
    const assumed = ASSUMED_GRAMS[type] ?? null;
    const shares = typed.map((r) => r.dominantShare).filter((x) => x !== null);
    let decision = 'insufficient data — counts only (need n >= 30 per type)';
    if (assumed !== null && typed.length >= 30) {
      decision = (assumed < q1 || assumed > q3 || Math.abs(assumed - med) / med > 0.3)
        ? `propose changing assumed ${assumed} g to rounded measured median ${Math.round(med)} g (pre-committed rule)`
        : 'no change — assumed value inside IQR and within 30% of median';
    }
    byType[type] = {
      n: typed.length,
      median_g: round(med),
      iqr_g: [round(q1), round(q3)],
      min_g: round(Math.min(...totals)),
      max_g: round(Math.max(...totals)),
      assumed_g: assumed,
      assumed_vs_median_pct: assumed === null ? null : round(((assumed - med) / med) * 100),
      unstable_rows: typed.filter((r) => r.unstable).length,
      component_mismatch_rows: typed.filter((r) => r.componentMismatch).length,
      median_dominant_share_two_material: shares.length ? round(median(shares), 3) : null,
      decision,
    };
  }
  const report = {
    rows: rows.length,
    byStatus: rows.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] || 0) + 1 }), {}),
    byType,
    note: real && rows.every((r) => r.status === 'REAL')
      ? 'REAL rows only. A type is "validated" only at n >= 30 with calibration logged (protocol gate).'
      : 'DRY RUN / REJECTED: example/synthetic rows present. These numbers are not measurements and must not be quoted.',
  };
  return { errors, warnings, rows, report };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [path] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const real = process.argv.includes('--real');
  if (!path) {
    console.error('usage: node eval/collection-kit/weights.mjs <weights.csv> [--real]');
    process.exit(2);
  }
  const { errors, warnings, report } = validateWeightsCsv(readFileSync(path, 'utf8'), { real });
  for (const w of warnings) console.error(`warning: ${w}`);
  if (report) console.log(JSON.stringify(report, null, 2));
  if (errors.length) {
    for (const e of errors) console.error(`error: ${e}`);
    console.error(`FAILED: ${errors.length} error(s)`);
    process.exit(1);
  }
}
