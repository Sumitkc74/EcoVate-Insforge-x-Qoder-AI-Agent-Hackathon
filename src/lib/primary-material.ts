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

export interface MaterialShare {
  material: string;
  percentage: number;
}

export type MaterialCompositionBasis = 'estimated' | 'user_corrected' | 'unknown';

export interface MaterialComposition {
  breakdown: MaterialShare[];
  basis: MaterialCompositionBasis;
  /** True only for the assumed split; a correction is the user's. */
  estimated: boolean;
  /** Plain-English uncertainty note for API/UI display. */
  note: string;
}

/** Plain uncertainty wording, shared by every API and screen. */
export function materialCompositionNote(
  basis: MaterialCompositionBasis,
  materialCount = 0,
): string {
  if (basis === 'user_corrected') {
    return 'This split comes from your correction. EcoVate did not measure it.';
  }
  if (basis === 'unknown') {
    return 'Material split unknown, so no shares are shown.';
  }
  if (materialCount <= 1) {
    return 'Estimated split, not measured. Only one material was detected, so it is counted as 100%; small parts may be missing.';
  }
  return 'Estimated split, not measured. The main material is counted as most of the item, so the real shares may differ — you can correct them below.';
}

function cleanMaterials(
  materials: readonly string[] | null | undefined,
): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const material of materials ?? []) {
    if (typeof material !== 'string' || material.trim() === '') continue;
    const trimmed = material.trim();
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(trimmed);
  }
  return list;
}

/**
 * Scale shares to sum to exactly 100 (2dp). The one normalizer
 * for user-corrected shares (server validation and the results
 * page preview), so the preview cannot drift from what saves.
 * Invalid input (empty, negative, non-finite, all zero) is [].
 */
export function normalizeMaterialShares(
  shares: readonly MaterialShare[] | null | undefined,
): MaterialShare[] {
  const rows = (shares ?? []).filter(
    (row) => row && typeof row.material === 'string' && row.material.trim() !== '',
  );
  if (rows.length === 0) return [];
  if (rows.some((row) => !Number.isFinite(row.percentage) || row.percentage < 0)) return [];
  const sum = rows.reduce((total, row) => total + row.percentage, 0);
  if (sum <= 0) return [];
  const normalized = rows.map((row) => ({
    material: row.material.trim(),
    percentage: Math.round((row.percentage / sum) * 10000) / 100,
  }));
  const drift = Math.round((100 - normalized.reduce((t, r) => t + r.percentage, 0)) * 100) / 100;
  if (drift !== 0) {
    const largest = normalized.reduce(
      (best, row, i) => (row.percentage > normalized[best].percentage ? i : best), 0,
    );
    normalized[largest].percentage =
      Math.round((normalized[largest].percentage + drift) * 100) / 100;
  }
  return normalized;
}

/**
 * THE material composition for a scan: research agent, points,
 * recycling/upcycle potentials and every API all read shares
 * from here, so the Impact tab and the points basis can never
 * price different splits for the same item (they did: research
 * split equally, points used dominant shares).
 *
 * Estimated basis: the derived primary material dominates (a
 * can's paper label is not half the can) — 2 materials 85/15,
 * 3 materials 70/15/15, 4+ primary 60 and the rest split
 * evenly (no evidence ranks the secondary materials). A validated user correction that
 * covers exactly the detected materials overrides it. A sole
 * 'mixed plastic' default means the material was never
 * determined: unknown basis, no breakdown, never priced.
 */
export function materialComposition(
  materials: readonly string[] | null | undefined,
  packagingType?: string | null,
  corrected?: readonly MaterialShare[] | null,
): MaterialComposition {
  const list = cleanMaterials(materials);
  if (list.length === 0 || (list.length === 1 && list[0].toLowerCase() === 'mixed plastic')) {
    return { breakdown: [], basis: 'unknown', estimated: false, note: materialCompositionNote('unknown') };
  }
  if (corrected && corrected.length > 0) {
    const byKey = new Map(
      corrected.map((row) => [row?.material?.trim().toLowerCase(), row]),
    );
    const coversAll = list.every((material) => byKey.has(material.toLowerCase()));
    const normalized = coversAll && byKey.size === list.length
      ? normalizeMaterialShares(list.map((material) => ({
          material,
          percentage: byKey.get(material.toLowerCase())!.percentage,
        })))
      : [];
    if (normalized.length > 0) {
      return {
        breakdown: normalized,
        basis: 'user_corrected',
        estimated: false,
        note: materialCompositionNote('user_corrected', list.length),
      };
    }
    // A partial/invalid correction is not a basis: fall through
    // to the labelled estimate rather than mixing the two.
  }
  let breakdown: MaterialShare[];
  if (list.length === 1) {
    breakdown = [{ material: list[0], percentage: 100 }];
  } else {
    const primary = derivePrimaryMaterial(list, packagingType)!;
    const others = list.filter((m) => m !== primary)
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    const primaryShare = list.length === 2 ? 85 : list.length === 3 ? 70 : 60;
    const rest = 100 - primaryShare;
    const each = Math.floor((rest / others.length) * 100) / 100;
    const rows = others.map((material) => ({ material, percentage: each }));
    const used = primaryShare + each * others.length;
    rows[0].percentage = Math.round((rows[0].percentage + (100 - used)) * 100) / 100;
    breakdown = [{ material: primary, percentage: primaryShare }, ...rows];
  }
  return {
    breakdown,
    basis: 'estimated',
    estimated: true,
    note: materialCompositionNote('estimated', list.length),
  };
}

/** Estimated breakdown only; see materialComposition. */
export function dominantShareBreakdown(
  materials: readonly string[] | null | undefined,
  packagingType?: string | null,
): MaterialShare[] {
  return materialComposition(materials, packagingType).breakdown;
}
