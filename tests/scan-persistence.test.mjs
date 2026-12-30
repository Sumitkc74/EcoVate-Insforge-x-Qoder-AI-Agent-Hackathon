// Migration-0020 (and friends) fallback: a missing optional
// scans column drops only itself — never unrelated fields —
// and the degraded persistence is exposed, not silent.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
const {
  missingOptionalColumn,
  writeScanRowWithFallback,
  selectScanColumnsWithFallback,
  degradedPersistenceWarning,
  OPTIONAL_SCAN_COLUMN_MIGRATION,
} = await import('../src/lib/scan-persistence.ts');

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const pgrst204 = (column) => ({
  code: 'PGRST204',
  message: `Could not find the '${column}' column of 'scans' in the schema cache`,
});
const pg42703 = (column) => ({
  code: '42703',
  message: `column "${column}" of relation "scans" does not exist`,
});

const fullRow = {
  user_id: 'u1',
  product_name: 'Water bottle',
  materials: ['plastic'],
  diy_ideas: [{ title: 'Planter' }],
  scan_source: 'ai_vision',
  image_hash: 'abc123',
  material_condition: 'clean',
  disposal_recommendation: 'recycle',
  packaging_size_band: 'medium',
  disposal_input: { physical_material: 'plastic', contamination: 'clean', item: 'water bottle', packaging_type: 'bottle' },
};

// --- Only disposal_input missing (0020 not run): every
// unrelated field survives the retry, droppedFields names
// exactly the one column, degradation is exposed.
{
  const attempts = [];
  const outcome = await writeScanRowWithFallback(fullRow, async (row) => {
    attempts.push({ ...row });
    return 'disposal_input' in row
      ? { data: null, error: pgrst204('disposal_input') }
      : { data: { id: 'scan-1' }, error: null };
  });
  assert.equal(outcome.error, null);
  assert.equal(outcome.data.id, 'scan-1');
  assert.deepEqual(outcome.droppedFields, ['disposal_input']);
  assert.equal(outcome.persistenceDegraded, true);
  assert.equal(attempts.length, 2);
  for (const field of ['diy_ideas', 'scan_source', 'image_hash', 'material_condition',
    'disposal_recommendation', 'packaging_size_band']) {
    assert.deepEqual(attempts[1][field], fullRow[field],
      `${field} must not be dropped with disposal_input`);
  }
  assert.ok(!('disposal_input' in attempts[1]));
  assert.match(degradedPersistenceWarning(outcome.droppedFields), /disposal details/);
  assert.equal(OPTIONAL_SCAN_COLUMN_MIGRATION.disposal_input,
    'supabase/migrations/0020_scan_disposal_input.sql');
}

// --- Two columns missing: one drop per error, both named,
// the rest still lands.
{
  const outcome = await writeScanRowWithFallback(fullRow, async (row) => {
    if ('disposal_input' in row) return { data: null, error: pg42703('disposal_input') };
    if ('material_condition' in row) return { data: null, error: pgrst204('material_condition') };
    return { data: { id: 'scan-2', ...row }, error: null };
  });
  assert.equal(outcome.error, null);
  assert.deepEqual(outcome.droppedFields, ['disposal_input', 'material_condition']);
  assert.equal(outcome.data.disposal_recommendation, 'recycle');
  assert.deepEqual(outcome.data.diy_ideas, fullRow.diy_ideas);
}

// --- Nothing missing: single attempt, no degradation, no warning.
{
  let calls = 0;
  const outcome = await writeScanRowWithFallback(fullRow, async (row) => {
    calls += 1;
    return { data: { id: 'scan-3', ...row }, error: null };
  });
  assert.equal(calls, 1);
  assert.deepEqual(outcome.droppedFields, []);
  assert.equal(outcome.persistenceDegraded, false);
  assert.equal(degradedPersistenceWarning([]), null);
}

