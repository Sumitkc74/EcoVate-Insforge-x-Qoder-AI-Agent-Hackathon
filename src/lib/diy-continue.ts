/**
 * "Do it later" flow: choosing a DIY idea without finishing it yet.
 *
 * A scan's DIY state is derived from its user_actions — the LATEST
 * DIY action decides it:
 * - completed: the latest DIY action is diy_completed.
 * - pending: the latest is diy_pending, awaiting review.
 * - selected: the latest is diy_selected and nothing was submitted yet.
 * - failed: the latest is diy_failed.
 * - none: no DIY action at all — just scanned.
 *
 * (It used to be any-ever — completed if a diy_completed action
 * existed at all — which buried a newer choice: a completed scan
 * that was re-chosen never showed the new choice anywhere.)
 *
 * The selected action carries the chosen idea (project_title, plus
 * packaging_type / estimated_co2_saved when those columns exist), so
 * the dashboard and History can send the user straight to /verify to
 * upload the completion photo later. "Continue" for a scan with no
 * idea yet goes through /api/diy-ideas, which shows the scan's
 * stored ideas (the three from the results page) and opens the
 * results page on the DIY tab; "Choose again" asks for a fresh set.
 */

import type { DIYIdea, ScanResult } from './data/supabase';
import { authedFetch, readApiJson } from './auth/client-auth';
import { applyFiltersToSearchParams, type DiyFilters } from './diy-filters';
import { isVagueName } from './vision/vision-merge';

export interface DiyActionLike {
  id: string;
  scan_id: string | null;
  action_type: string;
  project_title?: string | null;
  packaging_type?: string | null;
  estimated_co2_saved?: number | null;
  created_at: string;
}

export interface DiyScanLike {
  id: string;
  product_name: string;
  materials: string[];
  carbon_footprint: number | null;
  recyclability_score: number | null;
  image_url: string | null;
}

export type ScanDiyStatus = 'completed' | 'pending' | 'selected' | 'failed' | 'none';

export interface ScanDiyState {
  status: ScanDiyStatus;
  // Latest diy_selected action for the scan, if any (the chosen idea).
  selectedAction?: DiyActionLike;
  // Latest diy_failed action, for a retry.
  failedAction?: DiyActionLike;
}

function latestByCreatedAt(actions: DiyActionLike[]): DiyActionLike | undefined {
  return [...actions].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  )[0];
}

export function getScanDiyState(scanId: string, actions: DiyActionLike[]): ScanDiyState {
  const scanActions = actions.filter((a) => a.scan_id === scanId);
  const selected = latestByCreatedAt(
    scanActions.filter((a) => a.action_type === 'diy_selected'),
  );
  const failed = latestByCreatedAt(
    scanActions.filter((a) => a.action_type === 'diy_failed'),
  );
  // The state is the LATEST DIY action, not any-ever: a completed
  // scan that gets a new choice shows the new choice as selected
  // (the completed row keeps its points), and a failed attempt
  // superseded by a new choice no longer reports the scan as
  // failed. Any-ever precedence buried the newest choice.
  const latest = latestByCreatedAt(
    scanActions.filter((a) => a.action_type.startsWith('diy_')),
  );
  const status: ScanDiyStatus = !latest
    ? 'none'
    : latest.action_type === 'diy_completed'
      ? 'completed'
      : latest.action_type === 'diy_pending'
        ? 'pending'
        : latest.action_type === 'diy_selected'
          ? 'selected'
          : latest.action_type === 'diy_failed'
            ? 'failed'
            : 'none';
  if (status === 'completed') return { status, selectedAction: selected };
  if (status === 'pending') return { status, selectedAction: selected };
  if (status === 'selected') return { status, selectedAction: selected, failedAction: failed };
  if (status === 'failed') return { status, failedAction: failed };
  return { status: 'none' };
}

// Display name for a scan: the product name when it says
// something, otherwise the packaging type ("Bottle") — a labelless
// bottle's "Unknown" reads as missing data everywhere it is shown
// ("From scan: Unknown"). When both are vague, "Unknown" stays.
export function displayScanName(productName: string, packagingType?: string | null): string {
  // An empty name is vague too: isVagueName only matches known
  // words, so a blank string would slip through as a real name.
  if (productName.trim() && !isVagueName(productName)) return productName;
  const type = (packagingType || '').trim();
  if (type && !isVagueName(type)) return type.charAt(0).toUpperCase() + type.slice(1);
  return 'Unknown';
}

