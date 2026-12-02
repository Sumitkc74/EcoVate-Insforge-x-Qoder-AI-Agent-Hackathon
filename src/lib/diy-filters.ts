/**
 * "Use what I have" — filter and rank DIY ideas by what the user
 * can actually do right now.
 *
 * Pure functions, no I/O, so they unit-test without a server. The
 * results page applies them client-side to the scan's three ideas;
 * a refresh with filters active re-asks the AI with the constraints
 * in the prompt (see constraintsPromptNote), then still filters
 * the returned batch — the model estimates time itself and can miss,
 * so the prompt is a request, not a guarantee. Two honest limits:
 *
 * - Time is the model's estimate, not a measured value. An idea
 *   with no reported time never matches a time filter — the page
 *   says "Time not listed" instead of guessing.
 * - "No cutting" is a name check on the tools the model reported:
 *   scissors, knives, cutters, saws, blades. If the model did not
 *   report a cutting tool, the idea passes — the check can only see
 *   what the model said.
 * - Supplies match by exact string (case-insensitive) from the
 *   ideas themselves, so a ticked supply always matches — no fuzzy
 *   matching. The picker remembers owned supplies in this browser
 *   only; it is not synced to the account like the project
 *   checklist is.
 */

import type { DIYIdea } from './data/supabase';

export interface DiyFilters {
  // Show only ideas finishing within this many minutes. null = any.
  maxMinutes: number | null;
  // Only ideas needing nothing besides the packaging itself.
  noExtraSupplies: boolean;
  // Only ideas whose reported tools include no cutting tool.
  noCutting: boolean;
}

export const NO_FILTERS: DiyFilters = {
  maxMinutes: null,
  noExtraSupplies: false,
  noCutting: false,
};

export function filtersActive(filters: DiyFilters): boolean {
  return filters.maxMinutes !== null || filters.noExtraSupplies || filters.noCutting;
}

// One sentence per active filter, for the DIY generation prompt,
// so a fitted refresh asks the model for ideas that already fit
// instead of filtering afterwards. The client still filters the
// returned batch — the model estimates time itself and can miss —
// so this is a request, not a guarantee. Empty when no filter is
// active, so the prompt is unchanged then.
export function constraintsPromptNote(filters: DiyFilters): string {
  const lines: string[] = [];
  if (filters.maxMinutes !== null) {
    lines.push(
      `Every idea must take ${filters.maxMinutes} minutes or less for one person to finish — report the time honestly and do not suggest a longer project.`,
    );
  }
  if (filters.noExtraSupplies) {
    lines.push('Use only the packaging itself: every idea must have an empty materials_needed list.');
  }
  if (filters.noCutting) {
    lines.push('No cutting tools: no scissors, knife, cutter, saw, or blade in tools_needed — but do list any other tools the project needs, so the tools list is not left empty. The steps must not require cutting the packaging either: only suggest projects that work without cutting it open.');
  }
  if (lines.length === 0) return '';
  return ` The user only wants ideas that fit what they have:\n${lines.map((line) => `- ${line}`).join('\n')}`;
}

// Tool names that mean the project involves cutting. Matched as a
// case-insensitive substring, so "craft knife" and "box cutter"
// both count, and "scissor" catches "scissors".
const CUTTING_TOOL_WORDS = ['scissor', 'knife', 'cutter', 'saw', 'blade'];

export function needsCutting(idea: DIYIdea): boolean {
  return (idea.tools_needed || []).some((tool) =>
    CUTTING_TOOL_WORDS.some((word) => tool.toLowerCase().includes(word)),
  );
}

export function ideaMatchesFilters(idea: DIYIdea, filters: DiyFilters): boolean {
  if (filters.maxMinutes !== null) {
    if (idea.estimated_time_minutes === null || idea.estimated_time_minutes > filters.maxMinutes) {
      return false;
    }
  }
  if (filters.noExtraSupplies && (idea.materials_needed || []).length > 0) {
    return false;
  }
  if (filters.noCutting && needsCutting(idea)) {
    return false;
  }
  return true;
}

// Rank matching ideas quickest and simplest first: shortest
// estimated time, then fewest extra materials. Ideas with no
// reported time sort last — they are not assumed quick.
export function rankIdeas(ideas: DIYIdea[]): DIYIdea[] {
  return [...ideas].sort((a, b) => {
    const aTime = a.estimated_time_minutes ?? Infinity;
    const bTime = b.estimated_time_minutes ?? Infinity;
    if (aTime !== bTime) return aTime - bTime;
    return (a.materials_needed || []).length - (b.materials_needed || []).length;
  });
}

// "Use what I have", supplies picker: the supplies the user
// already owns, as the materials strings from the ideas
// themselves — so a ticked supply always matches exactly, with no
// fuzzy matching. The picker shows the union of the scan's
// materials; ranking counts how many each idea still needs.
export function normalizeSupply(value: string): string {
  return value.trim().toLowerCase();
}

// The distinct materials across the ideas, in first-seen order,
// for the picker. The packaging itself is never listed — the user
// already has it.
export function allSupplies(ideas: DIYIdea[]): string[] {
  const seen = new Set<string>();
  const supplies: string[] = [];
  for (const idea of ideas) {
    for (const material of idea.materials_needed || []) {
      const key = normalizeSupply(material);
      if (key && !seen.has(key)) {
        seen.add(key);
        supplies.push(material);
      }
    }
  }
  return supplies;
}

