/**
 * Pagination helpers for PostgREST / Storage reads.
 *
 * PostgREST caps a response at a server-side row limit (1000 by
 * default on Supabase) and silently returns only the first page —
 * summing "all" user_actions from one unpaged select undercounts
 * once a user passes that many rows. The aggregate alternative
 * (impact_score.sum()) returned no sum on the dashboard and 500'd
 * grouped on the leaderboard, so reads page through with range()
 * instead. Callers must order by a stable key (id) so pages do
 * not overlap or skip rows between requests.
 */

export const PAGE_SIZE = 1000;

type PageResult<T> = { data: T[] | null; error: unknown };

// Fetch every row: pages of `pageSize` until a short page arrives.
// Throws the page error so callers fail loudly instead of summing
// a partial list as if it were the whole.
export async function fetchAllRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pageSize: number = PAGE_SIZE,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

// Which of `wanted` names exist in a paged listing? Pages until
// every wanted name is found or the listing is exhausted (a short
// page) — a name beyond the first page must not read as missing.
// Throws the listing error; the caller decides fail-open/closed.
export async function findExistingNames(
  wanted: ReadonlySet<string>,
  listPage: (limit: number, offset: number) => PromiseLike<PageResult<{ name: string }>>,
  pageSize: number = PAGE_SIZE,
): Promise<Set<string>> {
  const found = new Set<string>();
  for (let offset = 0; found.size < wanted.size; offset += pageSize) {
    const { data, error } = await listPage(pageSize, offset);
    if (error) throw error;
    const page = data || [];
    for (const entry of page) {
      if (wanted.has(entry.name)) found.add(entry.name);
    }
    if (page.length < pageSize) break;
  }
  return found;
}