// Verify needs all four; the stored selection has them when the
// columns exist, otherwise the generic defaults apply.
export function buildVerifyUrl(args: {
  scanId: string;
  projectTitle: string;
  packagingType?: string | null;
  estimatedCo2Saved?: number | null;
  // The results page's active filters, so "Pick another idea" from
  // the verify page lands back on the same filtered results.
  filters?: DiyFilters;
}): string {
  const params = new URLSearchParams({
    scanId: args.scanId,
    projectTitle: args.projectTitle,
    packagingType: args.packagingType || 'packaging',
    estimatedCo2Saved: String(args.estimatedCo2Saved ?? 0.5),
  });
  if (args.filters) applyFiltersToSearchParams(params, args.filters);
  return `/verify?${params.toString()}`;
}

// Continue a chosen project: the project page loads the idea's
// materials and steps from the scan's stored ideas, so only the
// scan and the chosen title need to travel in the URL. The results
// page's active filters ride along too, so "Pick another idea"
// from the project page lands back on the same filtered results.
export function buildProjectUrl(args: {
  scanId: string;
  projectTitle: string;
  filters?: DiyFilters;
}): string {
  const params = new URLSearchParams({
    scanId: args.scanId,
    projectTitle: args.projectTitle,
  });
  if (args.filters) applyFiltersToSearchParams(params, args.filters);
  return `/project?${params.toString()}`;
}

// "Continue" / "Choose again" for a saved scan: fetch its ideas and
// open the results page on the DIY tab. The scan's stored fields
// come back from the API, so callers only need the scan id. The
// session token goes in the header — the user id is never in
// the URL anymore.
//
// refresh=false ("Continue"): the scan's stored ideas — the set
// generated on the first open of the results page's DIY tab.
// refresh=true ("Choose again" / "Get different ideas"): the user explicitly
// asked for different ones, so the AI runs again and the stored
// set is replaced.
export async function openAddDiy(
  router: { push: (url: string) => void },
  scanId: string,
  refresh = false,
  // The results page's active filters, carried through the project
  // or verify page: without them the return trip resets the filters
  // to "Any time" while the supply picks (stored, not in the URL)
  // persist — an inconsistent return.
  filters?: DiyFilters,
): Promise<void> {
  const query = `/api/diy-ideas?scanId=${encodeURIComponent(scanId)}${refresh ? '&refresh=1' : ''}`;
  const response = await authedFetch(query);
  const result = await readApiJson(response);
  if (!response.ok || !result.success) {
    throw new Error(result.error || 'Could not load DIY ideas for this scan');
  }
  const scan = result.scan as DiyScanLike;
  // The research figures travel with the response now, so the
  // return trip shows the same Impact basis as the first results
  // load. Without them the breakdown was an empty list and the
  // weight note fell back to generic — the gap this fix closes.
  // A missing research block (old deploy, failed recompute) falls
  // back to exactly that old behaviour.
  const research = result.research as
    | {
        carbon_footprint_kg?: number;
        recyclability_score?: number;
        material_breakdown?: { material: string; percentage: number; carbon_intensity?: number }[];
        estimated_weight_kg?: number;
      }
    | null
    | undefined;
  const scanData: ScanResult = {
    product_name: scan.product_name,
    detected_materials: scan.materials || [],
    label_text: '',
    packaging_type: result.packagingType || 'container',
    carbon_footprint_kg: scan.carbon_footprint ?? 0,
    recyclability_score: scan.recyclability_score ?? 0,
    estimated_weight_kg: research?.estimated_weight_kg ?? null,
    material_breakdown: (research?.material_breakdown || []).map((m) => ({
      material: m.material,
      percentage: m.percentage,
      carbon_intensity: m.carbon_intensity,
    })),
    diy_ideas: (result.diyIdeas || []) as DIYIdea[],
  };
  const params = new URLSearchParams({
    scanId: scan.id,
    data: JSON.stringify(scanData),
    tab: 'diy',
  });
  if (filters) applyFiltersToSearchParams(params, filters);
  router.push(`/results?${params.toString()}`);
}
