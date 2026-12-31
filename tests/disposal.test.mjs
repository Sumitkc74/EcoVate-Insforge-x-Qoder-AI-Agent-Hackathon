// Jurisdiction-aware, item-level disposal routing (P0).
// Gold rows: eval/disposal/labels.jsonl (rule-derived from the
// official Seattle/Bellevue/Portland/King County guides). The
// oracle run below is a consistency/regression check that the
// production logic encodes those sourced rules when item +
// jurisdiction are known — not independent accuracy, and not a
// vision score.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const { assessDisposal, assessCanonicalDisposal, parseCanonicalDisposalInput, disposalClarification, disposalClarificationQuestion, applyDisposalClarificationAnswer, disposalJurisdictionForPlace, DISPOSAL_ROUTES, DISPOSAL_RULES, recyclingBenefitStatus } = await import('../src/lib/disposal.ts');
const route = (material, condition, context) =>
  assessDisposal(material, condition, context).disposal_recommendation;

// --- Oracle: all 117 sourced cases, item + jurisdiction given ---
const labels = readFileSync(new URL('../eval/disposal/labels.jsonl', import.meta.url), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));
assert.equal(labels.length, 117);
let routeOk = 0, recOk = 0, falseRecyclable = 0;
for (const row of labels) {
  const pred = assessDisposal(row.physical_material, row.contamination,
    { item: row.item, jurisdiction: row.jurisdiction });
  if (pred.disposal_recommendation === row.gold_route) routeOk++;
  if (pred.recyclable === row.gold_recyclable) recOk++;
  if (pred.recyclable === true && row.gold_recyclable === false) falseRecyclable++;
}
assert.equal(routeOk, 117, `oracle route exact ${routeOk}/117`);
assert.equal(recOk, 117, `oracle recyclable exact ${recOk}/117`);
assert.equal(falseRecyclable, 0);

// --- Same item, different jurisdiction, different route ---
assert.equal(route('cardboard', 'contaminated', { item: 'empty pizza delivery box, grease on cardboard, no food left', jurisdiction: 'portland' }), 'recycle');
assert.equal(route('cardboard', 'contaminated', { item: 'pizza box, food-soiled', jurisdiction: 'seattle' }), 'compost');
assert.equal(route('plastic film', 'clean', { item: 'plastic bag, clean', jurisdiction: 'seattle' }), 'retail_drop_off');
assert.equal(route('plastic film', 'clean', { item: 'plastic bag, clean', jurisdiction: 'king-county' }), 'retail_drop_off');
assert.equal(route('poly-coated paper', 'clean', { item: 'empty paper coffee cup', jurisdiction: 'bellevue' }), 'recycle');
assert.equal(route('poly-coated paper', 'clean', { item: 'empty paper coffee cup', jurisdiction: 'seattle' }), 'check_local_rules');
assert.equal(route('steel', 'clean', { item: 'aerosol can, totally empty', jurisdiction: 'portland' }), 'recycle');
assert.equal(assessDisposal('steel', 'clean', { item: 'aerosol can, completely emptied', jurisdiction: 'king-county' }).recyclable, null);

// --- Hazardous / specialist detection, any jurisdiction ---
for (const [material, item] of [
  ['battery', 'household batteries'],
  ['fluorescent bulb', 'fluorescent light bulb'],
  ['electronics', 'television, end of life'],
  ['chemicals', 'household cleaners/chemicals'],
  ['sharps', 'medical sharps in hard rigid container'],
  [null, 'small propane canister'],
]) {
  assert.equal(route(material, 'clean', { item }), 'specialist_collection', item);
  assert.equal(route(material, null, { item, place: 'Seattle' }), 'specialist_collection', item);
}
assert.equal(route('steel', 'clean', { item: 'aerosol can' }), 'specialist_collection');

// --- Separate compost / general / retail / specialist routes ---
assert.equal(route('paper', 'contaminated', { item: 'napkin, food-soiled', jurisdiction: 'seattle' }), 'compost');
assert.equal(route('paper', 'contaminated', { item: 'napkin, food-soiled' }), 'check_local_rules',
  'no jurisdiction: compost vs general waste is undecided, never a combined route');
