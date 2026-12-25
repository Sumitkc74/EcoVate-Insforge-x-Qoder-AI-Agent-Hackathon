/**
 * Dashboard analytics aggregation (pure; the route feeds it
 * rows or an RPC result).
 *
 * Double-count guard: one scan counts ONCE. Only the first
 * diy_completed action per scan_id contributes its points and
 * its estimated saving to verified totals — a duplicate
 * completion row (retry, double submit, re-selected project)
 * never adds the same item twice, and diy_selected /
 * scanned rows carry potential only, never verified savings.
 * Recycling potential is not summed here at all: an item is
 * either upcycled (verified below) or recycled, and adding
 * both routes for one scan would double-count it.
 *
 * "Verified" means the completion photo passed verification.
 * The CO2 figure attached to it is still an estimate (factor
 * scenario, see emission-factors) — callers must label it
 * "verified completion, estimated saving", never measured.
 */

import { compareCreatedAt } from './leaderboard';

export interface AnalyticsAction {
  id?: string;
  scan_id: string | null;
  action_type: string;
  impact_score: number | null;
  estimated_co2_saved?: number | null;
  created_at: string;
}

export interface AnalyticsScan {
  id: string;
  materials: string[] | null;
  created_at?: string;
}

export interface MaterialBreakdownEntry {
  material: string;
  /** Scans containing this material (a scan counts once per material). */
  scans: number;
  /** Share of all scans, 0–100, one decimal. */
  sharePercent: number;
}

export interface UserAnalytics {
  totalImpact: number;
  completedProjects: number;
  /** Estimated saving from verified completions, kg CO2e (deduped per scan). */
  verifiedEstimatedCo2Kg: number;
  /** Completed rows ignored by the per-scan guard. */
  duplicateCompletionsIgnored: number;
  materialBreakdown: MaterialBreakdownEntry[];
  /** 'rpc' when the database aggregated, 'fallback' when rows were paged in JS. */
  source: 'rpc' | 'fallback';
  /** True when the input rows were known to be a truncated page. */
  incomplete: boolean;
}

// Microsecond-precision created_at order, then id ASC — the
// same ranking the SQL guard uses (ORDER BY created_at, id on
// timestamptz) and the leaderboard fallback uses. Millisecond
// truncation here could crown the later of two same-millisecond
// completions as "first" (smaller id) and count its points
// instead of the real first completion's.
function byCreatedThenId(a: AnalyticsAction, b: AnalyticsAction): number {
  const t = compareCreatedAt(a.created_at, b.created_at);
  if (t !== 0) return t;
  return (a.id ?? '') < (b.id ?? '') ? -1 : (a.id ?? '') > (b.id ?? '') ? 1 : 0;
}

/**
 * Verified totals with the per-scan guard. Points from
 * non-completion rows still count toward totalImpact (that is
 * how the score is derived everywhere), but a second
 * completion for the same scan contributes neither points
 * nor saving. Completions with no scan_id each count once
 * (they cannot be matched to an item).
 */
export function countVerifiedImpactOnce(actions: readonly AnalyticsAction[]): {
  totalImpact: number;
  completedProjects: number;
  verifiedEstimatedCo2Kg: number;
  duplicateCompletionsIgnored: number;
} {
  const countedScans = new Set<string>();
  let totalImpact = 0;
  let completedProjects = 0;
  let verifiedEstimatedCo2Kg = 0;
  let duplicateCompletionsIgnored = 0;
  for (const action of [...actions].sort(byCreatedThenId)) {
    if (action.action_type === 'diy_completed') {
      if (action.scan_id && countedScans.has(action.scan_id)) {
        duplicateCompletionsIgnored += 1;
        continue;
      }
      if (action.scan_id) countedScans.add(action.scan_id);
      completedProjects += 1;
      const saved = Number(action.estimated_co2_saved);
      if (Number.isFinite(saved) && saved > 0) verifiedEstimatedCo2Kg += saved;
    }
    totalImpact += action.impact_score || 0;
  }
  return {
    totalImpact,
    completedProjects,
    verifiedEstimatedCo2Kg: Math.round(verifiedEstimatedCo2Kg * 10000) / 10000,
    duplicateCompletionsIgnored,
  };
}

/** Scans per material; duplicate names inside one scan count once. */
export function materialBreakdown(scans: readonly AnalyticsScan[]): MaterialBreakdownEntry[] {
  const counts = new Map<string, { label: string; scans: number }>();
  for (const scan of scans) {
    const seen = new Set<string>();
    for (const raw of scan.materials ?? []) {
      if (typeof raw !== 'string') continue;
      const label = raw.trim();
      const key = label.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const entry = counts.get(key) ?? { label, scans: 0 };
      entry.scans += 1;
      counts.set(key, entry);
    }
  }
  const total = scans.length;
  return [...counts.values()]
    .map((entry) => ({
      material: entry.label,
      scans: entry.scans,
      sharePercent: total > 0 ? Math.round((entry.scans / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.scans - a.scans || a.material.localeCompare(b.material));
}

export function analyticsFromRows(
  scans: readonly AnalyticsScan[],
  actions: readonly AnalyticsAction[],
  incomplete = false,
): UserAnalytics {
  return {
    ...countVerifiedImpactOnce(actions),
    materialBreakdown: materialBreakdown(scans),
    source: 'fallback',
    incomplete,
  };
}

/**
 * Map one user_analytics() RPC row (docs/analytics.sql).
 * Returns null on any malformed shape so the route falls back
 * to paging rows — deploying before the SQL runs is safe.
 */
export function analyticsFromRpc(data: unknown, error: unknown): UserAnalytics | null {
  if (error) return null;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  const totalImpact = Number(r.total_impact);
  const completedProjects = Number(r.completed_projects);
  const verifiedEstimatedCo2Kg = Number(r.verified_estimated_co2_kg);
  if (
    !Number.isFinite(totalImpact) ||
    !Number.isFinite(completedProjects) ||
    !Number.isFinite(verifiedEstimatedCo2Kg) ||
    !Array.isArray(r.material_breakdown)
  ) {
    return null;
  }
  const breakdown: MaterialBreakdownEntry[] = [];
  for (const entry of r.material_breakdown) {
    if (!entry || typeof entry !== 'object') return null;
    const e = entry as Record<string, unknown>;
    const scans = Number(e.scans);
    const sharePercent = Number(e.share_percent);
    if (typeof e.material !== 'string' || !e.material || !Number.isFinite(scans) || !Number.isFinite(sharePercent)) {
      return null;
    }
    breakdown.push({ material: e.material, scans, sharePercent });
  }
  const duplicates = Number(r.duplicate_completions_ignored ?? 0);
  return {
    totalImpact,
    completedProjects,
    verifiedEstimatedCo2Kg,
    duplicateCompletionsIgnored: Number.isFinite(duplicates) ? duplicates : 0,
    materialBreakdown: breakdown,
    source: 'rpc',
    incomplete: false,
  };
}
