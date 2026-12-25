// Coarse material normalisation for TrashNet-style labels.
// TrashNet classes are glass/paper/cardboard/plastic/metal/trash:
// it cannot tell PET from HDPE or aluminium from steel, so
// EcoVate's finer material names collapse to those classes
// before scoring. Anything unmapped stays as-is (scored as its
// own class, never silently counted correct).
//
// "unknown"/"uncertain" and an empty answer are NOT trash:
// trash is a positive claim that the item is non-recyclable
// residual waste, while unknown/empty means the model did not
// identify a material. Scoring either as trash used to hand
// the model free trash true-positives for abstaining (and for
// provider failures, which also arrive as empty materials).
const COARSE = new Map([
  ['pet plastic', 'plastic'], ['pet', 'plastic'],
  ['hdpe plastic', 'plastic'], ['hdpe', 'plastic'],
  ['mixed plastic', 'plastic'], ['plastic', 'plastic'],
  ['aluminum', 'metal'], ['aluminium', 'metal'],
  ['steel', 'metal'], ['metal', 'metal'], ['tin', 'metal'],
  ['glass', 'glass'], ['paper', 'paper'], ['cardboard', 'cardboard'],
  ['trash', 'trash'], ['landfill', 'trash'],
  ['general waste', 'trash'], ['residual waste', 'trash'],
  ['non-recyclable', 'trash'], ['nonrecyclable', 'trash'],
  ['non recyclable', 'trash'],
  // Abstentions keep their own labels so the confusion matrix
  // shows them distinctly from a trash prediction and from a
  // missing prediction row.
  ['unknown', 'unknown'], ['uncertain', 'uncertain'],
  ['unsure', 'uncertain'], ['not sure', 'uncertain'],
  // Condition claims are not material claims: a contaminated or
  // inseparably mixed item is only "trash" when the model says
  // so (see the vision prompt), so these stay their own classes
  // and show up in the confusion matrix instead of inflating
  // trash recall.
  ['contaminated', 'contaminated'],
  ['mixed materials', 'mixed materials'],
  ['mixed material', 'mixed materials'],
  ['mixed waste', 'mixed materials'],
]);

export function coarseMaterial(material) {
  const key = String(material ?? '').trim().toLowerCase();
  return COARSE.get(key) ?? key;
}

// Empty set means "no material identified" — an abstention /
// missing material, scored as such by eval/score.mjs. It is
// never rewritten to trash.
export function coarseMaterialSet(materials) {
  return new Set(
    (Array.isArray(materials) ? materials : []).map(coarseMaterial).filter(Boolean),
  );
}

export const TRASHNET_CLASSES = ['glass', 'paper', 'cardboard', 'plastic', 'metal', 'trash'];
export const ABSTENTION_CLASSES = ['unknown', 'uncertain'];
