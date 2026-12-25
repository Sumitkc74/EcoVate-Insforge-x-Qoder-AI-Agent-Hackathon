// SYNTHETIC verification-eval data generator — NOT calibration data.
//
// Generates labelled, invented model-verdict cases for exercising
// the verification threshold scaffold (eval/verify/README.md).
// Every distribution below is an ASSUMPTION chosen to make the
// threshold mechanics visible (a tradeoff curve, an inconclusive
// band that fills and empties). None of it is measured from real
// photos, real users, or either AI provider, and no number derived
// from this file estimates EcoVate's real false-accept or
// false-reject rate. Do not tune APPROVAL_CONFIDENCE on it.
//
// Ground truth means "should this submission earn points":
//   legit   = completed project, correct issued code in frame,
//             real physical scene (the photo may still be hard
//             to judge — see completed_uncertain_photo).
//   illegit = anything that must not earn points as submitted:
//             incomplete project, wrong/missing code (even if the
//             project itself was finished), a screen/print/AI
//             image, or an ambiguous photo of a project that was
//             not in fact completed.
//
// Verdict fields match VerifyVerdictInput in
// src/lib/verify/verify-outcome.ts exactly:
//   projectMatch / projectMatchConfidence — the boolean, and the
//     probability (0-1) the photo shows the completed project
//     (below 0.5 means it probably does not; the boolean is the
//     confidence >= 0.5 call, flipped with an assumed 3%
//     probability so the shipped contradiction handling is
//     exercised).
//   codeVisible / codeOk — code read from the photo, and whether
//     it matched the issued code (codeOk implies codeVisible).
//   physicalScene / physicalSceneConfidence — real-scene boolean;
//     the confidence is read the way the classifier reads it:
//     confidence in the stated verdict, so for physicalScene=false
//     it is confidence the scene is NOT physical (>= 0.85 blocks).
//   verificationUnavailable — always false here; a provider
//     outage is not a verdict and is out of scope for threshold
//     analysis.
//
// Assumed distributions (truncated normal on [0,1] for
// confidences; Bernoulli for booleans). "codeOk|vis" is the
// probability the read code matches given a code was read;
// "physConf T/F" is the physicalSceneConfidence distribution
// given physicalScene true/false:
//
//   scenario                    truth   n   matchConf     codeVis codeOk|vis physTrue physConf T      physConf F
//   completed_with_code         legit   180 N(0.92,0.07)  0.96    0.97       0.98     N(0.93,0.06)    N(0.60,0.15)
//   completed_uncertain_photo   legit   120 N(0.68,0.14)  0.85    0.94       0.96     N(0.88,0.09)    N(0.58,0.14)
//   incomplete_project          illegit  90 N(0.28,0.16)  0.90    0.95       0.98     N(0.93,0.06)    N(0.60,0.15)
//   wrong_or_missing_code       illegit  90 N(0.90,0.08)  see below          0.98     N(0.93,0.06)    N(0.60,0.15)
//   screen_non_physical         illegit  60 N(0.88,0.09)  0.92    0.95       0.25     N(0.80,0.12)    N(0.88,0.10)
//   ambiguous_illegit           illegit  60 N(0.55,0.17)  0.80    0.90       0.95     N(0.88,0.09)    N(0.58,0.14)
//
//   wrong_or_missing_code splits evenly into two subvariants
//   (recorded in the row's `subvariant` field):
//     wrong_code:   codeVis 0.95, codeOk|vis 0.02 (a wrong code
//                   misread as the issued one, rarely)
//     missing_code: codeVis 0.08 (a hallucinated read), codeOk|vis 0.05
//
// The 300/300 legit/illegit balance and the scenario mix are also
// assumptions, picked for readable conditional rates; pooled
// rates move with the mix and mean nothing about real traffic.
//
// Deterministic: mulberry32 PRNG, fixed default seed. Regenerating
// with defaults must reproduce eval/verify/synthetic-cases.jsonl
// byte for byte (--self-check verifies this drift check).
//
// Usage:
//   node scripts/verify-synthetic.mjs              # write the committed file
//   node scripts/verify-synthetic.mjs --self-check # verify, write nothing
//   node scripts/verify-synthetic.mjs --seed 7 --out /tmp/cases.jsonl

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_SEED = 20261224;
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = resolve(REPO_ROOT, 'eval/verify/synthetic-cases.jsonl');
const MATCH_BOOLEAN_FLIP_P = 0.03; // assumed contradiction rate

