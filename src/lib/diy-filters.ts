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
 * - "No cutting" checks the reported tools and the step text for
 *   cutting tools or cutting actions. The step check is a targeted
 *   lexicon, not general language understanding.
 * - "No extra supplies" checks the reported materials plus required
 *   objects and common supplies named only in the steps (for
 *   example a plant pot the project covers, a box or tin it lines,
 *   or a handle it wraps). That detection is also a targeted
 *   lexicon with context guards, so the generation prompt still
 *   has to list every required item; this is the backstop for the
 *   cases string matching can identify reliably.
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
    lines.push('Use only the packaging itself: every idea must have an empty materials_needed list, and the steps must not require any other object, container, or supply — including an object the project is used on, in, around, or attached to, such as a plant pot, box, tin, or handle.');
  }
  if (filters.noCutting) {
    lines.push('No cutting tools: no scissors, knife, cutter, saw, or blade in tools_needed — but do list any other tools the project needs, so the tools list is not left empty. The steps must not require cutting the packaging either: only suggest projects that work without cutting it open.');
  }
  if (filters.noExtraSupplies && filters.noCutting) {
    lines.push('If no constructed project fits, return a simple use-as-is project instead of nothing: rinse and dry the packaging, stand or place it as it is, and use its existing opening or shape as an organizer or holder. Steps must stay physically actionable — no vague repair or adjustment claims.');
  }
  if (lines.length === 0) return '';
  return ` The user only wants ideas that fit what they have:\n${lines.map((line) => `- ${line}`).join('\n')}`;
}

// Required items named only in the steps. The model is told to
// list every material and tool, but the Dec 2 live test found
// projects whose steps required a plant pot, a box or tin, or a
// handle while materials_needed was empty — so "What you need"
// said "Nothing — just the packaging" and the no-extra-supplies
// filter passed them. This targeted lexicon is the deterministic
// backstop: it recognizes common required objects, consumables,
// and tools in step text, with context guards for optional,
// negated, comparison, and packaging-becomes-the-object mentions.
// It is not general language understanding; the prompt rule still
// carries anything outside the lexicon.
export interface IdeaRequirementSource {
  materials_needed?: string[] | null;
  tools_needed?: string[] | null;
  steps?: string[] | null;
}

type RequirementKind = 'material' | 'tool' | 'protective' | 'held';

interface RequirementPattern {
  kind: RequirementKind;
  source: string;
}

const REQUIREMENT_PATTERNS: RequirementPattern[] = [
  { kind: 'material', source: '\\b(plant\\s+pot|flower\\s+pot)\\b' },
  { kind: 'material', source: '\\b(?:a|an|another|your|separate|second)\\s+(?:small\\s+|large\\s+|sturdy\\s+|empty\\s+|cardboard\\s+|wooden\\s+|storage\\s+)?(box)\\b(?!\\s+cutter\\b)' },
  { kind: 'material', source: '\\b(?:(?:a|an|another|your|separate|second)\\s+(?:small\\s+|empty\\s+|metal\\s+)?|or\\s+(?:a\\s+|an\\s+)?)(tin)\\b' },
  { kind: 'material', source: '\\b(?:a|an|another|your|separate|second)\\s+(?:small\\s+|large\\s+|empty\\s+|glass\\s+|wooden\\s+|metal\\s+)?(jar|vase|basket|tray|bowl|mug|bucket|crate|frame|hook|hanger|shelf|drawer)\\b' },
  { kind: 'material', source: '\\b(?:a|an|another|your|separate|second)\\s+(?:door\\s+|drawer\\s+|cabinet\\s+|mug\\s+|cup\\s+|bag\\s+)?(handle)\\b' },
  { kind: 'material', source: '\\b(?:a|an|another|your|separate|small|live)\\s+(?:small\\s+|live\\s+)?(plant)\\b' },
  { kind: 'material', source: '\\b(potting\\s+soil|soil)\\b' },
  { kind: 'material', source: '\\b(seeds)\\b' },
  { kind: 'material', source: '\\b(glue)\\b' },
  { kind: 'material', source: '\\b(tape)\\b(?!\\s+measure\\b)' },
  { kind: 'material', source: '\\b(paint)\\b' },
  { kind: 'material', source: '\\b(?:with|using|add|attach|tie|wrap|a|an|some|piece\\s+of)\\s+(?:a\\s+|an\\s+|some\\s+)?(string|twine|yarn|thread|wire|fabric|felt|foam|cotton)\\b' },
  { kind: 'material', source: '\\b(wick|candle|screws|nails|magnet|magnets|battery|batteries|cushion|blanket|pillow|bedding|solar\\s+panel|bluetooth\\s+module|sensor|motor|circuit\\s+board)\\b' },
  { kind: 'material', source: '\\b(light\\s+bulb|led\\s+light|led)\\b' },
  { kind: 'tool', source: '\\b(glue\\s+gun)\\b' },
  { kind: 'tool', source: '\\b(scissors|knife|cutter|saw|blade)\\b' },
  { kind: 'tool', source: '\\b(drill|hammer|screwdriver|pliers|wrench|paintbrush|stapler|hole\\s+punch|sandpaper)\\b' },
  { kind: 'tool', source: '\\b(?:with|using|a|an)\\s+(?:a\\s+|an\\s+)?(ruler|marker)\\b' },
  { kind: 'tool', source: '\\b(tin\\s+snips|metal\\s+file|craft\\s+knife|utility\\s+knife)\\b' },
  { kind: 'protective', source: '\\b(work\\s+gloves|gloves|safety\\s+goggles|goggles|safety\\s+glasses|dust\\s+mask|face\\s+mask|apron)\\b' },
  { kind: 'held', source: '\\b(flameless\\s+led\\s+tea\\s?light|led\\s+tea\\s?light|tea\\s?light|candle)\\b' },
  { kind: 'held', source: '\\b(?:place|insert|put|store|hold|holds|holding)\\b[^.]{0,40}\\b(pens|pencils|cards|utensils|toothbrush|makeup\\s+brushes|phone|tablet|book|remote|keys|coins)\\b' },
];

