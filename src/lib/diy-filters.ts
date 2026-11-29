/**
 * "Use what I have" — filter and rank DIY ideas by what the user
 * can actually do right now.
 *
 * Pure functions, no I/O, so they unit-test without a server. The
 * results page applies them client-side to the scan's three ideas;
 * the AI is never re-asked. Two honest limits:
 *
 * - Time is the model's estimate, not a measured value. An idea
 *   with no reported time never matches a time filter — the page
 *   says "Time not listed" instead of guessing.
 * - "No cutting" is a name check on the tools the model reported:
 *   scissors, knives, cutters, saws, blades. If the model did not
 *   report a cutting tool, the idea passes — the check can only see
 *   what the model said.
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

export function filterAndRankIdeas(ideas: DIYIdea[], filters: DiyFilters): DIYIdea[] {
  return rankIdeas(ideas.filter((idea) => ideaMatchesFilters(idea, filters)));
}
