// Review point 5: strict photo-verification confidence
// validation. Offline, synthetic verdicts only.
// Run: npx tsx tests/verify-confidence.test.mjs
//
// The decision matrix under test (see verify-outcome.ts):
// - A confidence is usable only as a finite number in 0–1.
//   Finite out-of-range values (85, 1.2, -0.1) are malformed
//   and inconclusive — never clamped into an approval.
// - Approval needs ALL of: match true at 0.85+, code visible
//   and correct, and strong positive physical-scene evidence
//   (physicalScene true at PHYSICAL_SCENE_APPROVAL_CONFIDENCE+).
//   A weak positive or a low-confidence negative scene verdict
//   is inconclusive; a confident negative (false at the scene
//   threshold+) fails.
// - Precedence: unavailable > malformed > confident
//   non-physical > approved > clear no-match > uncertain
//   match/scene > code failure.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  classifyVerifyOutcome,
  classifyMatchOnly,
  isValidConfidence,
  strictConfidence,
  APPROVAL_CONFIDENCE,
  INCONCLUSIVE_FLOOR,
  PHYSICAL_SCENE_APPROVAL_CONFIDENCE,
} from '../src/lib/verify/verify-outcome.ts';
import { parseChallengeVerdict, parseMatchVerdict } from '../src/lib/verify/parse-verdict.ts';

let passed = 0;
const check = (name, cond) => {
  assert(cond, name);
  passed += 1;
  console.log(`ok - ${name}`);
};

// Otherwise-approvable verdict; each case breaks one thing.
const base = {
  projectMatch: true,
  projectMatchConfidence: 0.95,
  codeVisible: true,
  codeOk: true,
  physicalScene: true,
  physicalSceneConfidence: 0.95,
};
const classify = (overrides) => classifyVerifyOutcome({ ...base, ...overrides });

// --- Thresholds are explicit ---
check('scene approval threshold is explicit at 0.85', PHYSICAL_SCENE_APPROVAL_CONFIDENCE === 0.85);
check('match approval threshold 0.85, inconclusive floor 0.5',
  APPROVAL_CONFIDENCE === 0.85 && INCONCLUSIVE_FLOOR === 0.5);

// --- Confidence validity: strict 0–1 finite numbers only ---
for (const good of [0, -0, 0.5, 0.85, 1]) {
  check(`confidence ${good} is valid and passes through`,
    isValidConfidence(good) && strictConfidence(good) === good);
}
for (const bad of [-0.0001, -0.1, -1, 1.0001, 1.2, 85, 100, NaN, Infinity, -Infinity,
  '0.95', '85', true, false, null, undefined, {}, []]) {
  check(`confidence ${String(bad)} is invalid -> NaN, never clamped`,
    !isValidConfidence(bad) && Number.isNaN(strictConfidence(bad)));
}

// --- Malformed confidences: inconclusive, never approval ---
for (const bad of [85, 1.2, 1.0001, -0.1, -1, NaN, Infinity, -Infinity]) {
  const matchBad = classify({ projectMatchConfidence: bad });
  check(`match confidence ${bad} inconclusive/verdict_malformed, no points`,
    matchBad.outcome === 'inconclusive' && matchBad.reasonCode === 'verdict_malformed'
    && !matchBad.isApproved && matchBad.actionType === 'diy_pending');
  const sceneBad = classify({ physicalSceneConfidence: bad });
  check(`scene confidence ${bad} inconclusive/verdict_malformed, no points`,
    sceneBad.outcome === 'inconclusive' && sceneBad.reasonCode === 'verdict_malformed'
    && !sceneBad.isApproved && sceneBad.actionType === 'diy_pending');
  const sceneBadNegative = classify({ physicalScene: false, physicalSceneConfidence: bad });
  check(`negative scene confidence ${bad} malformed, not clamped to a confident failure`,
    sceneBadNegative.outcome === 'inconclusive'
    && sceneBadNegative.reasonCode === 'verdict_malformed');
}
check('both confidences malformed still one inconclusive verdict',
  classify({ projectMatchConfidence: 85, physicalSceneConfidence: -3 }).reasonCode
  === 'verdict_malformed');
check('malformed beats confident non-physical and bad code',
  classify({
    projectMatchConfidence: 85, physicalScene: false,
    physicalSceneConfidence: 0.99, codeOk: false,
  }).outcome === 'inconclusive');
check('malformed beats clear no-match',
  classify({ projectMatch: false, projectMatchConfidence: 0.1, physicalSceneConfidence: 2 })
    .reasonCode === 'verdict_malformed');
