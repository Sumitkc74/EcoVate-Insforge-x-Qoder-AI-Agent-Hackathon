#!/usr/bin/env node
// Eval artifacts manifest: hashes + counts, never the artifacts.
//
// Predictions and TrashNet fixtures/images are gitignored and must
// stay that way (see .gitignore: /eval/data/,
// /eval/fixtures-trashnet*.jsonl, /eval/predictions*.jsonl). This
// script records enough to identify exactly which local files
// produced the numbers in eval/RESULTS.md — SHA-256, byte size,
// row/unique-id/error counts, provider/model tags, fixture class
// counts and seeds — without copying any prediction or fixture
// row into the committed manifest.
//
// Usage (no network, no AI calls, no quota):
//   node scripts/eval-manifest.mjs           # write eval/artifacts-manifest.json
//   node scripts/eval-manifest.mjs --check   # exit 1 if local files drift from it
//   node scripts/eval-manifest.mjs --stdout  # print instead of writing
//
// --check ignores repository.head_at_generation (it necessarily
// predates the commit that adds the manifest) and compares
// everything else. A missing gitignored file is reported as
// present:false, not an error: a fresh clone has no predictions,
// and the manifest is how that clone knows what it is missing.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "eval", "artifacts-manifest.json");
const args = new Set(process.argv.slice(2));
for (const a of args) {
  if (!["--check", "--stdout"].includes(a)) {
    console.error(`unknown argument: ${a}`);
    process.exit(2);
  }
}

