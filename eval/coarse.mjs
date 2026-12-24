// Coarse material normalisation for TrashNet-style labels.
// TrashNet classes are glass/paper/cardboard/plastic/metal/trash:
// it cannot tell PET from HDPE or aluminium from steel, so
// EcoVate's finer material names collapse to those classes
// before scoring. Anything unmapped stays as-is (scored as its
// own class, never silently counted correct).
const COARSE = new Map([
  ['pet plastic', 'plastic'], ['pet', 'plastic'],
  ['hdpe plastic', 'plastic'], ['hdpe', 'plastic'],
  ['mixed plastic', 'plastic'], ['plastic', 'plastic'],
  ['aluminum', 'metal'], ['aluminium', 'metal'],
  ['steel', 'metal'], ['metal', 'metal'], ['tin', 'metal'],
  ['glass', 'glass'], ['paper', 'paper'], ['cardboard', 'cardboard'],
  ['trash', 'trash'], ['unknown', 'trash'],
]);

export function coarseMaterial(material) {
  const key = String(material ?? '').trim().toLowerCase();
  return COARSE.get(key) ?? key;
}

// Empty set means "no material identified" — TrashNet's trash
// class — so it scores as trash, not as a free exact match.
export function coarseMaterialSet(materials) {
  const set = new Set(
    (Array.isArray(materials) ? materials : []).map(coarseMaterial).filter(Boolean),
  );
  if (set.size === 0) set.add('trash');
  return set;
}

export const TRASHNET_CLASSES = ['glass', 'paper', 'cardboard', 'plastic', 'metal', 'trash'];