check('unavailable beats malformed (outage is not a verdict)',
  classify({ projectMatchConfidence: NaN, verificationUnavailable: true }).outcome
  === 'unavailable');

// --- Scene matrix, everything else approvable ---
for (const conf of [0.85, 0.9, 0.95, 1]) {
  check(`scene true at ${conf} (strong positive) approves`,
    classify({ physicalSceneConfidence: conf }).outcome === 'approved');
}
for (const conf of [0, 0.1, 0.3, 0.49, 0.5, 0.7, 0.849]) {
  const weak = classify({ physicalSceneConfidence: conf });
  check(`scene true at ${conf} (weak positive) inconclusive/scene_uncertain`,
    weak.outcome === 'inconclusive' && weak.reasonCode === 'scene_uncertain'
    && !weak.isApproved && weak.actionType === 'diy_pending');
}
for (const conf of [0, 0.1, 0.3, 0.49, 0.5, 0.7, 0.849]) {
  const lowNegative = classify({ physicalScene: false, physicalSceneConfidence: conf });
  check(`scene false at ${conf} (low-confidence negative) cannot approve, inconclusive`,
    lowNegative.outcome === 'inconclusive' && lowNegative.reasonCode === 'scene_uncertain'
    && !lowNegative.isApproved);
}
for (const conf of [0.85, 0.95, 1]) {
  const screen = classify({ physicalScene: false, physicalSceneConfidence: conf });
  check(`scene false at ${conf} (confident negative) failed/not_physical_scene`,
    screen.outcome === 'failed' && screen.reasonCode === 'not_physical_scene'
    && screen.actionType === 'diy_failed');
}

// --- Match matrix, scene strong and code correct ---
for (const conf of [0.85, 0.95, 1]) {
  check(`match true at ${conf} approves`,
    classify({ projectMatchConfidence: conf }).outcome === 'approved');
}
for (const conf of [0, 0.2, 0.49, 0.5, 0.7, 0.849]) {
  const uncertain = classify({ projectMatchConfidence: conf });
  check(`match true at ${conf} inconclusive/match_uncertain`,
    uncertain.outcome === 'inconclusive' && uncertain.reasonCode === 'match_uncertain');
}
for (const conf of [0, 0.2, 0.49]) {
  const absent = classify({ projectMatch: false, projectMatchConfidence: conf });
  check(`match false at ${conf} failed/project_not_shown`,
    absent.outcome === 'failed' && absent.reasonCode === 'project_not_shown');
}
for (const conf of [0.5, 0.7, 0.849, 0.85, 0.95, 1]) {
  const denied = classify({ projectMatch: false, projectMatchConfidence: conf });
  check(`match false at ${conf} inconclusive (band or contradiction)`,
    denied.outcome === 'inconclusive' && denied.reasonCode === 'match_uncertain');
}

// --- Code matrix, match and scene strong ---
check('code visible + correct approves', classify({}).outcome === 'approved');
check('code visible + wrong failed/code_mismatch',
  classify({ codeOk: false }).reasonCode === 'code_mismatch'
  && classify({ codeOk: false }).outcome === 'failed');
check('code invisible + codeOk claimed failed/code_unreadable (never approves unseen)',
  classify({ codeVisible: false }).reasonCode === 'code_unreadable'
  && !classify({ codeVisible: false }).isApproved);
check('code invisible + wrong failed/code_unreadable',
  classify({ codeVisible: false, codeOk: false }).reasonCode === 'code_unreadable');

// --- Cross-dimension precedence ---
check('uncertain match + uncertain scene inconclusive, reason names both',
  (() => {
    const r = classify({ projectMatchConfidence: 0.7, physicalSceneConfidence: 0.3 });
    return r.outcome === 'inconclusive' && r.reasonCode === 'match_uncertain'
      && r.failureReason.includes('real scene');
  })());
check('strong match + uncertain scene + wrong code inconclusive/scene_uncertain',
  classify({ physicalSceneConfidence: 0.3, codeOk: false }).reasonCode === 'scene_uncertain'
  && classify({ physicalSceneConfidence: 0.3, codeOk: false }).outcome === 'inconclusive');
check('uncertain match + wrong code + strong scene inconclusive',
  classify({ projectMatchConfidence: 0.6, codeVisible: false, codeOk: false }).outcome
  === 'inconclusive');
check('clear no-match + uncertain scene failed/project_not_shown',
  classify({ projectMatch: false, projectMatchConfidence: 0.2, physicalSceneConfidence: 0.3 })
    .reasonCode === 'project_not_shown');