assert.equal(route('plastic film', 'clean', { item: 'plastic wrap, clean', jurisdiction: 'king-county' }), 'retail_drop_off');
assert.equal(route('plastic film', 'contaminated', { item: 'plastic bag, dirty', jurisdiction: 'king-county' }), 'general_waste',
  'dirty film is not retail drop-off');
assert.deepEqual([...DISPOSAL_ROUTES],
  ['recycle', 'compost', 'general_waste', 'retail_drop_off', 'specialist_collection', 'check_local_rules', 'unknown']);
assert.equal(route('polystyrene foam', 'clean', { item: 'foam tray', jurisdiction: 'seattle' }), 'general_waste');
assert.equal(route('plastic', 'contaminated', { item: 'dirty plastic food container, food residue inside', jurisdiction: 'seattle' }), 'general_waste');
assert.equal(route('plastic', 'clean', { item: 'zipper bag', jurisdiction: 'seattle' }), 'retail_drop_off');
assert.equal(route('plastic film', 'contaminated', { item: 'plastic bag, dirty', jurisdiction: 'seattle' }), 'general_waste');
assert.equal(route('plastic film', 'unknown', { item: 'plastic bag', jurisdiction: 'seattle' }), 'check_local_rules');
assert.equal(route('trash', 'clean', { item: 'foam packing block', jurisdiction: 'seattle' }), 'specialist_collection');
assert.equal(route('trash', 'clean', { item: 'expanded polystyrene foam packaging insert', jurisdiction: 'seattle' }), 'specialist_collection');
assert.equal(route('polystyrene foam', 'clean', { item: 'foam tray', jurisdiction: 'seattle' }), 'general_waste');
assert.equal(route('polystyrene foam', 'clean', { item: 'packing peanuts', jurisdiction: 'seattle' }), 'general_waste');
assert.equal(route('trash', 'contaminated', { item: 'food scraps', jurisdiction: 'seattle' }), 'compost');
assert.equal(route('trash', 'contaminated', { item: 'banana peel waste', jurisdiction: 'seattle' }), 'compost');
assert.equal(route(null, 'unknown', { item: 'raw potato', jurisdiction: 'seattle' }), 'compost');
assert.equal(route('paper', 'clean', { item: 'paper towel', jurisdiction: 'seattle' }), 'compost');
assert.notEqual(route('plastic', 'contaminated', { item: 'plastic food container', jurisdiction: 'seattle' }), 'compost');

assert.equal(route('plastic', 'contaminated', { item: 'plastic tub with food residue, not rinsed', jurisdiction: 'bellevue' }), 'check_local_rules');

// --- Fail-safe: uncertain/unsupported never recycles ---
for (const [material, condition, context] of [
  ['glass', 'clean', {}],                       // no item form
  ['plastic', 'clean', {}],
  ['paper', 'clean', {}],
  ['cardboard', 'clean', {}],
  ['glass', 'unknown', { item: 'glass bottle' }],
  ['glass', null, { item: 'glass bottle' }],
  ['plastic', 'clean', { item: 'plastic container' }],   // generic form, no jurisdiction
  ['plastic', 'clean', { item: 'plastic bag' }],
  ['ceramic', 'clean', { item: 'ceramic mug' }],
  ['bioplastic', 'clean', { item: 'compostable packaging' }],
  ['mixed plastic', 'clean', {}],
  [null, 'clean', { item: 'mystery object' }],
]) {
  const pred = assessDisposal(material, condition, context);
  assert.notEqual(pred.disposal_recommendation, 'recycle', JSON.stringify([material, condition, context]));
  assert.notEqual(pred.recyclable, true, JSON.stringify([material, condition, context]));
}
// Positively identified clean forms still recycle jurisdiction-blind.
assert.equal(route('glass', 'clean', { item: 'glass jar', packagingType: 'jar' }), 'recycle');
assert.equal(route('cardboard', 'clean', { item: 'Cereal box', packagingType: 'box' }), 'recycle');
assert.equal(route('aluminum', 'clean', { packagingType: 'can' }), 'recycle');
assert.equal(route('plastic', 'clean', { packagingType: 'bottle' }), 'recycle');
assert.equal(route('plastic', 'clean', { packagingType: 'bag' }), 'check_local_rules');
assert.equal(route('plastic', 'clean', { packagingType: 'wrapper' }), 'check_local_rules');

