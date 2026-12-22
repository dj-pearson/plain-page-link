import { describe, expect, it, vi } from 'vitest';
import { readAllRows } from './readAllRows';

/** A table of `size` rows behind a server that returns at most `cap` at a time. */
function server(size: number, cap = 1000) {
  const all = Array.from({ length: size }, (_, i) => ({ id: `c-${i}` }));
  return vi.fn(async (from: number, to: number, counted: boolean) => ({
    data: all.slice(from, Math.min(to + 1, from + cap)),
    error: null,
    count: counted ? size : null,
  }));
}

describe('readAllRows', () => {
  it('reads all 2,500 rows, each once, in order', async () => {
    const rows = await readAllRows(server(2500));
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 2500 }, (_, i) => `c-${i}`));
  });

  it('asks once for a list that fits in the first page', async () => {
    const read = server(50);
    expect(await readAllRows(read)).toHaveLength(50);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('still finds everyone when the server gives fewer rows than were asked for', async () => {
    expect(await readAllRows(server(2050, 100))).toHaveLength(2050);
  });

  it('counts a row seen on two pages once', async () => {
    const rows = await readAllRows(async (from) => ({
      data: from === 0 ? [{ id: 'a' }, { id: 'b' }] : [{ id: 'b' }, { id: 'c' }],
      error: null,
      count: 4,
    }));
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('fails rather than returning part of the list', async () => {
    const down = new Error('down');
    await expect(
      readAllRows(async (from) =>
        from === 0 ? { data: [{ id: 'a' }], error: null, count: 2 } : { data: null, error: down }
      )
    ).rejects.toBe(down);
  });
});
