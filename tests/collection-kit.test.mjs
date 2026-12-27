// Items 14/16: household + weights collection kit.
// Offline. Synthetic/example rows prove tooling only; the
// tests assert they can never pass as real data, and that no
// decision/headline is produced below quota.
// Run: node tests/collection-kit.test.mjs
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
import { validateHouseholdCsv, toFixtures } from '../eval/collection-kit/household.mjs';
import { validateWeightsCsv, ASSUMED_GRAMS } from '../eval/collection-kit/weights.mjs';

let passed = 0;
const check = (name, cond) => { assert(cond, name); passed += 1; console.log(`ok - ${name}`); };
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

// --- Household template + synthetic dry run -------------------
{
  const template = validateHouseholdCsv(read('eval/collection-kit/household/labelling-template.csv'));
  check('household template: valid, every row EXAMPLE',
    template.errors.length === 0 && template.summary.byStatus.EXAMPLE === 3);
  const synthText = read('eval/collection-kit/household/labelling-synthetic-example.csv');
  const synth = validateHouseholdCsv(synthText);
  check('household synthetic: 8 rows, one per packaging type, all SYNTHETIC',
    synth.errors.length === 0 && synth.summary.rows === 8
    && Object.keys(synth.summary.byType).length === 8
    && synth.summary.byStatus.SYNTHETIC === 8);
  const asReal = validateHouseholdCsv(synthText, { real: true });
  check('household synthetic rejected under --real (never a dataset)',
    asReal.errors.length === 8 && asReal.errors.every((e) => e.includes('--real')));
  const fixtures = toFixtures(synth.records);
  check('fixtures: existing eval schema, synthetic status carried through',
    fixtures.every((f) => f.id && f.image && f.label.packaging_type
      && Array.isArray(f.label.materials) && f.record_status === 'SYNTHETIC'));
  const preds = read('eval/collection-kit/household/predictions-synthetic-example.jsonl')
    .trim().split('\n').map((l) => JSON.parse(l));
  check('synthetic predictions labelled synthetic, ids match fixtures',
    preds.length === 8 && preds.every((p) => p.provider === 'synthetic-dry-run')
    && preds.map((p) => p.id).join() === fixtures.map((f) => f.id).join());
  for (const type of ['bottle', 'box', 'bag', 'jar', 'can', 'wrapper', 'container', 'carton', 'other']) {
    check(`photo folder structure: photos/${type}/`,
      existsSync(new URL(`../eval/collection-kit/household/photos/${type}/.gitkeep`, import.meta.url)));
  }
  const checklist = read('eval/collection-kit/household/capture-checklist.md');
  check('capture checklist: consent, EXIF, unknown-not-guess, second labeller',
    /consent/i.test(checklist) && checklist.includes('exif_stripped')
    && checklist.includes('`unknown`') && /second person labels/i.test(checklist));
  const manifest = JSON.parse(read('eval/collection-kit/household/manifest-template.json'));
  check('manifest template: zero counts, template status, no fake dataset',
    manifest.items_total === 0 && manifest._status.includes('TEMPLATE'));
  // A REAL row missing EXIF stripping / second labeller fails.
  const bad = synthText.replaceAll('SYNTHETIC', 'REAL').replace(',no,yes,REAL', ',no,no,REAL');
  check('real row without EXIF stripping is an error',
    validateHouseholdCsv(bad, { real: true }).errors.some((e) => e.includes('exif_stripped')));
}

// --- Weights template + synthetic dry run ---------------------
{
  check('assumed grams mirror shipped table (bottle 50 ... carton 80)',
    ASSUMED_GRAMS.bottle === 50 && ASSUMED_GRAMS.box === 100
    && ASSUMED_GRAMS.wrapper === 10 && ASSUMED_GRAMS.carton === 80);
  const template = validateWeightsCsv(read('eval/collection-kit/weights/weights-entry-template.csv'));
  check('weights template: valid EXAMPLE rows, unstable example flagged',
    template.errors.length === 0 && template.report.byStatus.EXAMPLE === 3
    && template.warnings.some((w) => w.includes('unstable')));
  const synthText = read('eval/collection-kit/weights/weights-synthetic-example.csv');
  const synth = validateWeightsCsv(synthText);
  check('weights synthetic: 16 rows, 2 per type, all SYNTHETIC, dry-run note',
    synth.errors.length === 0 && synth.report.rows === 16
    && Object.values(synth.report.byType).every((t) => t.n === 2)
    && synth.report.note.includes('DRY RUN'));
  check('weights synthetic: error vs estimate computed, no decision below n=30',
    synth.report.byType.bottle.assumed_g === 50
    && typeof synth.report.byType.bottle.assumed_vs_median_pct === 'number'
    && Object.values(synth.report.byType)
      .every((t) => t.decision.includes('insufficient data')));
  check('weights synthetic: deliberate component mismatch counted',
    synth.report.byType.container.component_mismatch_rows === 1);
  const asReal = validateWeightsCsv(synthText, { real: true });
  check('weights synthetic rejected under --real (never measurements)',
    asReal.errors.length === 16 && asReal.report.note.includes('REJECTED'));
  // Decision rule fires only at n >= 30: 30 synthetic REAL rows
  // at 20 g for bottle (assumed 50 g) must propose the median.
  const header = synthText.split('\n')[0];
  const row = (i) => `REAL,REAL-W${i},2026-01-01,collector,bottle,pet plastic,500 ml,20,20,20,pet plastic:20,photos/bottle/x.jpg,scale,0.1,100,100,`;
  const thirty = validateWeightsCsv([header, ...Array.from({ length: 30 }, (_, i) => row(i))].join('\n'), { real: true });
  check('weights decision at n=30: propose rounded measured median',
    thirty.errors.length === 0
    && thirty.report.byType.bottle.decision.includes('propose changing assumed 50 g to rounded measured median 20 g'));
  const calibFail = validateWeightsCsv([header, row(1).replace(',100,100,', ',100,102,')].join('\n'), { real: true });
  check('calibration failure is an error, not a weighing',
    calibFail.errors.some((e) => e.includes('calibration failed')));
  const weighList = read('eval/collection-kit/weights/weigh-list.md');
  check('weigh list: exact top-material items + plain steps + 0.1 g scale',
    weighList.includes('PET plastic') && weighList.includes('tetra pak')
    && weighList.includes('0.1 g') && weighList.includes('3 times'));
}

console.log(`\ncollection-kit tests: ${passed} passed`);
