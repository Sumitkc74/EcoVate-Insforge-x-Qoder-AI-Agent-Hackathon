/**
 * Runtime schema for disposal-engine output (item 10).
 *
 * assessDisposal is typed, but its output crosses JSON
 * boundaries (API responses, benchmark prediction files,
 * stored scan rows) where types no longer protect it: a route
 * string outside the enum or a recyclable value that is not
 * boolean|null ("yes", 1, "false") would silently score or
 * display as something it is not. Every producer validates
 * before emitting; every scorer validates before scoring
 * (eval/disposal-schema.mjs mirrors this list for .mjs code,
 * and a test asserts the two lists stay identical).
 */
import { DISPOSAL_ROUTES, type DisposalAssessment, type DisposalRecommendation } from './disposal';

export { DISPOSAL_ROUTES };


export function isDisposalRoute(value: unknown): value is DisposalRecommendation {
  return typeof value === 'string'
    && (DISPOSAL_ROUTES as readonly string[]).includes(value);
}

/** recyclable is exactly true, false, or null — nothing else. */
export function isRecyclableValue(value: unknown): value is boolean | null {
  return value === true || value === false || value === null;
}

/**
 * Problems with a disposal-shaped object, [] when valid.
 * Checks the route enum, the recyclable bool/null schema, and
 * the cross-field rule that only the recycle route may claim
 * recyclable true (a general-waste/specialist/check-local
 * answer claiming recyclable is a contradiction, not a route).
 */
export function validateDisposalOutput(value: unknown): string[] {
  if (!value || typeof value !== 'object') {
    return ['disposal output is not an object'];
  }
  const v = value as Record<string, unknown>;
  const problems: string[] = [];
  if (!isDisposalRoute(v['disposal_recommendation'])) {
    problems.push(
      `disposal_recommendation ${JSON.stringify(v['disposal_recommendation'])} `
      + `is not one of ${DISPOSAL_ROUTES.join(', ')}`,
    );
  }
  if (!isRecyclableValue(v['recyclable'])) {
    problems.push(
      `recyclable ${JSON.stringify(v['recyclable'])} is not boolean or null`,
    );
  }
  if (v['recyclable'] === true && v['disposal_recommendation'] !== 'recycle') {
    problems.push(
      'recyclable true with a non-recycle route is contradictory',
    );
  }
  if (v['disposal_recommendation'] === 'recycle' && v['recyclable'] !== true) {
    problems.push('recycle route must carry recyclable true');
  }
  return problems;
}

/**
 * Validate an assessment about to leave the server. On any
 * problem, fail safe to unknown/null rather than emitting a
 * route outside the schema — an unrouteable answer must never
 * reach the user or a benchmark file as a confident route.
 */
export function checkedDisposal(
  assessment: DisposalAssessment,
): DisposalAssessment {
  const problems = validateDisposalOutput(assessment);
  if (problems.length === 0) return assessment;
  console.error('Disposal output failed schema validation:', problems);
  return {
    ...assessment,
    recyclable: null,
    disposal_recommendation: 'unknown',
    local_eligibility: 'unknown',
    local_acceptance: 'not_applicable',
    disposal_note: 'Disposal could not be worked out for this item. Check your local rules.',
  };
}
