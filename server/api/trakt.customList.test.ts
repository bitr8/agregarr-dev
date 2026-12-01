import { describe, expect, it, vi } from 'vitest';
import TraktAPI from './trakt';

const LIST = 'https://app.trakt.tv/users/johnthebarber/lists/christmas-movies';

const item = (n: number) => ({
  rank: n,
  type: 'movie',
  movie: { title: `Movie ${n}`, ids: { tmdb: n } },
});

// Live Trakt 01/12: limit=9999 still returns 250 per page; pages held 250, 250, 230.
function mockPages(api: TraktAPI, sizes: number[], pageCountHeader = true) {
  const get = vi.fn(
    async (_path: string, opts: { params: { page: number } }) => {
      const page = opts.params.page;
      const start = sizes.slice(0, page - 1).reduce((a, b) => a + b, 0);
      const data = Array.from({ length: sizes[page - 1] ?? 0 }, (_, i) =>
        item(start + i + 1)
      );
      return {
        data,
        headers: pageCountHeader
          ? { 'x-pagination-page-count': String(sizes.length) }
          : {},
      };
    }
  );
  (api as unknown as { axios: { get: typeof get } }).axios.get = get;
  return get;
}

describe('TraktAPI.getCustomList', () => {
  it('follows every page of a list longer than one page', async () => {
    const api = new TraktAPI('client-id');
    const get = mockPages(api, [250, 250, 230]);
    const items = await api.getCustomList(LIST, 9999);
    expect(items).toHaveLength(730);
    expect(get).toHaveBeenCalledTimes(3);
    expect(get.mock.calls.map((c) => c[1].params.page)).toEqual([1, 2, 3]);
    expect(new Set(items.map((i) => i.movie?.ids.tmdb)).size).toBe(730);
  });

  it('stops once the requested limit is filled', async () => {
    const api = new TraktAPI('client-id');
    const get = mockPages(api, [250, 250, 230]);
    const items = await api.getCustomList(LIST, 300);
    expect(items).toHaveLength(300);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('makes one request for a list that fits on one page', async () => {
    const api = new TraktAPI('client-id');
    const get = mockPages(api, [40]);
    expect(await api.getCustomList(LIST, 9999)).toHaveLength(40);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('stops after one page when Trakt sends no page count', async () => {
    const api = new TraktAPI('client-id');
    const get = mockPages(api, [250, 250], false);
    expect(await api.getCustomList(LIST, 9999)).toHaveLength(250);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
