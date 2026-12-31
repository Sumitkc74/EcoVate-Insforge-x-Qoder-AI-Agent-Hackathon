// Paper item form (2026-12-30): both vision prompts now ask
// for the physical item form; parser + disposal engine route
// recognised clean paper forms to recycling while tissue /
// coated / formless paper stay fail-safe check-local.
import assert from 'node:assert';
const {
  buildMaterialGuessPrompt, buildPackagingVisionPrompt,
  parsePhysicalObservation, MATERIAL_PROMPT_VERSION,
} = await import('../src/lib/vision/material-prompt.ts');
const { assessDisposal } = await import('../src/lib/disposal.ts');

assert.equal(MATERIAL_PROMPT_VERSION, 'disposal-guidance-v2-item-form');
for (const prompt of [
  buildMaterialGuessPrompt(['paper', 'trash'], ['box']),
  buildPackagingVisionPrompt(),
]) {
  assert.match(prompt, /"item"/);
  assert.match(prompt, /newspaper, magazine, mail, office paper/);
  assert.match(prompt, /do not guess a form from the material alone/);
}

const MATERIALS = ['glass', 'paper', 'cardboard', 'trash'];
const PACKAGING = ['bottle', 'box', 'wrapper'];
const routeFor = (item) => {
  const obs = parsePhysicalObservation(
    { material: 'paper', packaging_type: 'unknown', item, condition: 'clean' },
    MATERIALS, PACKAGING);
  return { obs, a: assessDisposal(obs.primary_material, obs.condition,
    { item: obs.item, packagingType: obs.packaging_type }) };
};

for (const item of ['newspaper pages', 'magazine', 'mail envelope',
  'office paper sheet']) {
  const { obs, a } = routeFor(item);
  assert.equal(obs.item, item);
  assert.equal(a.disposal_recommendation, 'recycle', item);
  assert.equal(a.rule_id, 'paper-forms', item);
}
for (const item of ['tissue', 'paper towel', 'napkin', 'receipt',
  'coated paper', 'shiny coated paper', 'unknown', '']) {
  const { a } = routeFor(item);
  assert.equal(a.disposal_recommendation, 'check_local_rules',
    `${item || '(empty)'} must stay fail-safe`);
  assert.ok(a.uncertainties.includes('form_unknown')
    || a.uncertainties.includes('jurisdiction_unknown'), item);
}
assert.equal(routeFor('unknown').obs.item, null,
  '"unknown" form parses to null, never a guessed form');
console.log('paper-item-form: all checks passed');