// --- A non-missing-column error drops nothing, even when it
// mentions an optional column; an unidentifiable 42703 also
// drops nothing (never guess-drop the whole optional set).
{
  const constraint = await writeScanRowWithFallback(fullRow, async () => ({
    data: null,
    error: { code: '23514', message: 'new row violates check constraint on disposal_input' },
  }));
  assert.ok(constraint.error);
  assert.deepEqual(constraint.droppedFields, []);

  let calls = 0;
  const unidentified = await writeScanRowWithFallback(fullRow, async () => {
    calls += 1;
    return { data: null, error: { code: '42703', message: 'column does not exist' } };
  });
  assert.ok(unidentified.error);
  assert.deepEqual(unidentified.droppedFields, []);
  assert.equal(calls, 1, 'no retry when the missing column is not named');

  // A column that was not being written cannot be "dropped".
  assert.equal(missingOptionalColumn(pgrst204('disposal_input'), ['diy_ideas']), null);
  assert.equal(missingOptionalColumn(pg42703('disposal_input'), ['disposal_input']), 'disposal_input');
  assert.equal(missingOptionalColumn(
    { code: '42703', message: 'column scans.disposal_input does not exist' },
    ['disposal_input']), 'disposal_input');
}

// --- Select fallback (dedupe lookup): only the named column
// leaves the list; condition/size/correction fields stay.
{
  const columns = ['id', 'product_name', 'material_condition', 'packaging_size_band',
    'disposal_input', 'corrected_weight_kg', 'corrected_material_breakdown'];
  const seen = [];
  const outcome = await selectScanColumnsWithFallback(columns, async (list) => {
    seen.push(list);
    return list.includes('disposal_input')
      ? { data: null, error: pgrst204('disposal_input') }
      : { data: { id: 'scan-4', material_condition: 'clean' }, error: null };
  });
  assert.equal(outcome.error, null);
  assert.deepEqual(outcome.droppedFields, ['disposal_input']);
  assert.ok(seen[1].includes('material_condition'));
  assert.ok(seen[1].includes('corrected_weight_kg'));
  assert.ok(!seen[1].includes('disposal_input'));
}

// --- Wiring: scan insert/dedupe/retry use the helper and
// expose degraded persistence; the old drop-everything
// destructuring is gone; 0020 is probed for /api/metrics.
{
  const scanRoute = read('src/app/api/scan/route.ts');
  assert.match(scanRoute, /writeScanRowWithFallback\(scanData/);
  assert.match(scanRoute, /selectScanColumnsWithFallback\(/);
  assert.match(scanRoute, /persistenceDegraded: droppedFields\.length > 0/);
  assert.match(scanRoute, /saveWarning: degradedPersistenceWarning\(droppedFields\)/);
  assert.ok(!scanRoute.includes('...fallbackData'),
    'insert fallback must not drop every optional field');
  assert.ok(!/diy_ideas: _dropped/.test(scanRoute));

  const retryRoute = read('src/app/api/scan/retry/route.ts');
  assert.match(retryRoute, /writeScanRowWithFallback\(updatePayload/);
  assert.match(retryRoute, /disposal_input: coordinatorResult\.data!\.disposal_input/);
  assert.match(retryRoute, /persistenceDegraded: droppedFields\.length > 0/);

  const migrationStatus = read('src/lib/migration-status.ts');
  assert.match(migrationStatus, /id: 'scans\.disposal_input'/);
  assert.match(migrationStatus, /0020_scan_disposal_input\.sql/);

  // The warning reaches the user: scan + history pass it
  // through, results shows the partly-saved banner.
  assert.match(read('src/app/scan/page.tsx'), /saveWarning: result\.saveWarning/);
  assert.match(read('src/app/history/page.tsx'), /saveWarning: result\.saveWarning/);
  assert.match(read('src/app/results/page.tsx'), /This scan was only partly saved/);
}

console.log('scan-persistence: all passed');
