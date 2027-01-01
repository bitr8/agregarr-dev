import { mappingRelease } from '@server/api/__fixtures__/anibridge';
import logger from '@server/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureAnimeIdsLoaded,
  loadAnimeIds,
  lookupByAniList,
  lookupByMal,
} from './animeIds';

vi.mock('@server/logger', () => ({ default: { warn: vi.fn() } }));

const response = (data: unknown) => new Response(JSON.stringify(data));

describe('AniBridge mapping cache', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('propagates a failed first load and lets the next caller retry', async () => {
    vi.resetModules();
    const cold = await import('./animeIds');
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(
        response(mappingRelease({ $meta: { schema_version: '3.0.3' } }))
      );
    vi.stubGlobal('fetch', fetch);
    await expect(cold.ensureAnimeIdsLoaded()).rejects.toThrow('503');
    await cold.ensureAnimeIdsLoaded();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('shares a failed refresh, serves stale mappings and retries after five minutes', async () => {
    vi.useFakeTimers();
    const valid = mappingRelease({
      $meta: { schema_version: '3.0.3' },
      'anilist:1': { 'tmdb_movie:2': { '1': '1' } },
      'mal:7': { 'tmdb_movie:2': { '1': '1' } },
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(valid))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(
        response({ ...valid, 'mal:7': { 'tmdb_movie:3': { '1': '1' } } })
      );
    vi.stubGlobal('fetch', fetch);
    await Promise.all([ensureAnimeIdsLoaded(), ensureAnimeIdsLoaded()]);
    await ensureAnimeIdsLoaded();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(
      'https://github.com/anibridge/anibridge-mappings/releases/download/v3/mappings.min.json'
    );
    vi.advanceTimersByTime(12 * 60 * 60 * 1000 + 1);
    await Promise.all([ensureAnimeIdsLoaded(), ensureAnimeIdsLoaded()]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5 * 60 * 1000 - 1);
    await ensureAnimeIdsLoaded();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(lookupByMal(7, 'movie')).toEqual({ tmdb: '2' });
    expect(lookupByAniList(1, 'movie')).toEqual({ tmdb: '2' });
    vi.advanceTimersByTime(1);
    await ensureAnimeIdsLoaded();
    expect(lookupByMal(7, 'movie')).toEqual({ tmdb: '3' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('rejects invalid releases without replacing the last valid mapping', async () => {
    const meta = { schema_version: '3.0.3' };
    const valid = mappingRelease({
      $meta: meta,
      'mal:7': { 'tmdb_movie:2': { '1': '1' } },
    });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(response(valid))
        .mockResolvedValueOnce(response({}))
        .mockResolvedValueOnce(response({ $meta: meta }))
        .mockResolvedValueOnce(
          response({ ...valid, 'mal:7': {}, 'mal:900000': {} })
        )
    );
    await loadAnimeIds();
    await expect(loadAnimeIds()).rejects.toThrow('schema');
    await expect(loadAnimeIds()).rejects.toThrow('Incomplete');
    await expect(loadAnimeIds()).rejects.toThrow('4999 MAL');
    expect(lookupByMal(7, 'movie')).toEqual({ tmdb: '2' });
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
      'mal:6': { ...alias, 'anilist:2': episodes, 'tvdb_show:18:s1': episodes },
      'mal:7': { ...alias, 'tvdb_show:19:s0': episodes },
      'anilist:2': { 'tmdb_show:20:s1': episodes },
    });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(release)));
    await loadAnimeIds();
    expect(lookupByMal(1, 'tv')).toEqual({ tmdb: '12' });
    expect(lookupByMal(1, 'movie')).toEqual({ tmdb: '13' });
    expect(lookupByMal(2, 'tv')).toEqual({ tmdb: '14' });
    expect(lookupByMal(3, 'tv')).toBeNull();
    expect(lookupByMal(4, 'tv')).toBeUndefined();
    expect(lookupByMal(5, 'tv')).toEqual({ tmdb: '17' });
    expect(lookupByMal(6, 'tv')).toEqual({ tvdb: '18' });
    expect(lookupByAniList(2, 'tv', 6)).toEqual({ tmdb: '20' });
    expect(lookupByAniList(2, 'tv', 7)).toEqual({ tmdb: '20' });
    expect(lookupByMal(7, 'tv')).toEqual({
      tvdb: '19',
      specialsOnly: true,
      plexFallback: { provider: 'tmdb', id: '12' },
    });
    expect(lookupByAniList(99, 'tv', 1)).toBeUndefined();
  });

  it('keeps conflicting TV targets and movie IDs out of paired lookups', async () => {
    const episodes = { '1': '1' };
    const release = mappingRelease({
      $meta: { schema_version: '3.0.3' },
      'anilist:1': { 'tmdb_show:10:s1': episodes },
      'mal:1': {
        'anilist:1': episodes,
        'tmdb_show:20:s1': episodes,
        'tvdb_show:21:s1': episodes,
      },
      'anilist:2': { 'tmdb_show:30:s1': episodes, 'tmdb_show:31:s2': episodes },
      'mal:2': { 'anilist:2': episodes, 'tvdb_show:32:s1': episodes },
      'anilist:3': { 'tvdb_movie:11': episodes },
      'mal:3': {
        'anilist:3': episodes,
        'tmdb_show:20:s1': episodes,
        'tmdb_movie:22': episodes,
      },
    });
    vi.stubGlobal('fetch', async () => response(release));
    await loadAnimeIds();
    expect(lookupByAniList(1, 'tv', 1)).toEqual({ tmdb: '10' });
    expect(lookupByAniList(2, 'tv', 2)).toBeNull();
    expect(lookupByAniList(3, 'movie', 3)).toEqual({ tvdb: '11' });
    expect(lookupByMal(3, 'movie')).toEqual({ tmdb: '22' });
  });

  it.each([
    ['30 seconds idle', 3, 30_000],
    ['ten minutes total', 29, 20_000],
  ] as const)(
    'aborts a slow stream after %s',
    async (_reason, chunks, remaining) => {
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
                  controller.error(new Error('aborted'))
                );
              },
            })
          )
      );
      const pending = expect(loadAnimeIds()).rejects.toThrow('aborted');
      for (let i = 0; i < chunks; i++) {
        await vi.advanceTimersByTimeAsync(20_000);
        stream.enqueue(new Uint8Array([32]));
      }
      await vi.advanceTimersByTimeAsync(remaining - 1);
      expect(stream.desiredSize).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(stream.desiredSize).toBeNull();
      await pending;
      expect(vi.getTimerCount()).toBe(0);
    }
  );
});