export function missingMaterials(idea: DIYIdea, ownedSupplies: string[]): string[] {
  const owned = new Set(ownedSupplies.map(normalizeSupply));
  return (idea.materials_needed || []).filter((m) => !owned.has(normalizeSupply(m)));
}

// One line for the idea card when the picker is active: the gap
// against what the user already has — "You have 3 of 4 supplies.
// Still need: cotton wick." Counts are distinct materials, so a
// repeated entry cannot inflate them.
export function missingSuppliesLabel(idea: DIYIdea, ownedSupplies: string[]): string {
  const materials = idea.materials_needed || [];
  const seen = new Set<string>();
  const distinct: string[] = [];
  for (const material of materials) {
    const key = normalizeSupply(material);
    if (key && !seen.has(key)) {
      seen.add(key);
      distinct.push(material);
    }
  }
  if (distinct.length === 0) return 'No extra supplies needed — just the packaging.';
  const owned = new Set(ownedSupplies.map(normalizeSupply));
  const missing = distinct.filter((m) => !owned.has(normalizeSupply(m)));
  const have = distinct.length - missing.length;
  const noun = distinct.length === 1 ? 'supply' : 'supplies';
  if (missing.length === 0) return `You have all ${distinct.length} ${noun}.`;
  return `You have ${have} of ${distinct.length} ${noun}. Still need: ${missing.join(', ')}`;
}

// Rank with supplies owned: fewest missing supplies first, then
// the usual quickest-and-simplest order. With nothing owned this
// is exactly rankIdeas.
export function rankIdeasWithSupplies(ideas: DIYIdea[], ownedSupplies: string[]): DIYIdea[] {
  if (ownedSupplies.length === 0) return rankIdeas(ideas);
  return [...ideas].sort((a, b) => {
    const aMissing = missingMaterials(a, ownedSupplies).length;
    const bMissing = missingMaterials(b, ownedSupplies).length;
    if (aMissing !== bMissing) return aMissing - bMissing;
    const aTime = a.estimated_time_minutes ?? Infinity;
    const bTime = b.estimated_time_minutes ?? Infinity;
    if (aTime !== bTime) return aTime - bTime;
    return (a.materials_needed || []).length - (b.materials_needed || []).length;
  });
}

// URL persistence for the results page: the filters live in the
// query string, so going back from /project or /verify restores
// them instead of resetting to Any time. Param names match the
// ones the fitted-generation route reads, so the URL and the
// refresh request agree on what "active" means.
export function filtersFromSearchParams(params: URLSearchParams): DiyFilters {
  const raw = params.get('maxMinutes');
  const n = raw === null ? NaN : Number(raw);
  const maxMinutes = Number.isFinite(n) ? Math.min(240, Math.max(5, Math.round(n))) : null;
  return {
    maxMinutes,
    noExtraSupplies: params.get('noSupplies') === '1',
    noCutting: params.get('noCutting') === '1',
  };
}

export function applyFiltersToSearchParams(params: URLSearchParams, filters: DiyFilters): void {
  if (filters.maxMinutes !== null) params.set('maxMinutes', String(filters.maxMinutes));
  else params.delete('maxMinutes');
  if (filters.noExtraSupplies) params.set('noSupplies', '1');
  else params.delete('noSupplies');
  if (filters.noCutting) params.set('noCutting', '1');
  else params.delete('noCutting');
}

export function filterAndRankIdeas(
  ideas: DIYIdea[],
  filters: DiyFilters,
  ownedSupplies: string[] = [],
): DIYIdea[] {
  return rankIdeasWithSupplies(
    ideas.filter((idea) => ideaMatchesFilters(idea, filters)),
    ownedSupplies,
  );
}

// Why nothing matched, in one line for the empty state: which
// single active filter, if relaxed, would show ideas — so the
// page names the blocking constraint instead of listing every
// filter (including ones that are not set). Null when there is
// nothing to explain (no ideas, or no filter active).
export function relaxationHint(ideas: DIYIdea[], filters: DiyFilters): string | null {
  if (ideas.length === 0 || !filtersActive(filters)) return null;
  const countIf = (relaxed: DiyFilters) =>
    ideas.filter((idea) => ideaMatchesFilters(idea, relaxed)).length;
  const parts: string[] = [];
  if (filters.noCutting) {
    const n = countIf({ ...filters, noCutting: false });
    if (n > 0) parts.push(`allowing cutting would show ${n} ${n === 1 ? 'idea' : 'ideas'}`);
  }
  if (filters.noExtraSupplies) {
    const n = countIf({ ...filters, noExtraSupplies: false });
    if (n > 0) parts.push(`allowing extra supplies would show ${n} ${n === 1 ? 'idea' : 'ideas'}`);
  }
  if (filters.maxMinutes !== null) {
    const n = countIf({ ...filters, maxMinutes: null });
    if (n > 0) parts.push(`a longer time would show ${n} ${n === 1 ? 'idea' : 'ideas'}`);
  }
  if (parts.length === 0) {
    return 'No single change is enough for these ideas — try generating ideas that fit, or show all ideas.';
  }
  const joined =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}`;
  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)}.`;
}