check('clear no-match + confident non-physical failed/not_physical_scene',
  classify({
    projectMatch: false, projectMatchConfidence: 0.2,
    physicalScene: false, physicalSceneConfidence: 0.95,
  }).reasonCode === 'not_physical_scene');
check('uncertain match + confident non-physical failed/not_physical_scene',
  classify({
    projectMatchConfidence: 0.7, physicalScene: false, physicalSceneConfidence: 0.95,
  }).reasonCode === 'not_physical_scene');
check('approved carries null reason/guidance and diy_completed',
  (() => {
    const r = classify({});
    return r.isApproved && r.actionType === 'diy_completed' && r.reasonCode === null
      && r.failureReason === null && r.retryGuidance === null;
  })());

// --- Exhaustive sweep: approval iff every requirement holds ---
{
  const confs = [0, 0.2, 0.49, 0.5, 0.7, 0.849, 0.85, 1, 1.2, 85, -0.1, NaN, Infinity];
  let combos = 0;
  let approvals = 0;
  for (const projectMatch of [true, false]) {
    for (const projectMatchConfidence of confs) {
      for (const codeVisible of [true, false]) {
        for (const codeOk of [true, false]) {
          for (const physicalScene of [true, false]) {
            for (const physicalSceneConfidence of confs) {
              combos += 1;
              const r = classifyVerifyOutcome({
                projectMatch, projectMatchConfidence, codeVisible, codeOk,
                physicalScene, physicalSceneConfidence,
              });
              const shouldApprove =
                projectMatch && isValidConfidence(projectMatchConfidence)
                && projectMatchConfidence >= APPROVAL_CONFIDENCE
                && codeVisible && codeOk
                && physicalScene && isValidConfidence(physicalSceneConfidence)
                && physicalSceneConfidence >= PHYSICAL_SCENE_APPROVAL_CONFIDENCE;
              assert(r.isApproved === shouldApprove,
                `approval mismatch: ${JSON.stringify({
                  projectMatch, projectMatchConfidence, codeVisible, codeOk,
                  physicalScene, physicalSceneConfidence, outcome: r.outcome,
                })}`);
              assert((r.outcome === 'approved') === r.isApproved, 'outcome/isApproved agree');
              assert(r.actionType === (r.outcome === 'approved' ? 'diy_completed'
                : r.outcome === 'failed' ? 'diy_failed' : 'diy_pending'),
              'actionType matches outcome');
              assert((r.reasonCode === null) === r.isApproved, 'reasonCode null iff approved');
              if (!isValidConfidence(projectMatchConfidence)
                || !isValidConfidence(physicalSceneConfidence)) {
                assert(r.outcome === 'inconclusive' && r.reasonCode === 'verdict_malformed',
                  'any malformed confidence is inconclusive/verdict_malformed');
              }
              if (r.isApproved) approvals += 1;
            }
          }
        }
      }
    }
  }
  check(`exhaustive sweep: ${combos} combos, approval exactly when all requirements hold (${approvals} approvals)`,
    combos === 2 * confs.length * 2 * 2 * 2 * confs.length && approvals > 0);
}

// --- Feedback-only classification: same strict validation ---
{
  const cases = [
    [true, 0.85, 'match'], [true, 1, 'match'], [true, 0.849, 'inconclusive'],
    [true, 0.5, 'inconclusive'], [true, 0.49, 'inconclusive'], [true, 0, 'inconclusive'],
    [false, 0, 'no_match'], [false, 0.49, 'no_match'], [false, 0.5, 'inconclusive'],
    [false, 0.85, 'inconclusive'], [false, 1, 'inconclusive'],
  ];
  for (const [verified, conf, expected] of cases) {
    check(`feedback-only verified=${verified} conf=${conf} -> ${expected}`,
      classifyMatchOnly(verified, conf).outcome === expected);
  }
  for (const bad of [85, 1.2, -0.1, NaN, Infinity, -Infinity]) {
    check(`feedback-only conf=${bad} inconclusive for both booleans, never clamped to match`,
      classifyMatchOnly(true, bad).outcome === 'inconclusive'
      && classifyMatchOnly(false, bad).outcome === 'inconclusive');
  }
}