// --- Place resolution through the municipal registry ---
assert.equal(disposalJurisdictionForPlace('Seattle'), 'seattle');
assert.equal(disposalJurisdictionForPlace('98101'), 'seattle');
assert.equal(disposalJurisdictionForPlace('Bellevue, King County'), 'bellevue');
assert.equal(disposalJurisdictionForPlace('King County'), 'king-county');
assert.equal(disposalJurisdictionForPlace('Portland, OR'), 'portland');
assert.equal(disposalJurisdictionForPlace('Portland, Maine'), null);
assert.equal(disposalJurisdictionForPlace('Bellevue, Nebraska'), null);
assert.equal(disposalJurisdictionForPlace('Austin, TX'), null);
assert.equal(route('plastic film', 'clean', { item: 'plastic bag', place: 'King County' }), 'retail_drop_off');

// --- Production wiring: callers pass item/packaging; the
// results page passes the browser-only place ---
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
assert.match(read('src/lib/agents/coordinator-agent.ts'), /disposal_input = \{[\s\S]*?item: \[partialData\.product_name, disposalItemContext\]/);
assert.match(read('src/lib/results-scan.ts'), /parseCanonicalDisposalInput\(scan\.disposal_input\)/);
assert.match(read('src/lib/scan-dedupe.ts'), /parseCanonicalDisposalInput\(stored\.disposal_input\)/);
assert.match(read('src/app/results/page.tsx'), /assessCanonicalDisposal\(effectiveDisposalInput, recycleCity\)/,
  'results page passes the browser-only place as the canonical assessment place');
assert.match(read('src/app/results/page.tsx'), /effectiveDisposal/);

// --- Item 1: material vs local eligibility vs route vs benefit.
// Changing place changes eligibility/route only; inherent
// material recyclability and the benefit basis stay put.
{
  const seattle = assessDisposal('plastic film', 'clean', { item: 'plastic bag, clean', jurisdiction: 'seattle' });
  const king = assessDisposal('plastic film', 'clean', { item: 'plastic bag, clean', jurisdiction: 'king-county' });
  const nowhere = assessDisposal('plastic film', 'clean', { item: 'plastic bag, clean' });
  assert.equal(seattle.material_recyclability, king.material_recyclability);
  assert.equal(seattle.material_recyclability, nowhere.material_recyclability);
  assert.equal(seattle.disposal_recommendation, 'retail_drop_off');
  assert.equal(king.disposal_recommendation, 'retail_drop_off');
  assert.equal(nowhere.local_eligibility, 'unconfirmed');
  assert.equal(seattle.local_eligibility, 'not_accepted_curbside');
  assert.equal(recyclingBenefitStatus(seattle), 'hypothetical_only');
  assert.equal(recyclingBenefitStatus(king), 'hypothetical_only');
  const bottleHere = assessDisposal('glass', 'clean', { item: 'glass bottle', jurisdiction: 'seattle' });
  const bottleNoPlace = assessDisposal('glass', 'clean', { item: 'glass bottle' });
  assert.equal(bottleHere.material_recyclability, 'commonly_recyclable');
  assert.equal(bottleHere.local_eligibility, 'accepted_curbside');
  assert.equal(bottleNoPlace.local_eligibility, 'unconfirmed');
  assert.equal(recyclingBenefitStatus(bottleHere), 'countable_if_recycled');
  // Generic/jurisdiction-blind recycle route: local eligibility
  // is unconfirmed, so the benefit is hypothetical-only even
  // though the route says recycle. Countable needs BOTH
  // confirmed local acceptance and the recycle route.
  assert.equal(bottleNoPlace.disposal_recommendation, 'recycle');
  assert.equal(recyclingBenefitStatus(bottleNoPlace), 'hypothetical_only');
  assert.equal(recyclingBenefitStatus(
    { ...bottleHere, disposal_recommendation: 'check_local_rules' }),
    'hypothetical_only', 'accepted eligibility without recycle route');
  assert.equal(recyclingBenefitStatus(
    { ...bottleNoPlace, material_recyclability: 'unknown' }),
    'hypothetical_only', 'generic recycle route, unsupported material class');
  assert.equal(recyclingBenefitStatus(
    { ...bottleHere, local_eligibility: 'not_accepted_curbside' }),
    'hypothetical_only', 'recycle route but not accepted here');
  // Contaminated cardboard: recyclable material, ineligible item.
  const soiled = assessDisposal('cardboard', 'contaminated', { item: 'pizza box, food-soiled', jurisdiction: 'seattle' });
  assert.equal(soiled.material_recyclability, 'commonly_recyclable');
  assert.equal(soiled.local_eligibility, 'not_accepted_curbside');
  assert.equal(soiled.disposal_recommendation, 'compost');
  assert.equal(recyclingBenefitStatus(soiled), 'hypothetical_only');
  const battery = assessDisposal('battery', 'clean', { item: 'household batteries' });
  assert.equal(battery.material_recyclability, 'specialist_only');
  assert.equal(recyclingBenefitStatus(battery), 'not_applicable');
  // Results page shows the four questions separately.
  const page = read('src/app/results/page.tsx');
  for (const label of ['Material:', 'Local eligibility:', 'Route here:', 'Recycling benefit:', 'Material Recycling Potential']) {
    assert.ok(page.includes(label), `results page missing ${label}`);
  }
}

// --- Item 3: structured rule registry ---
{
  const ids = DISPOSAL_RULES.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'rule ids unique');
  assert.ok(DISPOSAL_RULES.every((r) => r.summary && typeof r.apply === 'function'));
  assert.equal(ids[ids.length - 1], 'unsupported-clean-form', 'fail-safe rule last');
  assert.ok(ids.indexOf('specialist-hazardous') < ids.indexOf('glass-bottles-jars'),
    'safety rules precede clean-form recycling');
  for (const row of labels) {
    const pred = assessDisposal(row.physical_material, row.contamination,
      { item: row.item, jurisdiction: row.jurisdiction });
    assert.ok(ids.includes(pred.rule_id), `${row.id} rule_id ${pred.rule_id}`);
  }
}