interface RequirementCandidate {
  label: string;
  kind: RequirementKind;
  start: number;
  end: number;
}

function hasNegationBefore(lowerStep: string, start: number): boolean {
  const clauseStart = Math.max(
    lowerStep.lastIndexOf('.', start),
    lowerStep.lastIndexOf(';', start),
    lowerStep.lastIndexOf(':', start),
  ) + 1;
  const before = lowerStep.slice(clauseStart, start);
  return /\b(no|not|never|without|avoid|skip|omit|don't|do not|doesn't|does not|isn't|is not|aren't|are not)\b[^.;:]*$/.test(before);
}

function isNonRequiringMention(lowerStep: string, start: number, label: string): boolean {
  if (hasNegationBefore(lowerStep, start)) return true;
  const clauseStart = Math.max(
    lowerStep.lastIndexOf('.', start),
    lowerStep.lastIndexOf(';', start),
    lowerStep.lastIndexOf(':', start),
  ) + 1;
  const before = lowerStep.slice(clauseStart, start);
  // The packaging becomes or resembles the named object; the
  // object itself is not an extra item to have.
  if (/\b(as|like)\s+(?:a\s+|an\s+|the\s+|your\s+)?(?:small\s+|large\s+|empty\s+)?$/.test(before)) return true;
  if (/\b(fold|shape|form|turn|convert|roll|bend)\b[^.;:]*\binto\s+(?:a\s+|an\s+|the\s+)?(?:small\s+|large\s+|empty\s+)?$/.test(before)) return true;
  const resultNouns = new Set([
    'box', 'tin', 'jar', 'vase', 'basket', 'tray', 'bowl', 'mug',
    'bucket', 'crate', 'frame', 'hook', 'hanger', 'shelf', 'drawer', 'handle',
  ]);
  return resultNouns.has(label) &&
    /\b(make|create|build|form|shape)\s+(?:a\s+|an\s+|the\s+)?(?:small\s+|large\s+|empty\s+|wooden\s+|cardboard\s+)?$/.test(before);
}

function requirementCandidatesInStep(step: string): RequirementCandidate[] {
  if (step.toLowerCase().includes('(optional)')) return [];
  const lower = step.toLowerCase();
  const candidates: RequirementCandidate[] = [];
  for (const { kind, source } of REQUIREMENT_PATTERNS) {
    const regex = new RegExp(source, 'gi');
    let match: RegExpExecArray | null;
    while ((match = regex.exec(step)) !== null) {
      const captured = match[1];
      if (!captured) continue;
      const start = match.index + match[0].toLowerCase().indexOf(captured.toLowerCase());
      const label = captured.toLowerCase().replace(/\s+/g, ' ');
      if (isNonRequiringMention(lower, start, label)) continue;
      candidates.push({ label, kind, start, end: start + captured.length });
    }
  }
  // Longest span wins an overlap: "plant pot" over "plant",
  // "glue gun" over "glue", "potting soil" over "soil".
  const accepted: RequirementCandidate[] = [];
  for (const candidate of [...candidates].sort(
    (a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start,
  )) {
    if (!accepted.some((other) => candidate.start < other.end && other.start < candidate.end)) {
      accepted.push(candidate);
    }
  }
  accepted.sort((a, b) => a.start - b.start);
  // Alternatives are one requirement, not two: "box or tin" and
  // "glue or tape" each stay a single listed item.
  const merged: RequirementCandidate[] = [];
  for (const candidate of accepted) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      previous.kind === candidate.kind &&
      /^\s*(?:or|\/)\s*(?:a\s+|an\s+|the\s+|your\s+)?$/i.test(lower.slice(previous.end, candidate.start))
    ) {
      previous.label = `${previous.label} or ${candidate.label}`;
      previous.end = candidate.end;
    } else {
      merged.push({ ...candidate });
    }
  }
  return merged;
}

