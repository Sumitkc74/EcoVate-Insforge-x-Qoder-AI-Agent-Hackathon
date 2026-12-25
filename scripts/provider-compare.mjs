#!/usr/bin/env node
// Compare Gemini vs Groq on the labelled eval fixtures.
//
// DRY RUN BY DEFAULT: prints the plan (labelled fixtures,
// providers, models, call count, key presence as booleans) and
// makes no network calls, reads no key values, spends no quota.
//
// Live run (spends provider quota, capped at 20 fixtures):
//   ECOVATE_PROVIDER_COMPARE_CONFIRM=spend \
//     node scripts/provider-compare.mjs --live [--providers gemini,groq]
//       [--fixtures eval/fixtures.jsonl] [--limit 5] [--out-dir eval]
//       [--pace-ms 6500]
// Selection is stratified round-robin by coarse_class (or first
// labelled material), so a capped run is not one class only.
// Live calls are paced (default 6.5s apart, under Groq's
// 10/minute free-tier limit).
// Keys come from GEMINI_API_KEY / GROQ_API_KEY env only.
// Models default to the app's (GEMINI_MODEL / GROQ_VISION_MODEL
// env, same fallbacks as src/lib/gemini-model.ts and
// src/lib/vision/groq-vision.ts).
// Output: <out-dir>/predictions-<provider>.jsonl with
// {id, packaging_type, materials, provider, model, latency_ms},
// ready for eval/score.mjs. Fixture images must be local files
// (path relative to the fixtures file or absolute).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const live = flag('--live');
const fixturesPath = opt('--fixtures', 'eval/fixtures.jsonl');
const outDir = opt('--out-dir', 'eval');
const limitRaw = Number(opt('--limit', live ? '5' : '20'));
const limit = Number.isFinite(limitRaw) ? Math.min(20, Math.max(1, Math.floor(limitRaw))) : 5;
const paceRaw = Number(opt('--pace-ms', '6500'));
const paceMs = Number.isFinite(paceRaw) ? Math.min(60000, Math.max(0, Math.floor(paceRaw))) : 6500;
const providers = opt('--providers', 'gemini,groq')
  .split(',').map((p) => p.trim().toLowerCase()).filter(Boolean);
const unknown = providers.filter((p) => !['gemini', 'groq'].includes(p));
if (unknown.length || providers.length === 0) {
  console.error(`--providers must be a comma list of gemini,groq (got: ${providers.join(',') || 'none'})`);
  process.exit(2);
}

const MODELS = {
  gemini: process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash',
  groq: process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b',
};
const KEY_ENV = { gemini: 'GEMINI_API_KEY', groq: 'GROQ_API_KEY' };

let fixtures;
try {
  fixtures = readFileSync(fixturesPath, 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l));
} catch (err) {
  console.error(`cannot read fixtures ${fixturesPath}: ${err.message}`);
  process.exit(2);
}
const labelled = fixtures.filter((f) => !f.needs_labelling && (f.label?.packaging_type || f.label?.materials?.length));
// Stratified round-robin: fixtures are grouped by class in the
// file, so a plain slice(0, limit) would benchmark one class.
const groups = new Map();
for (const f of labelled) {
  const key = f.coarse_class || f.label?.materials?.[0] || f.label?.packaging_type || 'unknown';
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(f);
}
const selected = [];
for (let round = 0; selected.length < Math.min(limit, labelled.length); round += 1) {
  for (const rows of groups.values()) {
    if (rows[round] && selected.length < limit) selected.push(rows[round]);
  }
}
const selectedByClass = {};
for (const f of selected) {
  const key = f.coarse_class || f.label?.materials?.[0] || f.label?.packaging_type || 'unknown';
  selectedByClass[key] = (selectedByClass[key] || 0) + 1;
}

const plan = {
  mode: live ? 'live' : 'dry-run',
  fixtures: fixturesPath,
  fixtures_total: fixtures.length,
  labelled: labelled.length,
  selected: selected.length,
  selected_by_class: selectedByClass,
  limit,
  pace_ms: paceMs,
  providers: providers.map((p) => ({
    provider: p,
    model: MODELS[p],
    key_env: KEY_ENV[p],
    key_present: Boolean(process.env[KEY_ENV[p]]),
    calls: selected.length,
    output: join(outDir, `predictions-${p}.jsonl`),
  })),
  total_calls: selected.length * providers.length,
};

if (!live) {
  console.log(JSON.stringify({
    ...plan,
    note: 'Dry run: no network calls, no quota spent. Live needs --live and ECOVATE_PROVIDER_COMPARE_CONFIRM=spend.',
  }, null, 2));
  process.exit(0);
}

if (process.env.ECOVATE_PROVIDER_COMPARE_CONFIRM !== 'spend') {
  console.error('Refusing live run: set ECOVATE_PROVIDER_COMPARE_CONFIRM=spend to spend provider quota.');
  process.exit(2);
}
if (selected.length === 0) {
  console.error('No labelled fixtures selected; label eval/fixtures.jsonl first. Nothing spent.');
  process.exit(2);
}
const missingKeys = providers.filter((p) => !process.env[KEY_ENV[p]]);
if (missingKeys.length) {
  console.error(`Missing key env for: ${missingKeys.map((p) => KEY_ENV[p]).join(', ')}. Nothing spent.`);
  process.exit(2);
}

