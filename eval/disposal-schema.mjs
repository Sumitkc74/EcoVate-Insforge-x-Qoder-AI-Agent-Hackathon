// Disposal output schema for eval scorers (item 10): the route
// enum and the recyclable boolean|null rule, validated on both
// gold labels and prediction rows before any score is printed.
// A route outside the enum or a recyclable value like "yes"/1
// is a malformed file (exit 2), never a scored miss — otherwise
// a typo'd route would silently count as a wrong answer and a
// string "false" could compare unequal to boolean false.
// Mirrors src/lib/disposal-output.ts; a test asserts the route
// lists stay identical.
export const DISPOSAL_ROUTES = [
  'recycle',
  'compost',
  'general_waste',
  'retail_drop_off',
  'specialist_collection',
  'check_local_rules',
  'unknown',
];

export const isDisposalRoute = (v) =>
  typeof v === 'string' && DISPOSAL_ROUTES.includes(v);
export const isRecyclableValue = (v) =>
  v === true || v === false || v === null;

/**
 * Problems with one disposal-shaped row. `routeKey` /
 * `recyclableKey` name the fields (gold_route/gold_recyclable
 * on labels, disposal_recommendation/recyclable on
 * predictions). Cross-field: recyclable true only with the
 * recycle route, and the recycle route only with true.
 */
export function disposalRowProblems(row, routeKey, recyclableKey) {
  const problems = [];
  if (!row || typeof row !== 'object') return ['row is not an object'];
  if (!isDisposalRoute(row[routeKey])) {
    problems.push(
      `${routeKey} ${JSON.stringify(row[routeKey])} is not one of ${DISPOSAL_ROUTES.join(', ')}`);
  }
  if (!(recyclableKey in row) || !isRecyclableValue(row[recyclableKey])) {
    problems.push(
      `${recyclableKey} ${JSON.stringify(row[recyclableKey])} is not boolean or null`);
  }
  if (row[recyclableKey] === true && row[routeKey] !== 'recycle') {
    problems.push('recyclable true with a non-recycle route is contradictory');
  }
  if (row[routeKey] === 'recycle' && row[recyclableKey] !== true) {
    problems.push('recycle route must carry recyclable true');
  }
  return problems;
}