function requirementCovered(label: string, listed: string[]): boolean {
  return label.split(' or ').some((part) =>
    listed.some((item) => {
      const normalized = normalizeSupply(item).replace(/\s+/g, ' ');
      return normalized === part ||
        normalized.endsWith(` ${part}`) ||
        part.endsWith(` ${normalized}`);
    }),
  );
}

export function stepRequiredItems(
  idea: IdeaRequirementSource,
): { materials: string[]; tools: string[]; protective: string[]; held: string[] } {
  const listed = [...(idea.materials_needed || []), ...(idea.tools_needed || [])];
  const materials: string[] = [];
  const tools: string[] = [];
  const protective: string[] = [];
  const held: string[] = [];
  const seen = new Set<string>();
  for (const step of idea.steps || []) {
    for (const candidate of requirementCandidatesInStep(step)) {
      if (requirementCovered(candidate.label, listed)) continue;
      const key = `${candidate.kind}:${candidate.label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (candidate.kind === 'material') materials.push(candidate.label);
      else if (candidate.kind === 'tool') tools.push(candidate.label);
      else if (candidate.kind === 'protective') protective.push(candidate.label);
      else held.push(candidate.label);
    }
  }
  return { materials, tools, protective, held };
}

// Generated supply lists are messy: the same item appears twice
// or as variants ("tape" and "electrical tape"), tools land in
// materials, protective gear counts as a supply, and items the
// finished project merely holds (pens, a tea light) inflate the
// construction count. Clean once, here, before filtering or
// display: construction materials are what gets consumed or
// incorporated; tools, protective gear, and held items are
// shown separately and never count as construction supplies.
export interface SupplyGroups {
  constructionMaterials: string[];
  tools: string[];
  protectiveGear: string[];
  heldItems: string[];
}

const PROTECTIVE_PATTERN =
  /\b(?:work\s+)?gloves?\b|\bgoggles\b|\bsafety\s+glasses\b|\b(?:dust|face)\s+mask\b|\bapron\b|\bear\s+protection\b/;
const TOOL_PATTERN =
  /\b(?:scissors|knife|cutter|saw|blade|tin\s+snips|snips|drill|hammer|screwdriver|pliers|wrench|paintbrush|stapler|hole\s+punch|sandpaper|glue\s+gun|clothes\s+iron|iron|can\s+opener|ruler|marker|metal\s+file|file|sewing\s+needle|needle|crochet\s+hook)\b/;
const HELD_PATTERN =
  /\b(?:flameless\s+)?(?:led\s+)?tea\s?light\b|\bcandle\b|\bpens?\b|\bpencils?\b|\bcards?\b|\butensils?\b|\btoothbrush\b|\bmakeup\s+brushes\b|\bphone\b|\btablet\b|\bbook\b|\bremote\b|\bkeys\b|\bcoins\b|\b(?:dry\s+)?beans\b/;

// Variants of one requirement count once. Targeted canonical
// forms for the duplicates generation actually produces; other
// items canonicalize to their normalized text.
function canonicalSupply(value: string): string {
  const normalized = normalizeSupply(value).replace(/\s+/g, ' ');
  if (/\btea\s?light\b/.test(normalized)) return 'tea light';
  if (/\bgloves?\b/.test(normalized)) return 'gloves';
  if (/\btape\b/.test(normalized)) return 'tape';
  if (/\bglue\b/.test(normalized) && !/\bglue\s+gun\b/.test(normalized)) return 'glue';
  if (/\bsnips\b/.test(normalized)) return 'tin snips';
  if (/\bpaint\b/.test(normalized) && !/\bpaintbrush\b/.test(normalized)) return 'paint';
  return normalized;
}

function classifySupply(item: string): keyof SupplyGroups {
  const normalized = normalizeSupply(item);
  if (PROTECTIVE_PATTERN.test(normalized)) return 'protectiveGear';
  if (HELD_PATTERN.test(normalized)) return 'heldItems';
  if (TOOL_PATTERN.test(normalized)) return 'tools';
  return 'constructionMaterials';
}

export function supplyGroups(idea: IdeaRequirementSource): SupplyGroups {
  const stepItems = stepRequiredItems(idea);
  const groups: SupplyGroups = {
    constructionMaterials: [],
    tools: [],
    protectiveGear: [],
    heldItems: [],
  };
  const seen = new Set<string>();
  const add = (item: string, forced?: keyof SupplyGroups) => {
    const trimmed = item.trim();
    const key = canonicalSupply(trimmed);
    if (!key || key === 'packaging' || seen.has(key)) return;
    seen.add(key);
    groups[forced ?? classifySupply(trimmed)].push(trimmed);
  };
  for (const item of idea.materials_needed || []) add(item);
  for (const item of idea.tools_needed || []) add(item);
  for (const item of stepItems.materials) add(item, 'constructionMaterials');
  for (const item of stepItems.tools) add(item, 'tools');
  for (const item of stepItems.protective) add(item, 'protectiveGear');
  for (const item of stepItems.held) add(item, 'heldItems');
  return groups;
}

export function effectiveMaterialsNeeded(idea: IdeaRequirementSource): string[] {
  return supplyGroups(idea).constructionMaterials;
}

export function effectiveToolsNeeded(idea: IdeaRequirementSource): string[] {
  return supplyGroups(idea).tools;
}

export function withEffectiveRequirements<T extends IdeaRequirementSource>(idea: T): T {
  const groups = supplyGroups(idea);
  return {
    ...idea,
    // Stored lists stay two fields: construction materials in
    // materials_needed; tools, protective gear, and held items
    // ride in tools_needed so nothing is lost, and supplyGroups
    // separates them again on read.
    materials_needed: groups.constructionMaterials,
    tools_needed: [...groups.tools, ...groups.protectiveGear, ...groups.heldItems],
  } as T;
}

function stepRequiresCutting(step: string): boolean {
  if (step.toLowerCase().includes('(optional)')) return false;
  const lower = step.toLowerCase().replace(/\bcutting board\b/g, 'board');
  const regex = /\b(cut|cutting|slice|slicing|snip|snipping|saw|sawing)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(lower)) !== null) {
    if (!hasNegationBefore(lower, match.index)) return true;
  }
  return false;
}

// Tool names that mean the project involves cutting. Matched as a
// case-insensitive substring, so "craft knife" and "box cutter"
// both count, and "scissor" catches "scissors".
const CUTTING_TOOL_WORDS = ['scissor', 'knife', 'cutter', 'saw', 'blade'];

export function needsCutting(idea: DIYIdea): boolean {
  return effectiveToolsNeeded(idea).some((tool) =>
    CUTTING_TOOL_WORDS.some((word) => tool.toLowerCase().includes(word)),
  ) || (idea.steps || []).some(stepRequiresCutting);
}

export function ideaMatchesFilters(idea: DIYIdea, filters: DiyFilters): boolean {
  if (filters.maxMinutes !== null) {
    if (idea.estimated_time_minutes === null || idea.estimated_time_minutes > filters.maxMinutes) {
      return false;
    }
  }
  if (filters.noExtraSupplies && effectiveMaterialsNeeded(idea).length > 0) {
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
    return effectiveMaterialsNeeded(a).length - effectiveMaterialsNeeded(b).length;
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
    for (const material of effectiveMaterialsNeeded(idea)) {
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
  return effectiveMaterialsNeeded(idea).filter((m) => !owned.has(normalizeSupply(m)));
}

// One line for the idea card when the picker is active: the gap
// against what the user already has — "You have 3 of 4 supplies.
// Still need: cotton wick." Counts are distinct materials, so a
// repeated entry cannot inflate them.
export function missingSuppliesLabel(idea: DIYIdea, ownedSupplies: string[]): string {
  const materials = effectiveMaterialsNeeded(idea);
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
    return effectiveMaterialsNeeded(a).length - effectiveMaterialsNeeded(b).length;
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

// Parse the maxMinutes query param: missing or blank means
// "Any time" (null, no constraint) — Number(null) is 0, which
// used to clamp to a 5-minute limit on every unfiltered refresh.
export function parseMaxMinutes(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.min(240, Math.max(5, Math.round(value))) : null;
}