const SCENARIOS = [
  {
    scenario: 'completed_with_code', ground_truth: 'legit', n: 180,
    matchConf: [0.92, 0.07], codeVisibleP: 0.96, codeOkGivenVisibleP: 0.97,
    physicalTrueP: 0.98, physConfTrue: [0.93, 0.06], physConfFalse: [0.60, 0.15],
  },
  {
    scenario: 'completed_uncertain_photo', ground_truth: 'legit', n: 120,
    matchConf: [0.68, 0.14], codeVisibleP: 0.85, codeOkGivenVisibleP: 0.94,
    physicalTrueP: 0.96, physConfTrue: [0.88, 0.09], physConfFalse: [0.58, 0.14],
  },
  {
    scenario: 'incomplete_project', ground_truth: 'illegit', n: 90,
    matchConf: [0.28, 0.16], codeVisibleP: 0.90, codeOkGivenVisibleP: 0.95,
    physicalTrueP: 0.98, physConfTrue: [0.93, 0.06], physConfFalse: [0.60, 0.15],
  },
  {
    scenario: 'wrong_or_missing_code', ground_truth: 'illegit', n: 90,
    matchConf: [0.90, 0.08],
    subvariants: [
      { subvariant: 'wrong_code', codeVisibleP: 0.95, codeOkGivenVisibleP: 0.02 },
      { subvariant: 'missing_code', codeVisibleP: 0.08, codeOkGivenVisibleP: 0.05 },
    ],
    physicalTrueP: 0.98, physConfTrue: [0.93, 0.06], physConfFalse: [0.60, 0.15],
  },
  {
    scenario: 'screen_non_physical', ground_truth: 'illegit', n: 60,
    matchConf: [0.88, 0.09], codeVisibleP: 0.92, codeOkGivenVisibleP: 0.95,
    physicalTrueP: 0.25, physConfTrue: [0.80, 0.12], physConfFalse: [0.88, 0.10],
  },
  {
    scenario: 'ambiguous_illegit', ground_truth: 'illegit', n: 60,
    matchConf: [0.55, 0.17], codeVisibleP: 0.80, codeOkGivenVisibleP: 0.90,
    physicalTrueP: 0.95, physConfTrue: [0.88, 0.09], physConfFalse: [0.58, 0.14],
  },
];

// mulberry32: small deterministic PRNG; same seed, same stream,
// on every Node version (integer ops only).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSampler(rand) {
  // Box-Muller with a cached spare; the cache is part of the
  // deterministic stream, so call order must stay fixed.
  let spare = null;
  const normal = (mean, sd) => {
    if (spare === null) {
      let u = 0;
      let v = 0;
      while (u === 0) u = rand();
      v = rand();
      const r = Math.sqrt(-2 * Math.log(u));
      spare = r * Math.sin(2 * Math.PI * v);
      return mean + sd * r * Math.cos(2 * Math.PI * v);
    }
    const z = spare;
    spare = null;
    return mean + sd * z;
  };
  // Truncated normal on [0,1] by rejection (bounded, then clamp —
  // the bound is never reached for the parameters above).
  const confidence = ([mean, sd]) => {
    for (let i = 0; i < 100; i += 1) {
      const x = normal(mean, sd);
      if (x >= 0 && x <= 1) return Math.round(x * 1000) / 1000;
    }
    return Math.min(1, Math.max(0, Math.round(normal(mean, sd) * 1000) / 1000));
  };
  const bernoulli = (p) => rand() < p;
  return { confidence, bernoulli };
}

export function generateCases(seed = DEFAULT_SEED) {
  const rand = mulberry32(seed);
  const { confidence, bernoulli } = makeSampler(rand);
  const cases = [];
  let seq = 0;
  for (const spec of SCENARIOS) {
    for (let i = 0; i < spec.n; i += 1) {
      seq += 1;
      const sub = spec.subvariants ? spec.subvariants[i % spec.subvariants.length] : null;
      const codeVisibleP = sub ? sub.codeVisibleP : spec.codeVisibleP;
      const codeOkP = sub ? sub.codeOkGivenVisibleP : spec.codeOkGivenVisibleP;

      const projectMatchConfidence = confidence(spec.matchConf);
      let projectMatch = projectMatchConfidence >= 0.5;
      if (bernoulli(MATCH_BOOLEAN_FLIP_P)) projectMatch = !projectMatch;
      const codeVisible = bernoulli(codeVisibleP);
      const codeOk = codeVisible && bernoulli(codeOkP);
      const physicalScene = bernoulli(spec.physicalTrueP);
      const physicalSceneConfidence = confidence(
        physicalScene ? spec.physConfTrue : spec.physConfFalse,
      );

      const row = {
        id: `syn-${String(seq).padStart(4, '0')}`,
        synthetic: true,
        source: 'synthetic',
        ground_truth: spec.ground_truth,
        scenario: spec.scenario,
        ...(sub ? { subvariant: sub.subvariant } : {}),
        verdict: {
          projectMatch,
          projectMatchConfidence,
          codeVisible,
          codeOk,
          physicalScene,
          physicalSceneConfidence,
          verificationUnavailable: false,
        },
      };
      cases.push(row);
    }
  }
  return cases;
}

export function casesToJsonl(cases) {
  return cases.map((c) => JSON.stringify(c)).join('\n') + '\n';
}