// Keep in sync with src/lib/vision/material-prompt.ts: trash is a
// positive non-recyclable claim, unknown is an abstention, and
// neither is a default for the other.
const PROMPT =
  'Identify this packaging. First decide: a recyclable material, "trash" ' +
  '(positive evidence it is non-recyclable residual waste, e.g. food-soiled ' +
  'paper/cardboard, tissues, metallised snack wrappers, flexible film, foam, ' +
  'ceramics, inseparable composites), or "unknown" (material cannot be told ' +
  'reliably — never call it trash just because you cannot tell, and never ' +
  'force a recyclable material). Food/grease soaking paper or cardboard is ' +
  'trash with condition "contaminated"; inseparably mixed layers are ' +
  'condition "mixed_materials". Respond ONLY with a JSON object: ' +
  '{"packaging_type": "one of bottle, can, box, jar, bag, pouch, carton, wrapper, tray, tube, other, unknown", ' +
  '"materials": ["material names, e.g. PET plastic, aluminum, glass, cardboard, trash, unknown"], ' +
  '"condition": "clean, contaminated, mixed_materials, or unknown"}. ' +
  'List only materials you can actually see; do not guess.';
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function fixtureImage(fixture) {
  const image = fixture.image;
  if (!image || typeof image !== 'string') return null;
  const path = isAbsolute(image) ? image : resolve(dirname(fixturesPath), image);
  if (!existsSync(path)) return null;
  const mime = MIME[extname(path).toLowerCase()];
  if (!mime) return null;
  return { mime, base64: readFileSync(path).toString('base64') };
}

function parsePrediction(text) {
  const match = typeof text === 'string' ? text.match(/\{[\s\S]*\}/) : null;
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    const materials = Array.isArray(parsed.materials) ? parsed.materials.map(String) : [];
    const uncertain =
      materials.length > 0 &&
      materials.every((m) => ['unknown', 'uncertain'].includes(m.trim().toLowerCase()));
    return {
      packaging_type: String(parsed.packaging_type || '').toLowerCase(),
      materials: uncertain ? [] : materials,
      ...(uncertain ? { uncertain: true } : {}),
      ...(typeof parsed.condition === 'string' ? { condition: parsed.condition } : {}),
    };
  } catch {
    return null;
  }
}

async function callGemini(image) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODELS.gemini}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      signal: AbortSignal.timeout(25000),
      body: JSON.stringify({
        generationConfig: { temperature: 0, maxOutputTokens: 300 },
        contents: [{ parts: [{ text: PROMPT }, { inlineData: { mimeType: image.mime, data: image.base64 } }] }],
      }),
    },
  );
  if (!res.ok) throw new Error(`gemini HTTP ${res.status}`);
  const json = await res.json();
  return parsePrediction(json?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '');
}

async function callGroq(image) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    signal: AbortSignal.timeout(25000),
    body: JSON.stringify({
      model: MODELS.groq,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: PROMPT },
          { type: 'image_url', image_url: { url: `data:${image.mime};base64,${image.base64}` } },
        ],
      }],
      response_format: { type: 'json_object' },
      max_completion_tokens: 300,
      temperature: 0,
    }),
  });
  if (!res.ok) throw new Error(`groq HTTP ${res.status}`);
  const json = await res.json();
  return parsePrediction(json?.choices?.[0]?.message?.content || '');
}

mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let callsMade = 0;
for (const provider of providers) {
  const rows = [];
  for (const fixture of selected) {
    const image = fixtureImage(fixture);
    if (!image) {
      console.error(`skip ${fixture.id}: image is not a readable local jpg/png/webp (${fixture.image})`);
      continue;
    }
    if (callsMade > 0 && paceMs > 0) await sleep(paceMs);
    callsMade += 1;
    const started = Date.now();
    try {
      const pred = provider === 'gemini' ? await callGemini(image) : await callGroq(image);
      if (!pred) {
        rows.push({
          id: fixture.id, packaging_type: null, materials: [],
          provider, model: MODELS[provider],
          latency_ms: Date.now() - started,
          error: 'no parseable prediction',
        });
        console.error(`${provider} ${fixture.id}: no parseable prediction (counted as provider failure)`);
        continue;
      }
      rows.push({
        id: fixture.id,
        ...pred,
        provider,
        model: MODELS[provider],
        latency_ms: Date.now() - started,
      });
    } catch (err) {
      rows.push({
        id: fixture.id, packaging_type: null, materials: [],
        provider, model: MODELS[provider],
        latency_ms: Date.now() - started,
        error: String(err.message || err).slice(0, 200),
      });
      console.error(`${provider} ${fixture.id}: ${err.message} (counted as provider failure)`);
    }
  }
  const out = join(outDir, `predictions-${provider}.jsonl`);
  writeFileSync(out, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  console.log(`${provider}: wrote ${rows.length} predictions to ${out}`);
}
console.log('Score with: node eval/score.mjs eval/fixtures.jsonl <predictions file>');
