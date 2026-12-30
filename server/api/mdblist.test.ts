import { describe, expect, it, vi } from 'vitest';
import MDBListAPI from './mdblist';

vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const CHART =
  'https://mdblist.com/lists/official/movies/justwatch-streaming-charts';

function setup(data: unknown) {
  const api = new MDBListAPI('key');
  const get = vi.fn(async () => ({ data }));
  (api as unknown as { axios: { get: typeof get } }).axios.get = get;
  return { api, get };
}

const row = (rank: number, tmdb: number | null) => ({
  rank,
  title: `Title ${rank}`,
  year: 2026,
  ids: { imdb: `tt${rank}`, tmdb, tvdb: null },
});

describe('MDBListAPI.getCustomList', () => {
  it('sends the chart filters and maps rows to list items', async () => {
    const { api, get } = setup({ results: [row(1, 11), row(2, null)] });
    const list = await api.getCustomList(
      `${CHART}?locale=en_US&rank=1&provider=nfx&apikey=other`,
      { limit: 9999 }
    );

    expect(get).toHaveBeenCalledWith('/justwatch/streaming-charts/movie', {
      params: { locale: 'en_US', rank: '1', provider: 'nfx' },
    });
    expect(list.shows).toEqual([]);
    expect(list.movies).toHaveLength(1);
    expect(list.movies[0]).toMatchObject({
      id: 11,
      rank: 1,
      title: 'Title 1',
      release_year: 2026,
      mediatype: 'movie',
    });
  });

  it('puts a shows chart under shows', async () => {
    const { api, get } = setup({ results: [row(1, 11)] });
    const list = await api.getCustomList(CHART.replace('movies', 'shows'));

    expect(get).toHaveBeenCalledWith('/justwatch/streaming-charts/show', {
      params: {},
    });
    expect(list.movies).toEqual([]);
    expect(list.shows[0]).toMatchObject({ id: 11, mediatype: 'show' });
  });

  it.each([
    [
      'https://mdblist.com/lists/official/shows/trending',
      '/lists/official/trending/items',
      { limit: 9999, mediatype: 'show' },
    ],
    [
      'https://mdblist.com/lists/official/trending',
      '/lists/official/trending/items',
      { limit: 9999, mediatype: undefined },
    ],
    [
      'https://mdblist.com/lists/external/12345',
      '/external/lists/12345/items',
      { limit: 9999 },
    ],
  ])('%s reads %s', async (url, path, params) => {
    const { api, get } = setup({ movies: [], shows: [] });
    await api.getCustomList(url, { limit: 9999 });
    expect(get).toHaveBeenCalledWith(path, { params });
  });

  it.each([
    ['https://mdblist.com/lists/123?sort=rank', '/lists/123/items'],
    [`https://mdblist.com/lists/123?ref=${CHART}`, '/lists/123/items'],
    ['https://MDBLIST.COM/lists/123', '/lists/123/items'],
    ['mdblist.com/lists/someone/my-list', '/lists/someone/my-list/items'],
    [
      'https://mdblist.com/lists/someone/my-list#top',
      '/lists/someone/my-list/items',
    ],
    [
      'https://mdblist.com/lists/someone/my-list?sort=rank',
      '/lists/someone/my-list/items',
    ],
  ])('still reads %s from %s', async (url, path) => {
    const { api, get } = setup({ movies: [], shows: [] });
    await api.getCustomList(url, { limit: 9999 });
    expect(get).toHaveBeenCalledWith(
      path,
      expect.objectContaining({
        params: expect.objectContaining({ limit: 9999, sort: undefined }),
      })
    );
  });

  it('rejects chart filters when the URL names no media type', async () => {
    const { api, get } = setup({ movies: [], shows: [] });
    await expect(
      api.getCustomList(`${CHART.replace('movies/', '')}?provider=nfx`)
    ).rejects.toThrow('/movies/ or /shows/');
    expect(get).not.toHaveBeenCalled();
  });

  it('rejects a list path on another domain', async () => {
    const { api, get } = setup({ movies: [], shows: [] });
    await expect(
      api.getCustomList('https://example.com/lists/123')
    ).rejects.toThrow('Invalid MDBList URL format');
    expect(get).not.toHaveBeenCalled();
  });

  it('fails on a cached chart error instead of returning an empty list', async () => {
    const { api } = setup({ results: [], error: 'could not be refreshed' });
    await expect(api.getCustomList(CHART)).rejects.toThrow(
      'could not be refreshed'
    );
  });

  it('keeps older rows when MDBList could not refresh the chart', async () => {
    const { api } = setup({ results: [row(1, 11)], error: 'stale' });
    expect((await api.getCustomList(CHART)).movies).toHaveLength(1);
  });
});