// --- Provider payload parsing: strict end to end ---
{
  const goodPayload = {
    projectMatch: true, projectMatchConfidence: 0.95,
    codeSeen: 'ABC123', codeVisible: true,
    physicalScene: true, physicalSceneConfidence: 0.95,
    feedback: 'Looks complete.',
  };
  const endToEnd = (payload) => {
    const v = parseChallengeVerdict(payload);
    return classifyVerifyOutcome({ ...v, codeOk: v.codeVisible && v.codeSeen === 'ABC123' });
  };
  check('well-formed payload parses and approves', endToEnd(goodPayload).outcome === 'approved');
  check('boundary confidences 0 and 1 parse unchanged',
    parseChallengeVerdict({ ...goodPayload, projectMatchConfidence: 1, physicalSceneConfidence: 0 })
      .projectMatchConfidence === 1);
  for (const [name, payload] of [
    ['percent-scale match confidence 85', { ...goodPayload, projectMatchConfidence: 85 }],
    ['percent-scale scene confidence 95', { ...goodPayload, physicalSceneConfidence: 95 }],
    ['match confidence 1.2', { ...goodPayload, projectMatchConfidence: 1.2 }],
    ['scene confidence -0.1', { ...goodPayload, physicalSceneConfidence: -0.1 }],
    ['string match confidence', { ...goodPayload, projectMatchConfidence: '0.95' }],
    ['boolean match confidence', { ...goodPayload, projectMatchConfidence: true }],
    ['missing match confidence', { ...goodPayload, projectMatchConfidence: undefined }],
    ['missing scene confidence', { ...goodPayload, physicalSceneConfidence: undefined }],
    ['null scene confidence', { ...goodPayload, physicalSceneConfidence: null }],
    ['string projectMatch "true"', { ...goodPayload, projectMatch: 'true' }],
    ['string projectMatch "false"', { ...goodPayload, projectMatch: 'false' }],
    ['missing physicalScene', { ...goodPayload, physicalScene: undefined }],
    ['string physicalScene "true"', { ...goodPayload, physicalScene: 'true' }],
  ]) {
    const r = endToEnd(payload);
    check(`payload with ${name} inconclusive/verdict_malformed, never approved`,
      r.outcome === 'inconclusive' && r.reasonCode === 'verdict_malformed' && !r.isApproved);
  }
  check('payload weak-positive scene (true at 0.3) inconclusive/scene_uncertain',
    endToEnd({ ...goodPayload, physicalSceneConfidence: 0.3 }).reasonCode === 'scene_uncertain');
  check('payload low-confidence negative scene (false at 0.3) inconclusive, never approved',
    endToEnd({ ...goodPayload, physicalScene: false, physicalSceneConfidence: 0.3 }).outcome
    === 'inconclusive');
  check('payload confident negative scene (false at 0.95) failed/not_physical_scene',
    endToEnd({ ...goodPayload, physicalScene: false }).reasonCode === 'not_physical_scene');
  check('codeVisible string "true" does not count as visible',
    parseChallengeVerdict({ ...goodPayload, codeVisible: 'true' }).codeVisible === false);
  check('empty/non-string codeSeen reads as no code, not visible',
    parseChallengeVerdict({ ...goodPayload, codeSeen: '  ' }).codeSeen === null
    && parseChallengeVerdict({ ...goodPayload, codeSeen: 123456 }).codeVisible === false);
  check('non-string feedback falls back to plain default',
    parseChallengeVerdict({ ...goodPayload, feedback: 42 }).feedback === 'No feedback provided');

  check('match payload well-formed passes through',
    parseMatchVerdict({ verified: true, confidence: 0.9, feedback: 'ok' }).confidence === 0.9);
  for (const [name, payload] of [
    ['percent-scale confidence 90', { verified: true, confidence: 90 }],
    ['confidence -0.5', { verified: true, confidence: -0.5 }],
    ['string confidence', { verified: true, confidence: '0.9' }],
    ['missing confidence', { verified: true }],
    ['string verified', { verified: 'true', confidence: 0.9 }],
  ]) {
    const v = parseMatchVerdict(payload);
    check(`match payload with ${name} inconclusive, never a clamped match`,
      classifyMatchOnly(v.verified, v.confidence).outcome === 'inconclusive');
  }
}

// --- Both provider paths use the strict shared parser ---
{
  const route = readFileSync(new URL('../src/app/api/verify/route.ts', import.meta.url), 'utf8');
  const groq = readFileSync(new URL('../src/lib/vision/groq-vision.ts', import.meta.url), 'utf8');
  check('Gemini route parses via shared strict parser, no confidence clamp left',
    route.includes('parseChallengeVerdict') && route.includes('parseMatchVerdict')
    && !route.includes('Math.min(1, Math.max(0, Number(parsed'));
  check('Groq fallback parses via shared strict parser',
    groq.includes('return parseChallengeVerdict(parsed)')
    && groq.includes('return parseMatchVerdict(parsed)'));
}

console.log(`\n${passed} passed total`);
