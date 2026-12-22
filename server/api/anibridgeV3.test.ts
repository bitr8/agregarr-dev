import { mappingRelease } from '@server/api/__fixtures__/anibridge';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureAnimeIdsLoaded,
  loadAnimeIds,
  lookupByAniList,
  lookupByMal,
} from './anibridgeV3';

describe('AniBridge mapping cache', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shares refreshes, retains the last valid index on failure, and retries', async () => {
    const valid = mappingRelease({
      $meta: { schema_version: '3.0.3' },
      'anilist:1': { 'tmdb_movie:2': { '1': '1' } },
      'mal:7': { 'tmdb_movie:2': { '1': '1' } },
    });
    const response = (data: unknown) => new Response(JSON.stringify(data));
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(valid))
      .mockResolvedValueOnce(response({ '1': { tmdb_movie_id: 3 } }))
      .mockResolvedValueOnce(response({ $meta: valid.$meta }))
      .mockResolvedValueOnce(
        response({ ...valid, 'mal:7': {}, 'mal:900000': {} })
      )
      .mockResolvedValueOnce(response(valid));
    vi.stubGlobal('fetch', fetch);
    await Promise.all([ensureAnimeIdsLoaded(), ensureAnimeIdsLoaded()]);
    await ensureAnimeIdsLoaded();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(
      'https://github.com/anibridge/anibridge-mappings/releases/download/v3/mappings.min.json'
    );
    await expect(ensureAnimeIdsLoaded(-1)).rejects.toThrow('schema');
    await expect(loadAnimeIds()).rejects.toThrow('Incomplete');
    await expect(ensureAnimeIdsLoaded(-1)).rejects.toThrow('4999 MAL');
    expect(lookupByMal(7, 'movie')).toEqual({ tmdb: '2' });
    expect(lookupByAniList(1, 'movie')).toEqual({ tmdb: '2' });
    await ensureAnimeIdsLoaded(-1);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('only follows one unambiguous alias for a missing media type', async () => {
    const episodes = { '1': '1' };
    const alias = { 'anilist:1': episodes };
    const release = mappingRelease({
      $meta: { schema_version: '3.0.3' },
      'anilist:1': { 'tmdb_show:12:s1': episodes },
      'mal:1': { ...alias, 'tmdb_movie:13': episodes },
      'mal:2': { ...alias, 'tmdb_show:14:s1': episodes },
      'mal:3': {
        ...alias,
        'tmdb_show:15:s1': episodes,
        'tmdb_show:16:s2': episodes,
      },
      'mal:4': { ...alias, 'anilist:2': episodes, 'anilist:3': episodes },
      'mal:5': { 'tmdb_show:17:s0': episodes, 'tmdb_show:17:s1': episodes },
    });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(release)));
    await loadAnimeIds();
    expect(lookupByMal(1, 'tv')).toEqual({ tmdb: '12' });
    expect(lookupByMal(1, 'movie')).toEqual({ tmdb: '13' });
    expect(lookupByMal(2, 'tv')).toEqual({ tmdb: '14' });
    expect(lookupByMal(3, 'tv')).toBeNull();
    expect(lookupByMal(4, 'tv')).toBeUndefined();
    expect(lookupByMal(5, 'tv')).toEqual({ tmdb: '17' });
    expect(lookupByAniList(99, 'tv', 1)).toBeUndefined();
  });

  it('allows a slow stream but aborts after 30 seconds without progress', async () => {
    vi.useFakeTimers();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal(
      'fetch',
      async (_url: string, { signal }: RequestInit) =>
        new Response(
          new ReadableStream({
            start(controller) {
              stream = controller;
              signal?.addEventListener('abort', () =>
                controller.error(new Error('idle'))
              );
            },
          })
        )
    );
    const pending = expect(loadAnimeIds()).rejects.toThrow('idle');
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(20_000);
      stream.enqueue(new Uint8Array([32]));
    }
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;
  });
});