// --- Item 4: condition/uncertainty validation, all branches ---
{
  const cases = [
    // [material, condition, context, expectedRoute, expectedRecyclable]
    // Aerosol: negation/contradiction/missing prep never recycles.
    ['steel', 'clean', { item: 'aerosol can, not empty', jurisdiction: 'portland' }, 'specialist_collection', false],
    ['steel', 'clean', { item: 'aerosol can, not emptied', jurisdiction: 'portland' }, 'specialist_collection', false],
    ['steel', 'clean', { item: 'aerosol can, totally empty but still pressurised', jurisdiction: 'portland' }, 'specialist_collection', false],
    ['steel', 'clean', { item: 'aerosol can, empty', jurisdiction: 'portland' }, 'specialist_collection', false],
    ['steel', 'contaminated', { item: 'aerosol can, totally empty, chemical residue', jurisdiction: 'portland' }, 'specialist_collection', false],
    ['steel', 'unknown', { item: 'aerosol can, totally empty', jurisdiction: 'portland' }, 'recycle', true],
    // Lids: missing size, numeric size, dirty big lid, contradictory size.
    ['plastic', 'clean', { item: 'loose plastic lid', jurisdiction: 'bellevue' }, 'check_local_rules', null],
    ['plastic', 'clean', { item: 'loose plastic lid, 4 inches', jurisdiction: 'bellevue' }, 'recycle', true],
    ['plastic', 'clean', { item: 'loose plastic lid, 2 inches', jurisdiction: 'bellevue' }, 'check_local_rules', false],
    ['plastic', 'contaminated', { item: 'loose plastic lid 3 inches or larger, dirty', jurisdiction: 'bellevue' }, 'check_local_rules', false],
    ['plastic', 'unknown', { item: 'loose plastic lid 3 inches or larger', jurisdiction: 'king-county' }, 'check_local_rules', null],
    ['plastic', 'clean', { item: 'loose lid under 3 inches, 4 inches wide', jurisdiction: 'bellevue' }, 'check_local_rules', null],
    // Pizza: food left / unknown condition / missing empty evidence.
    ['cardboard', 'contaminated', { item: 'pizza box, empty, food left', jurisdiction: 'portland' }, 'compost', false],
    ['cardboard', 'unknown', { item: 'empty pizza delivery box, no food left', jurisdiction: 'portland' }, 'check_local_rules', null],
    ['cardboard', 'contaminated', { item: 'pizza box, greasy', jurisdiction: 'portland' }, 'compost', false],
    ['cardboard', 'clean', { item: 'pizza box, food-soiled', jurisdiction: 'seattle' }, 'compost', false],
    // Missing preparation: lid-on glass/carton, paint can prep unknown.
    ['glass', 'clean', { item: 'glass bottle with lid on', jurisdiction: 'portland' }, 'check_local_rules', false],
    ['glass', 'clean', { item: 'glass jar, cap kept on', jurisdiction: 'bellevue' }, 'check_local_rules', false],
    ['poly-coated paper', 'clean', { item: 'food/beverage carton, cap on', jurisdiction: 'portland' }, 'check_local_rules', false],
    ['steel', 'clean', { item: 'metal paint can', jurisdiction: 'portland' }, 'check_local_rules', null],
    ['steel', 'clean', { item: 'metal paint can, paint remaining', jurisdiction: 'portland' }, 'specialist_collection', false],
    // Missing size: scrap metal / rigid plastic / bucket.
    ['steel', 'clean', { item: 'scrap metal', jurisdiction: 'bellevue' }, 'check_local_rules', null],
    ['plastic', 'clean', { item: 'rigid plastic item', jurisdiction: 'bellevue' }, 'check_local_rules', null],
    ['plastic', 'clean', { item: 'plastic bucket', jurisdiction: 'portland' }, 'check_local_rules', null],
    // Wrong material: item name vs physical material disagree.
    ['glass', 'clean', { item: 'plastic bottle' }, 'check_local_rules', null],
    ['plastic', 'clean', { item: 'glass jar' }, 'check_local_rules', null],
    ['cardboard', 'clean', { item: 'metal can' }, 'check_local_rules', null],
    // Uncertain specialist: hedged/unknown hazardous identification.
    ['unknown', 'clean', { item: 'possible battery' }, 'specialist_collection', false],
    [null, 'clean', { item: 'unknown chemical container' }, 'check_local_rules', false],
    [null, 'clean', { item: 'light bulb' }, 'check_local_rules', false],
    ['glass', 'clean', { item: 'fluorescent light bulb' }, 'specialist_collection', false],
    // Contradictory condition on containers.
    ['plastic', 'clean', { item: 'plastic tub, dirty, food residue', jurisdiction: 'seattle' }, 'check_local_rules', false],
    ['plastic', 'contaminated', { item: 'plastic bottle, clean rinsed', jurisdiction: 'seattle' }, 'check_local_rules', null],
    ['glass', 'clean', { item: 'glass bottle, wet and dirty' }, 'check_local_rules', false],
    // Unknown/mixed condition on otherwise-recyclable forms.
    ['aluminum', 'unknown', { item: 'aluminum can' }, 'check_local_rules', null],
    ['cardboard', 'mixed_materials', { item: 'cardboard box' }, 'check_local_rules', false],
    ['bioplastic', 'unknown', { item: "compostable packaging labelled 'Compostable'", jurisdiction: 'seattle' }, 'check_local_rules', false],
    ['paper', 'mixed_materials', { item: 'shredded paper', jurisdiction: 'seattle' }, 'check_local_rules', false],
  ];
  for (const [material, condition, context, expectedRoute, expectedRec] of cases) {
    const pred = assessDisposal(material, condition, context);
    assert.equal(pred.disposal_recommendation, expectedRoute,
      `${JSON.stringify([material, condition, context])} via ${pred.rule_id}`);
    assert.equal(pred.recyclable, expectedRec,
      `${JSON.stringify([material, condition, context])} recyclable`);
  }
  // Uncertainty codes are machine-readable.
  assert.ok(assessDisposal('plastic', 'clean', { item: 'loose plastic lid' })
    .uncertainties.includes('size_unknown'));
  assert.ok(assessDisposal('glass', 'clean', { item: 'plastic bottle' })
    .uncertainties.includes('material_item_mismatch'));
  assert.ok(assessDisposal(null, null, { item: 'mystery object' })
    .uncertainties.includes('material_unknown'));
  assert.ok(assessDisposal('steel', 'clean', { item: 'metal paint can', jurisdiction: 'portland' })
    .uncertainties.includes('preparation_unknown'));
}

