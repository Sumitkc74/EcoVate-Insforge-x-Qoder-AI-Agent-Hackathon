/**
 * Scan-row persistence when an optional column is missing.
 *
 * Several scans columns arrive by one-time migrations (diy_ideas,
 * scan_source, image_hash, material_condition /
 * disposal_recommendation in 0016, packaging_size_band, and
 * disposal_input in 0020). Until a migration runs, PostgREST
 * rejects any insert/update/select naming that column.
 *
 * The old fallback dropped EVERY optional field when any one of
 * them was missing — so a database missing only disposal_input
 * (0020 not run) silently lost the DIY ideas, scan source, image
 * hash, condition, disposal route and size band too, and nothing
 * in the response said so. This helper instead:
 *  - reads the one column the database actually named in its
 *    error, drops only that column, and retries (repeating if a
 *    second column is also missing);
 *  - never guesses: an error that names no known optional
 *    column is returned as-is, with nothing dropped;
 *  - reports every dropped field, so callers can expose the
 *    degraded persistence (persistenceDegraded / droppedFields /
 *    saveWarning) instead of presenting a partial save as full.
 *
 * Pure and dependency-free so it is unit-testable without
 * Supabase env vars; callers pass the actual query as `attempt`.
 */

/** Optional scans columns a missing-column fallback may drop. */
export const OPTIONAL_SCAN_COLUMNS = [
  'diy_ideas',
  'scan_source',
  'image_hash',
  'material_condition',
  'disposal_recommendation',
  'packaging_size_band',
  'disposal_input',
  'corrected_weight_kg',
  'corrected_material_breakdown',
] as const;

export type OptionalScanColumn = (typeof OPTIONAL_SCAN_COLUMNS)[number];

/** Migration that adds each optional column, for owner warnings. */
export const OPTIONAL_SCAN_COLUMN_MIGRATION: Record<string, string> = {
  material_condition: 'supabase/migrations/0016_scan_disposal.sql',
  disposal_recommendation: 'supabase/migrations/0016_scan_disposal.sql',
  disposal_input: 'supabase/migrations/0020_scan_disposal_input.sql',
};

/** Plain-English name per column, for the user-facing warning. */
const COLUMN_LABEL: Record<string, string> = {
  diy_ideas: 'DIY ideas',
  scan_source: 'how the scan was read',
  image_hash: 'duplicate-photo check',
  material_condition: 'material condition',
  disposal_recommendation: 'disposal recommendation',
  packaging_size_band: 'packaging size',
  disposal_input: 'disposal details',
  corrected_weight_kg: 'corrected weight',
  corrected_material_breakdown: 'corrected material split',
};

interface DbErrorLike {
  code?: unknown;
  message?: unknown;
  details?: unknown;
  hint?: unknown;
}

/**
 * The optional column a missing-column error names, or null.
 * Handles the PostgREST schema-cache shape (PGRST204: "Could not
 * find the 'disposal_input' column of 'scans' in the schema
 * cache") and the Postgres shape (42703: column
 * "disposal_input" of relation "scans" does not exist / column
 * scans.disposal_input does not exist). Only columns the caller
 * actually tried to write/read (candidates) can match, and only
 * on a missing-column error — a constraint error that merely
 * mentions a column name must not trigger a drop.
 */
export function missingOptionalColumn(
  error: unknown,
  candidates: readonly string[],
): string | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as DbErrorLike;
  const code = typeof e.code === 'string' ? e.code : '';
  const text = [e.message, e.details, e.hint]
    .filter((v): v is string => typeof v === 'string')
    .join(' ');
  const missingColumnError =
    code === '42703' || code === 'PGRST204'
    || /could not find the '[^']+' column/i.test(text)
    || /column (?:\w+\.)?"?\w+"? (?:of relation "\w+" )?does not exist/i.test(text);
  if (!missingColumnError) return null;
  for (const column of candidates) {
    const named = new RegExp(
      `(?:'${column}'|"${column}"|\\b${column}\\b)`,
    );
    // The column must be named as the missing one, not merely
    // present somewhere in the message.
    const asMissing = new RegExp(
      `(?:could not find the '${column}' column|column (?:\\w+\\.)?"?${column}"? (?:of relation "\\w+" )?does not exist)`,
      'i',
    );
    if (asMissing.test(text)) return column;
    // Bare 42703/PGRST204 with the column named and no other
    // candidate named: still unambiguous.
    if ((code === '42703' || code === 'PGRST204') && named.test(text)
      && candidates.filter((c) => new RegExp(`\\b${c}\\b`).test(text)).length === 1) {
      return column;
    }
  }
  return null;
}