function git(...argv) {
  try {
    return execFileSync("git", argv, { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}
const tracked = new Set((git("ls-files", "eval", "scripts/eval-manifest.mjs") ?? "").split("\n").filter(Boolean));
const ignored = (rel) => git("check-ignore", "-q", rel) !== null;

function countBy(rows, keyFn) {
  const out = {};
  for (const r of rows) {
    const k = keyFn(r);
    if (k === null || k === undefined) continue;
    out[k] = (out[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

function describe(rel) {
  const abs = join(ROOT, rel);
  const base = { path: rel, tracked_by_git: tracked.has(rel), gitignored: ignored(rel) };
  if (!existsSync(abs)) return { ...base, present: false };
  const buf = readFileSync(abs);
  const entry = {
    ...base,
    present: true,
    bytes: buf.length,
    sha256: createHash("sha256").update(buf).digest("hex"),
  };
  if (rel.endsWith(".jsonl")) {
    const lines = buf.toString("utf8").split("\n").filter((l) => l.trim() !== "");
    const rows = [];
    let bad = 0;
    for (const line of lines) {
      try { rows.push(JSON.parse(line)); } catch { bad += 1; }
    }
    const ids = rows.map((r) => r.id).filter((v) => typeof v === "string");
    entry.jsonl = {
      rows: rows.length,
      unparseable_rows: bad,
      unique_ids: new Set(ids).size,
      duplicate_id_rows: ids.length - new Set(ids).size,
    };
    const providerModel = countBy(rows, (r) =>
      r.provider || r.model ? `${r.provider ?? "(none)"}/${r.model ?? "(none)"}` : null);
    if (Object.keys(providerModel).length) entry.jsonl.provider_model_counts = providerModel;
    const errorRows = rows.filter((r) => r.error).length;
    if (errorRows || rel.includes("predictions")) entry.jsonl.error_rows = errorRows;
    if (rows.some((r) => "materials" in r)) {
      entry.jsonl.empty_materials_rows = rows.filter((r) => !r.materials?.length).length;
    }
    const coarse = countBy(rows, (r) => r.coarse_class);
    if (Object.keys(coarse).length) entry.jsonl.coarse_class_counts = coarse;
    const seeds = countBy(rows, (r) => (r.sample_seed === undefined ? null : String(r.sample_seed)));
    if (Object.keys(seeds).length) entry.jsonl.sample_seeds = seeds;
    const datasets = countBy(rows, (r) => r.dataset);
    if (Object.keys(datasets).length) entry.jsonl.dataset_counts = datasets;
    entry._ids = new Set(ids); // stripped before output
  }
  return entry;
}

// Inventory: committed eval files + gitignored fixtures/predictions
// found on disk + the two files this tooling adds. eval/data/
// (downloaded images) is deliberately not hashed file-by-file;
// the fixture hashes pin the sample, trashnet-manifest.json pins
// the source.
const evalFiles = readdirSync(join(ROOT, "eval"), { withFileTypes: true })
  .filter((d) => d.isFile())
  .map((d) => `eval/${d.name}`);
const verifyFiles = existsSync(join(ROOT, "eval", "verify"))
  ? readdirSync(join(ROOT, "eval", "verify")).map((n) => `eval/verify/${n}`)
  : [];
const inventory = [...new Set([
  ...evalFiles, ...verifyFiles,
  "eval/artifacts-manifest.json", // self-reference: present:false on first run
  "scripts/eval-manifest.mjs",
])].filter((p) => p !== "eval/artifacts-manifest.json").sort();

const files = inventory.map(describe);
const byPath = new Map(files.map((f) => [f.path, f]));

// What eval/RESULTS.md itself claims: models, seeds, files, and
// (currently) no commit ids at all. Extracted, not assumed.
const resultsText = readFileSync(join(ROOT, "eval", "RESULTS.md"), "utf8");
const uniq = (re) => [...new Set([...resultsText.matchAll(re)].map((m) => m[0]))].sort();
const resultsDoc = {
  path: "eval/RESULTS.md",
  models_mentioned: uniq(/`(?:gemini-[a-z0-9.-]+|qwen\/[a-z0-9.-]+)`/g).map((s) => s.replaceAll("`", "")),
  datasets_mentioned: ["trashnet"],
  sample_seeds_mentioned: uniq(/seed[ =](\d+)/g).map((s) => Number(s.replace(/\D+/g, ""))),
  fixture_files_mentioned: uniq(/fixtures-[a-z-]+\.jsonl/g),
  prediction_files_mentioned: uniq(/predictions-[a-z0-9-]+\.jsonl/g),
  commit_ids_mentioned: uniq(/\b[0-9a-f]{40}\b/g),
  commit_note:
    "eval/RESULTS.md records no deployed-code commit id for any run. " +
    "repository.results_last_commit below is only the last commit that " +
    "touched the results doc; it does not identify the prompt that ran. " +
    "Future runs must record the deployed commit (docs/eval/artifacts-manifest.md).",
};

// Runs as published in RESULTS.md, mapped to their artifacts.
// attempted_in_results is the published denominator; the warning
// fires when the local predictions file no longer matches it
// (e.g. a resumed partial run) so stale numbers cannot be quoted
// against a changed file.
const RUNS = [
  { run: "Gemini held-out 300 (fixed prompt)", date: "2026-12-25", model: "gemini-3.5-flash-lite",
    dataset: "trashnet", sample_seed: 20261225, attempted_in_results: 300,
    fixtures: "eval/fixtures-trashnet-heldout.jsonl", predictions: "eval/predictions-gemini-heldout.jsonl" },
  { run: "Gemini 300 (development sample, old prompt)", date: "2026-12-24/25", model: "gemini-3.5-flash-lite",
    dataset: "trashnet", sample_seed: 42, attempted_in_results: 300,
    fixtures: "eval/fixtures-trashnet.jsonl", predictions: "eval/predictions-gemini-300.jsonl" },
  { run: "Groq 300 (partial, do not quote as final)", date: "2026-12-29–2027-01-01", model: "qwen/qwen3.8-27b",
    dataset: "trashnet", sample_seed: 42, attempted_in_results: 238,
    fixtures: "eval/fixtures-trashnet.jsonl", predictions: "eval/predictions-groq-300.jsonl" },
  { run: "Gemini smoke 20 (superseded)", date: "2026-12-24", model: "gemini-3.5-flash-lite",
    dataset: "trashnet", sample_seed: 42, attempted_in_results: 20,
    fixtures: "eval/fixtures-trashnet.jsonl", predictions: "eval/predictions-gemini.jsonl" },
  { run: "Groq smoke 20 (reliability only)", date: "2026-12-24", model: "qwen/qwen3.8-27b",
    dataset: "trashnet", sample_seed: 42, attempted_in_results: 20,
    fixtures: "eval/fixtures-trashnet.jsonl", predictions: "eval/predictions-groq.jsonl" },
];

const warnings = [];
const runs = RUNS.map((r) => {
  const pred = byPath.get(r.predictions);
  const fix = byPath.get(r.fixtures);
  const localRows = pred?.present ? pred.jsonl.rows : null;
  const matches = localRows === r.attempted_in_results;
  if (pred?.present && !matches) {
    warnings.push(
      `${r.run}: eval/RESULTS.md reports ${r.attempted_in_results} attempted rows but ` +
      `${r.predictions} now has ${localRows} rows. The published numbers do not ` +
      `describe the current file; re-score and update RESULTS.md before quoting either.`);
  }
  if (!pred?.present) warnings.push(`${r.run}: ${r.predictions} not present locally (gitignored); hash in this manifest is the only identifier.`);
  return {
    ...r,
    fixtures_present: Boolean(fix?.present),
    fixtures_rows: fix?.present ? fix.jsonl.rows : null,
    fixtures_sha256: fix?.sha256 ?? null,
    predictions_present: Boolean(pred?.present),
    predictions_rows_local: localRows,
    predictions_sha256: pred?.sha256 ?? null,
    predictions_rows_match_results: matches,
    deployed_commit: null, // not recorded in RESULTS.md; see commit_note
  };
});

const devIds = byPath.get("eval/fixtures-trashnet.jsonl")?._ids ?? new Set();
const heldIds = byPath.get("eval/fixtures-trashnet-heldout.jsonl")?._ids ?? new Set();
const overlap = [...devIds].filter((id) => heldIds.has(id)).length;
if (devIds.size && heldIds.size && overlap !== 0) {
  warnings.push(`Fixture overlap: ${overlap} ids appear in both seed-42 and held-out fixtures; held-out claim is void until regenerated disjoint.`);
}
for (const f of files) delete f._ids;

const manifest = {
  schema: "ecovate-eval-artifacts-manifest/v1",
  purpose:
    "Identify eval artifacts by hash and count. Contains no prediction rows, " +
    "no fixture rows and no images; predictions/fixtures stay gitignored.",
  regenerate: "node scripts/eval-manifest.mjs",
  check: "node scripts/eval-manifest.mjs --check",
  repository: {
    head_at_generation: git("rev-parse", "HEAD"),
    results_last_commit: git("log", "-1", "--format=%H", "--", "eval/RESULTS.md"),
    results_last_commit_subject: git("log", "-1", "--format=%s", "--", "eval/RESULTS.md"),
  },
  results_doc: resultsDoc,
  fixture_overlap_dev_vs_heldout_ids: devIds.size && heldIds.size ? overlap : null,
  runs,
  files,
  warnings,
};

const rendered = JSON.stringify(manifest, null, 2) + "\n";

if (args.has("--stdout")) {
  process.stdout.write(rendered);
} else if (args.has("--check")) {
  if (!existsSync(OUT)) { console.error("eval/artifacts-manifest.json missing; run: node scripts/eval-manifest.mjs"); process.exit(1); }
  const committed = JSON.parse(readFileSync(OUT, "utf8"));
  const strip = (m) => { const c = structuredClone(m); delete c.repository.head_at_generation; return JSON.stringify(c); };
  if (strip(committed) === strip(manifest)) {
    console.log("eval manifest check: OK (hashes/counts match local artifacts)");
    for (const w of warnings) console.log(`warning: ${w}`);
  } else {
    console.error("eval manifest check: DRIFT — local artifacts differ from eval/artifacts-manifest.json.");
    console.error("Re-run `node scripts/eval-manifest.mjs`, review the diff, and update eval/RESULTS.md if a published run changed.");
    for (const w of warnings) console.error(`warning: ${w}`);
    process.exit(1);
  }
} else {
  writeFileSync(OUT, rendered);
  console.log(`wrote ${relative(ROOT, OUT)} (${files.length} files, ${runs.length} runs)`);
  for (const r of runs) {
    console.log(`  ${r.run}: predictions ${r.predictions_rows_local ?? "absent"} rows local / ${r.attempted_in_results} in RESULTS.md`);
  }
  for (const w of warnings) console.log(`warning: ${w}`);
}