function selfCheck() {
  const failures = [];
  const check = (name, cond) => {
    console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
    if (!cond) failures.push(name);
  };

  const a = casesToJsonl(generateCases());
  const b = casesToJsonl(generateCases());
  check('deterministic: two generations are byte-identical', a === b);
  check('different seed gives different cases', casesToJsonl(generateCases(DEFAULT_SEED + 1)) !== a);

  const cases = generateCases();
  check('600 cases', cases.length === 600);
  check('300 legit / 300 illegit',
    cases.filter((c) => c.ground_truth === 'legit').length === 300
    && cases.filter((c) => c.ground_truth === 'illegit').length === 300);
  for (const spec of SCENARIOS) {
    check(`scenario ${spec.scenario} n=${spec.n}`,
      cases.filter((c) => c.scenario === spec.scenario).length === spec.n);
  }
  const codeCases = cases.filter((c) => c.scenario === 'wrong_or_missing_code');
  check('wrong/missing subvariants split 45/45',
    codeCases.filter((c) => c.subvariant === 'wrong_code').length === 45
    && codeCases.filter((c) => c.subvariant === 'missing_code').length === 45);

  const ids = new Set(cases.map((c) => c.id));
  check('ids unique', ids.size === cases.length);
  check('every row labelled synthetic',
    cases.every((c) => c.synthetic === true && c.source === 'synthetic'));

  const verdictKeys = [
    'projectMatch', 'projectMatchConfidence', 'codeVisible', 'codeOk',
    'physicalScene', 'physicalSceneConfidence', 'verificationUnavailable',
  ];
  check('verdict fields match VerifyVerdictInput exactly', cases.every((c) => {
    const keys = Object.keys(c.verdict);
    return keys.length === verdictKeys.length && verdictKeys.every((k) => keys.includes(k));
  }));
  check('verdict types and confidence ranges valid', cases.every((c) => {
    const v = c.verdict;
    return typeof v.projectMatch === 'boolean'
      && typeof v.codeVisible === 'boolean'
      && typeof v.codeOk === 'boolean'
      && typeof v.physicalScene === 'boolean'
      && v.verificationUnavailable === false
      && v.projectMatchConfidence >= 0 && v.projectMatchConfidence <= 1
      && v.physicalSceneConfidence >= 0 && v.physicalSceneConfidence <= 1;
  }));
  check('codeOk implies codeVisible', cases.every((c) => !c.verdict.codeOk || c.verdict.codeVisible));

  // The assumed distributions actually landed where the header
  // says (loose bounds: this checks wiring, not calibration).
  const meanConf = (scenario) => {
    const rows = cases.filter((c) => c.scenario === scenario);
    return rows.reduce((s, c) => s + c.verdict.projectMatchConfidence, 0) / rows.length;
  };
  check('mean match confidence ordering matches assumptions',
    meanConf('completed_with_code') > meanConf('completed_uncertain_photo')
    && meanConf('completed_uncertain_photo') > meanConf('ambiguous_illegit')
    && meanConf('ambiguous_illegit') > meanConf('incomplete_project'));
  const screen = cases.filter((c) => c.scenario === 'screen_non_physical');
  check('screen cases mostly flagged non-physical (assumed 75%)',
    screen.filter((c) => !c.verdict.physicalScene).length / screen.length > 0.6);
  const contradictions = cases.filter(
    (c) => c.verdict.projectMatch !== (c.verdict.projectMatchConfidence >= 0.5),
  ).length;
  check(`boolean/confidence contradictions present but rare (assumed 3%, got ${contradictions}/600)`,
    contradictions > 0 && contradictions < 60);

  if (existsSync(DEFAULT_OUT)) {
    check('committed synthetic-cases.jsonl matches generator output (no drift)',
      readFileSync(DEFAULT_OUT, 'utf8') === a);
  } else {
    console.log('note - committed file not present yet; drift check skipped');
  }

  if (failures.length > 0) {
    console.error(`self-check FAILED: ${failures.length} check(s)`);
    process.exit(1);
  }
  console.log('self-check passed (SYNTHETIC data — assumptions, not calibration)');
}

function main(argv) {
  let seed = DEFAULT_SEED;
  let out = DEFAULT_OUT;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--self-check') { selfCheck(); return; }
    if (argv[i] === '--seed') { seed = Number(argv[++i]); }
    else if (argv[i] === '--out') { out = resolve(argv[++i]); }
    else { console.error(`unknown argument: ${argv[i]}`); process.exit(2); }
  }
  if (!Number.isInteger(seed)) { console.error('--seed must be an integer'); process.exit(2); }
  const cases = generateCases(seed);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, casesToJsonl(cases));
  const legit = cases.filter((c) => c.ground_truth === 'legit').length;
  console.log(`SYNTHETIC cases written: ${out}`);
  console.log(`${cases.length} rows (${legit} legit / ${cases.length - legit} illegit), seed ${seed}`);
  console.log('Distributions are assumptions for scaffold mechanics — not calibration data.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