export interface PersistenceAttemptResult<T> {
  data: T | null;
  error: unknown;
}

export interface PersistenceOutcome<T> {
  data: T | null;
  /** Final error, or null when a (possibly degraded) write landed. */
  error: unknown;
  /** Optional columns dropped because the database lacks them. */
  droppedFields: string[];
  /** True when the row saved without every field it should carry. */
  persistenceDegraded: boolean;
  /**
   * Critical columns the database lacks (write helper only).
   * Non-empty means NO write landed: the caller must fail
   * without any partial persistence to reconcile.
   */
  criticalDroppedFields?: string[];
}

/**
 * Run a scan-row insert/update, dropping only the optional
 * column each missing-column error names and retrying. Fields
 * not named by an error are never dropped. A non-missing-column
 * error (or one naming no known optional column) stops the
 * loop and is returned with whatever was already dropped.
 */
export async function writeScanRowWithFallback<T>(
  row: Record<string, unknown>,
  attempt: (row: Record<string, unknown>) => Promise<PersistenceAttemptResult<T>>,
  options: { criticalColumns?: readonly string[] } = {},
): Promise<PersistenceOutcome<T>> {
  // Critical columns are decided BEFORE any retry: when the
  // database lacks one, the write must not land at all. The
  // dedupe pathway used to drop-and-retry first and only then
  // notice a critical field (condition/size) was missing, so
  // derived fields saved while the API reported 503 — stored
  // condition and stored figures split apart. A missing-column
  // error means that attempt wrote nothing (PostgREST/Postgres
  // reject the whole statement), so refusing the retry makes
  // the failure atomic: no partial persistence.
  const critical = new Set(options.criticalColumns ?? []);
  let current: Record<string, unknown> = { ...row };
  const droppedFields: string[] = [];
  for (;;) {
    const { data, error } = await attempt(current);
    if (!error) {
      return {
        data, error: null, droppedFields,
        persistenceDegraded: droppedFields.length > 0,
        criticalDroppedFields: [],
      };
    }
    const candidates = OPTIONAL_SCAN_COLUMNS.filter(
      (column) => column in current && !droppedFields.includes(column),
    );
    const missing = missingOptionalColumn(error, candidates);
    if (!missing) {
      return {
        data: null, error, droppedFields,
        persistenceDegraded: droppedFields.length > 0,
        criticalDroppedFields: [],
      };
    }
    if (critical.has(missing)) {
      return {
        data: null, error,
        droppedFields: [...droppedFields, missing],
        persistenceDegraded: true,
        criticalDroppedFields: [missing],
      };
    }
    droppedFields.push(missing);
    const rest = { ...current };
    delete rest[missing];
    current = rest;
  }
}

/**
 * Same fallback for a column-list select (the dedupe lookup):
 * remove only the named optional column from the list and
 * retry, so one missing column cannot blank the condition,
 * size, correction and disposal fields the answer is built from.
 */
export async function selectScanColumnsWithFallback<T>(
  columns: readonly string[],
  attempt: (columns: string) => Promise<PersistenceAttemptResult<T>>,
): Promise<PersistenceOutcome<T>> {
  let current = [...columns];
  const droppedFields: string[] = [];
  for (;;) {
    const { data, error } = await attempt(current.join(', '));
    if (!error) {
      return {
        data, error: null, droppedFields,
        persistenceDegraded: droppedFields.length > 0,
      };
    }
    const candidates = OPTIONAL_SCAN_COLUMNS.filter(
      (column) => current.includes(column) && !droppedFields.includes(column),
    );
    const missing = missingOptionalColumn(error, candidates);
    if (!missing) {
      return {
        data: null, error, droppedFields,
        persistenceDegraded: droppedFields.length > 0,
      };
    }
    droppedFields.push(missing);
    current = current.filter((column) => column !== missing);
  }
}

/**
 * User-facing warning for a degraded save, or null when nothing
 * was dropped. Plain English, names what may not show on
 * reopen; the machine-readable field list rides separately as
 * droppedFields.
 */
export function degradedPersistenceWarning(
  droppedFields: readonly string[],
): string | null {
  if (droppedFields.length === 0) return null;
  const labels = droppedFields.map((field) => COLUMN_LABEL[field] || field);
  return `Your scan was saved, but ${labels.join(', ')} could not be stored yet, so that may not show when you reopen it.`;
}
