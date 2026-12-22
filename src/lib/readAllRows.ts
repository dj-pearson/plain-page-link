/**
 * Reads every row of a query, however many there are (US-713).
 *
 * The API returns at most about 1,000 rows to one request whatever `limit`
 * asks for, and says nothing about the rest. The first page therefore asks for
 * the exact count too, and any further pages are fetched only when it says
 * there are some: a short list still costs one request.
 */
export const READ_PAGE = 1000;
const PAGES_AT_ONCE = 4;

interface Page<T> {
  data: T[] | null;
  error: unknown;
  count?: number | null;
}

/**
 * `readPage` must give the rows a total order (end with the id), or a row could
 * fall between two pages. `counted` is true for the first page only; pass
 * `{ count: 'exact' }` to select() then.
 */
export async function readAllRows<T extends { id: string }>(
  readPage: (from: number, to: number, counted: boolean) => PromiseLike<Page<T>>
): Promise<T[]> {
  const first = await readPage(0, READ_PAGE - 1, true);
  if (first.error) throw first.error;
  const rows = first.data ?? [];
  const total = first.count ?? rows.length;
  if (rows.length === 0 || rows.length >= total) return rows;

  // The server may be set to give fewer than was asked for: step by what came.
  const step = rows.length;
  const starts: number[] = [];
  for (let from = step; from < total; from += step) starts.push(from);

  const byId = new Map(rows.map((row) => [row.id, row]));
  for (let i = 0; i < starts.length; i += PAGES_AT_ONCE) {
    const pages = await Promise.all(
      starts.slice(i, i + PAGES_AT_ONCE).map((from) => readPage(from, from + step - 1, false))
    );
    for (const page of pages) {
      if (page.error) throw page.error;
      // Someone added in another tab meanwhile can push a row onto two pages.
      for (const row of page.data ?? []) byId.set(row.id, row);
    }
  }
  return [...byId.values()];
}