// --- Item 12: contradictory / negation / ambiguous names ---
{
  const cases = [
    // Negation: the negated noun is not evidence.
    ['plastic', 'clean', { item: 'plastic bottle, not a battery' }, 'recycle'],
    ['plastic', 'clean', { item: 'battery-free plastic toy container', jurisdiction: 'seattle' }, 'recycle'],
    ['plastic', 'clean', { item: 'glass-free plastic container', jurisdiction: 'seattle' }, 'recycle'],
    ['bioplastic', 'clean', { item: 'non-compostable packaging', jurisdiction: 'seattle' }, 'check_local_rules'],
    ['bioplastic', 'clean', { item: 'compostable packaging, not compostable', jurisdiction: 'seattle' }, 'check_local_rules'],
    // Look-alike / fake material claims are not material evidence.
    ['plastic', 'clean', { item: 'glass-look plastic jar' }, 'check_local_rules'],
    ['plastic', 'clean', { item: 'imitation cardboard box' }, 'check_local_rules'],
    ['unknown', 'clean', { item: 'recyclable-looking container' }, 'check_local_rules'],
    // Ambiguous bare names fail safe.
    ['glass', 'clean', { item: 'glass' }, 'check_local_rules'],
    [null, 'clean', { item: 'can' }, 'unknown'],
    ['plastic', 'clean', { item: 'jar lid' }, 'check_local_rules'],
    // Hedged recyclable claims do not recycle on the hedge alone
    // when the form is otherwise unsupported.
    ['plastic', 'clean', { item: 'possible plastic container' }, 'check_local_rules'],
  ];
  for (const [material, condition, context, expectedRoute] of cases) {
    const pred = assessDisposal(material, condition, context);
    assert.equal(pred.disposal_recommendation, expectedRoute,
      `${JSON.stringify([material, condition, context])} via ${pred.rule_id}`);
    if (expectedRoute !== 'recycle') assert.notEqual(pred.recyclable, true);
  }
}

