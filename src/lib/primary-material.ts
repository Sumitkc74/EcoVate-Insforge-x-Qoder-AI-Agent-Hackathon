/**
 * Order-independent primary (dominant) material derivation.
 * Array order from a vision model is not evidence of dominance:
 * [PET, paper label] and [paper, PET] are the same bottle and
 * must price/dispose identically. Derivation is deterministic:
 * packaging-type affinity first (the structural material of
 * that packaging), then a fixed structural rank, then name.
 * An explicit primary_material from the model/user, when
 * present in the list, wins — see derivePrimaryMaterial arg.
 */
const AFFINITY: Record<string, RegExp[]> = {
  bottle: [/glass/i, /\bpet\b|plastic/i, /metal|alumin|steel/i, /cardboard|paper/i],
  jar: [/glass/i, /plastic/i, /metal|steel/i, /paper/i],
  can: [/alumin/i, /steel|tin/i, /metal/i, /paper/i, /plastic/i],
  box: [/cardboard|corrugated/i, /paper/i, /plastic/i],
  bag: [/plastic|hdpe|ldpe|film/i, /paper/i, /cardboard/i],
  carton: [/tetra|lined|aseptic/i, /cardboard/i, /paper/i, /plastic/i],
  wrapper: [/plastic|film|metallis/i, /alumin|metal/i, /paper/i],
  container: [/plastic/i, /glass/i, /metal|alumin|steel/i, /cardboard|paper/i],
};
const STRUCTURAL = [/glass/i, /alumin|steel|metal/i, /cardboard/i, /plastic|pet|hdpe|ldpe/i, /paper/i];

export function derivePrimaryMaterial(
  materials: readonly string[] | null | undefined,
  packagingType?: string | null,
  explicitPrimary?: string | null,
): string | null {
  const list = [...new Set((materials ?? [])
    .filter((m): m is string => typeof m === 'string' && m.trim() !== '')
    .map((m) => m.trim()))];
  if (list.length === 0) return null;
  if (explicitPrimary) {
    const hit = list.find((m) => m.toLowerCase() === explicitPrimary.trim().toLowerCase());
    if (hit) return hit;
  }
  const patterns = AFFINITY[(packagingType ?? '').trim().toLowerCase()] ?? STRUCTURAL;
  const rank = (m: string) => {
    const i = patterns.findIndex((re) => re.test(m));
    return i === -1 ? patterns.length : i;
  };
  return [...list].sort((a, b) =>
    rank(a) - rank(b) || a.toLowerCase().localeCompare(b.toLowerCase()))[0];
}

/**
 * Assumed composition when proportions are unknown: the derived
 * primary material dominates (a can's paper label is not half
 * the can). Shares are a labelled assumption, not measured:
 * 2 materials 85/15, 3 materials 70/20/10, 4+ primary 60 and
 * the rest split evenly. User-corrected shares override this.
 */
export function dominantShareBreakdown(
  materials: readonly string[] | null | undefined,
  packagingType?: string | null,
): { material: string; percentage: number }[] {
  const list = [...new Set((materials ?? [])
    .filter((m): m is string => typeof m === 'string' && m.trim() !== '')
    .map((m) => m.trim()))];
  if (list.length === 0) return [];
  if (list.length === 1 && list[0].toLowerCase() === 'mixed plastic') return [];
  if (list.length === 1) return [{ material: list[0], percentage: 100 }];
  const primary = derivePrimaryMaterial(list, packagingType)!;
  const others = list.filter((m) => m !== primary)
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  const primaryShare = list.length === 2 ? 85 : list.length === 3 ? 70 : 60;
  const rest = 100 - primaryShare;
  const each = Math.floor((rest / others.length) * 100) / 100;
  const rows = others.map((material) => ({ material, percentage: each }));
  const used = primaryShare + each * others.length;
  rows[0].percentage = Math.round((rows[0].percentage + (100 - used)) * 100) / 100;
  return [{ material: primary, percentage: primaryShare }, ...rows];
}
