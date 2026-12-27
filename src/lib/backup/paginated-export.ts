/**
 * Paginated, count-verified table export for GET /api/backup.
 *
 * A bare PostgREST select('*') silently truncates at the
 * server row cap (1000 by default): a backup that drops rows
 * past the cap looks exactly like a complete one. This helper
 * pages with an exact count on every page and refuses to
 * return a partial table:
 *   - every page must report the same exact total,
 *   - no page may exceed the page size,
 *   - rows collected must equal the exact total at the end,
 *   - primary keys (when a key extractor is given) must not
 *     repeat across pages (a shifting sort order would
 *     otherwise duplicate some rows and drop others while the
 *     total still matched).
 * Callers must order by a stable unique key (the primary key)
 * so pages cannot overlap or skip rows between requests.
 */

export const BACKUP_PAGE_SIZE = 500;

export interface ExportPage<Row> {
  data: Row[] | null;
  count: number | null;
  error: unknown;
}

export type FetchExportPage<Row> = (
  from: number,
  to: number,
) => Promise<ExportPage<Row>>;

export async function fetchAllRowsVerified<Row>(
  table: string,
  fetchPage: FetchExportPage<Row>,
  keyOf?: (row: Row) => string,
  pageSize: number = BACKUP_PAGE_SIZE,
): Promise<Row[]> {
  if (!Number.isInteger(pageSize) || pageSize <= 0) {
    throw new Error(`backup export ${table}: pageSize must be a positive integer`);
  }
  const rows: Row[] = [];
  const seenKeys = new Set<string>();
  let expectedTotal: number | null = null;
  for (let from = 0; ; from += pageSize) {
    const { data, count, error } = await fetchPage(from, from + pageSize - 1);
    if (error) throw error;
    if (count === null || !Number.isInteger(count) || count < 0) {
      throw new Error(
        `backup export ${table}: exact count missing on page at ${from}; ` +
        'refusing an unverified backup',
      );
    }
    if (expectedTotal === null) expectedTotal = count;
    else if (count !== expectedTotal) {
      throw new Error(
        `backup export ${table}: row count changed mid-export ` +
        `(${expectedTotal} -> ${count}); retry the backup`,
      );
    }
    const page = data ?? [];
    if (page.length > pageSize) {
      throw new Error(
        `backup export ${table}: page at ${from} returned ${page.length} rows ` +
        `for a ${pageSize}-row page`,
      );
    }
    for (const row of page) {
      if (keyOf) {
        const key = keyOf(row);
        if (seenKeys.has(key)) {
          throw new Error(
            `backup export ${table}: duplicate primary key ${key} across pages; ` +
            'refusing a backup that may have dropped other rows',
          );
        }
        seenKeys.add(key);
      }
      rows.push(row);
    }
    if (rows.length >= expectedTotal) break;
    if (page.length === 0) {
      throw new Error(
        `backup export ${table}: empty page at ${from} with ` +
        `${rows.length}/${expectedTotal} rows collected`,
      );
    }
  }
  if (rows.length !== expectedTotal) {
    throw new Error(
      `backup export ${table}: collected ${rows.length} rows but exact count ` +
      `is ${expectedTotal}; refusing a truncated backup`,
    );
  }
  return rows;
}