// --- Item 15: measurable disposal reliability thresholds ---
{
  const { evaluateDisposalThresholds } = await import('../eval/check-disposal-thresholds.mjs');
  const oraclePreds = readFileSync(new URL('../eval/disposal/predictions-assessdisposal-oracle.jsonl', import.meta.url), 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const oracle = evaluateDisposalThresholds(labels, oraclePreds, 'oracle');
  assert.equal(oracle.verdict, 'met');
  assert.equal(oracle.metrics.routeExact, 1);
  assert.equal(oracle.metrics.falseRecyclable, 0);
  assert.equal(oracle.metrics.perRoute.compost.support, 13);
  assert.equal(oracle.metrics.perRoute.retail_drop_off.support, 3);
  // Same rows as "independent" are rejected on provenance:
  // rule-derived oracle labels are not independent human labels.
  assert.equal(evaluateDisposalThresholds(labels, oraclePreds, 'independent').verdict,
    'rejected');
  // A retired combined route value is rejected, never scored.
  const retired = oraclePreds.map((r) => r.id === 'seattle-015'
    ? { ...r, disposal_recommendation: 'compost' + '_or_general_waste' } : r);
  assert.equal(evaluateDisposalThresholds(labels, retired, 'oracle').verdict, 'rejected');
  // One wrong route breaks the oracle regression bar.
  const broken = oraclePreds.map((r) => r.id === 'seattle-015'
    ? { ...r, disposal_recommendation: 'general_waste' } : r);
  const brokenResult = evaluateDisposalThresholds(labels, broken, 'oracle');
  assert.equal(brokenResult.verdict, 'not_met');
  assert.equal(brokenResult.metrics.confusion['compost->general_waste'], 1);
  // Documented CLI invocations as subprocesses (arg parsing:
  // --dataset-kind omitted must not drop the labels path).
  const checker = fileURLToPath(new URL('../eval/check-disposal-thresholds.mjs', import.meta.url));
  const labelsPath = fileURLToPath(new URL('../eval/disposal/labels.jsonl', import.meta.url));
  const predsPath = fileURLToPath(new URL('../eval/disposal/predictions-assessdisposal-oracle.jsonl', import.meta.url));
  const runChecker = (args) => spawnSync(process.execPath, [checker, ...args],
    { encoding: 'utf8' });
  for (const [args, status, verdict] of [
    [[labelsPath, predsPath], 0, 'proposed disposal gates (oracle): met'],
    [[labelsPath, predsPath, '--dataset-kind', 'oracle'], 0, 'proposed disposal gates (oracle): met'],
    [[labelsPath, predsPath, '--dataset-kind', 'independent'], 2, 'REJECTED'],
    [[labelsPath, predsPath, '--enforce'], 0, 'proposed disposal gates (oracle): met'],
    [[labelsPath, predsPath, '--dataset-kind', 'oracle', '--enforce'], 0, 'proposed disposal gates (oracle): met'],
    [[labelsPath, predsPath, '--dataset-kind', 'independent', '--enforce'], 2, 'REJECTED'],
  ]) {
    const r = runChecker(args);
    assert.equal(r.status, status, `checker ${args.join(' ')}: ${r.stderr}`);
    assert.ok((r.stdout + r.stderr).includes(verdict), `checker ${args.join(' ')} stdout: ${r.stdout}`);
  }
  // Missing paths / dangling flag value still refuse with usage.
  for (const args of [[], [labelsPath], [labelsPath, predsPath, '--dataset-kind']]) {
    const r = runChecker(args);
    assert.equal(r.status, 2, `checker ${args.join(' ')}`);
    assert.match(r.stderr, /usage: node eval\/check-disposal-thresholds\.mjs/);
  }
}

// Canonical disposal input: same observations, place-only change.
{
  const input = parseCanonicalDisposalInput({ physical_material: 'plastic', contamination: 'clean', item: 'water bottle, inseparable composite with metal', packaging_type: 'bottle', place: 'Seattle' });
  assert.ok(input && !('place' in input));
  assert.equal(assessCanonicalDisposal(input).disposal_recommendation,
    assessDisposal('plastic', 'clean', { item: input.item, packagingType: 'bottle' }).disposal_recommendation);
  assert.equal(parseCanonicalDisposalInput('nope'), null);
  assert.match(disposalClarificationQuestion(assessDisposal(null, null, {})) ?? '', /made of/);
  assert.equal(disposalClarificationQuestion(assessDisposal('plastic', 'clean', { item: 'water bottle', packagingType: 'bottle', place: 'Seattle' })), null);
}

// Interactive clarification: answers update the recommendation
// locally from the canonical input — no rescan, no AI. Each
// answer kind is exercised through the same apply+reassess path
// the results page uses.
{
  const ask = (input, place, answered = []) =>
    disposalClarification(assessCanonicalDisposal(input, place), answered);
  const answerRoute = (input, kind, option, place) =>
    assessCanonicalDisposal(applyDisposalClarificationAnswer(input, kind, option), place)
      .disposal_recommendation;

  // Condition: unknown-condition bottle is undecided; clean
  // recycles, dirty does not (general waste where sourced).
  const bottle = { physical_material: 'plastic', contamination: 'unknown', item: 'water bottle', packaging_type: 'bottle' };
  assert.equal(ask(bottle).kind, 'condition');
  assert.ok(ask(bottle).options.some((o) => o.id === 'not_sure'));
  assert.equal(answerRoute(bottle, 'condition', 'clean'), 'recycle');
  assert.equal(answerRoute(bottle, 'condition', 'contaminated'), 'check_local_rules');
  assert.equal(answerRoute(bottle, 'condition', 'contaminated', 'Seattle'), 'general_waste');
  // "Not sure" and unknown options change nothing (fail-safe).
  assert.deepEqual(applyDisposalClarificationAnswer(bottle, 'condition', 'not_sure'), bottle);
  assert.deepEqual(applyDisposalClarificationAnswer(bottle, 'condition', 'bogus'), bottle);
  // An answered kind is never re-asked for the same scan.
  assert.equal(ask(bottle, null, ['condition']), null,
    'dirty/unknown bottle with condition answered: no irrelevant separability question');

  // Material: unknown-material bottle; the answer decides, and
  // supersedes a wrong material adjective in the item name.
  const mystery = { physical_material: null, contamination: 'clean', item: 'bottle', packaging_type: 'bottle' };
  assert.equal(ask(mystery).kind, 'material');
  assert.equal(answerRoute(mystery, 'material', 'glass'), 'recycle');
  assert.equal(answerRoute(mystery, 'material', 'plastic'), 'recycle');
  assert.equal(answerRoute(mystery, 'material', 'mixed'), 'check_local_rules');
  assert.equal(answerRoute({ ...mystery, item: 'plastic bottle' }, 'material', 'glass'), 'recycle',
    'user-confirmed material overrides the name adjective, no mismatch deadlock');

  // Separability chains: mixed piece -> parts come apart ->
  // condition question -> clean recycles. Never assumes clean.
  const mixedBox = { physical_material: 'cardboard', contamination: 'mixed_materials', item: 'cardboard box, inseparable composite', packaging_type: 'box' };
  assert.equal(ask(mixedBox).kind, 'separability');
  const separated = applyDisposalClarificationAnswer(mixedBox, 'separability', 'separable');
  assert.equal(separated.contamination, 'unknown');
  assert.equal(ask(separated).kind, 'condition');
  assert.equal(answerRoute(separated, 'condition', 'clean'), 'recycle');
  assert.equal(answerRoute(mixedBox, 'separability', 'mixed_piece'), 'check_local_rules');

  // Size: loose lid in Bellevue flips on the stated width.
  const lid = { physical_material: 'plastic', contamination: 'clean', item: 'loose plastic lid', packaging_type: 'lid' };
  assert.equal(ask(lid, 'Bellevue').kind, 'size');
  assert.equal(answerRoute(lid, 'size', 'wide', 'Bellevue'), 'recycle');
  assert.equal(answerRoute(lid, 'size', 'narrow', 'Bellevue'), 'check_local_rules');

  // Preparation: paint can in Portland flips on empty/dry vs
  // residue left (specialist), never recycling with paint in it.
  const paint = { physical_material: 'steel', contamination: 'clean', item: 'metal paint can', packaging_type: 'can' };
  assert.equal(ask(paint, 'Portland').kind, 'preparation');
  assert.equal(answerRoute(paint, 'preparation', 'empty_dry', 'Portland'), 'recycle');
  assert.equal(answerRoute(paint, 'preparation', 'not_empty', 'Portland'), 'specialist_collection');

  // Settled routes are never second-guessed: a possible hazard
  // stays specialist with no question, whatever is unknown.
  assert.equal(ask({ physical_material: 'battery', contamination: 'unknown', item: 'household batteries', packaging_type: null }), null);
  assert.equal(ask({ physical_material: 'plastic', contamination: 'clean', item: 'water bottle', packaging_type: 'bottle' }, 'Seattle'), null);

  // Results page wiring: answers apply locally (no fetch in the
  // handler), the rescan wording is gone, undo is offered.
  const page = read('src/app/results/page.tsx');
  assert.match(page, /applyDisposalClarificationAnswer\(effectiveDisposalInput, clarification\.kind, optionId\)/);
  assert.match(page, /no new scan needed/);
  assert.match(page, /Undo my answers/);
  assert.ok(!page.includes('correct the details above and scan again'),
    'clarification no longer tells the user to rescan');
}

console.log('disposal: all passed (oracle 117/117 route, 117/117 recyclable, 0 false-recyclable)');
