#!/usr/bin/env node
/**
 * Coverage report for the local regression suite, with no extra
 * dependency: Node's built-in V8 coverage (NODE_V8_COVERAGE) records
 * which functions and ranges ran, and this script summarises the
 * files under src/.
 *
 *   node scripts/coverage.mjs
 *
 * It runs `tests/regression.test.mjs` through tsx (the same way
 * `npm test` does), writes the raw V8 output to coverage/raw/
 * (git-ignored), and prints per-file function coverage. Only
 * function coverage is reported: tsx transpiles the TypeScript, so
 * V8's byte ranges point into the transpiled output, not the .ts
 * source, and a line percentage derived from them would be wrong.
 * Exits with the test suite's exit code.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rawDir = path.join(root, 'coverage', 'raw');
rmSync(rawDir, { recursive: true, force: true });
mkdirSync(rawDir, { recursive: true });

const tsxBin = path.join(root, 'node_modules', '.bin', 'tsx');
const command = existsSync(tsxBin) ? tsxBin : 'npx';
const args = existsSync(tsxBin)
  ? ['tests/regression.test.mjs']
  : ['tsx', 'tests/regression.test.mjs'];

const run = spawnSync(command, args, {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, NODE_V8_COVERAGE: rawDir },
});
if (run.error) {
  console.error(`Could not run the test suite: ${run.error.message}`);
  process.exit(1);
}

// Merge every coverage file: a file may appear in several entries
// (one per process), so keep the best count seen per range.
const srcPrefix = pathToFileURL(path.join(root, 'src') + path.sep).href;
const byFile = new Map();
for (const name of readdirSync(rawDir)) {
  if (!name.endsWith('.json')) continue;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path.join(rawDir, name), 'utf8'));
  } catch {
    continue;
  }
  for (const entry of parsed.result ?? []) {
    if (!entry.url?.startsWith(srcPrefix)) continue;
    const file = decodeURIComponent(entry.url.slice(pathToFileURL(root + path.sep).href.length));
    const record = byFile.get(file) ?? { functions: new Map() };
    for (const fn of entry.functions ?? []) {
      const key = `${fn.functionName}|${fn.ranges?.[0]?.startOffset}`;
      const covered = (fn.ranges ?? []).some((range) => range.count > 0);
      record.functions.set(key, (record.functions.get(key) ?? false) || covered);
    }
    byFile.set(file, record);
  }
}

if (byFile.size === 0) {
  console.error('No coverage for src/ was recorded. Did the tests import any src files?');
  process.exit(run.status ?? 1);
}

let totalFunctions = 0;
let coveredFunctions = 0;
console.log('\nCoverage (src files the regression suite loaded):');
for (const [file, record] of [...byFile.entries()].sort()) {
  const functions = record.functions.size;
  const covered = [...record.functions.values()].filter(Boolean).length;
  totalFunctions += functions;
  coveredFunctions += covered;
  const fnPercent = functions ? ((covered / functions) * 100).toFixed(1) : '100.0';
  console.log(`  ${file}: ${covered}/${functions} functions (${fnPercent}%)`);
}
console.log(
  `  Total: ${coveredFunctions}/${totalFunctions} functions ` +
    `(${totalFunctions ? ((coveredFunctions / totalFunctions) * 100).toFixed(1) : '100.0'}%) ` +
    'in the src files the suite loaded. Files it never imports are not listed.',
);
console.log(`Raw V8 coverage: ${path.relative(root, rawDir)}/`);

// Publish a dated snapshot to docs/coverage.md so the number is
// visible without running anything. It is a snapshot of this run
// only — the date and the loaded-files caveat travel with it.
const rows = [...byFile.entries()].sort().map(([file, record]) => {
  const functions = record.functions.size;
  const covered = [...record.functions.values()].filter(Boolean).length;
  const pct = functions ? ((covered / functions) * 100).toFixed(1) : '100.0';
  return `| \`${file}\` | ${covered}/${functions} | ${pct}% |`;
});
const totalPct = totalFunctions ? ((coveredFunctions / totalFunctions) * 100).toFixed(1) : '100.0';
writeFileSync(
  path.join(root, 'docs', 'coverage.md'),
  [
    '# Test coverage',
    '',
    `Snapshot from \`node scripts/coverage.mjs\` on ${new Date().toISOString().slice(0, 10)}.`,
    'Function coverage only, for the `src/` files the regression',
    'suite (`tests/regression.test.mjs`) actually loaded. Files it',
    'never imports are not listed and are not covered by this',
    'number; line coverage is not reported (see the script header',
    'for why). Re-run the script to refresh this file.',
    '',
    '| File | Functions covered | % |',
    '| --- | --- | --- |',
    ...rows,
    '',
    `**Total: ${coveredFunctions}/${totalFunctions} functions (${totalPct}%)** in the loaded files.`,
    '',
  ].join('\n'),
);
console.log('Published docs/coverage.md');

process.exit(run.status ?? 0);
