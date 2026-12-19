import type { CollectionConfig } from '@server/lib/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { discover } = vi.hoisted(() => ({ discover: vi.fn() }));

vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getAdvancedDiscoverMovies = discover;
  },
}));
vi.mock('@server/lib/collections/utils/RandomListManager', () => ({
  RandomListManager: { getRandomUrlWithTitle: vi.fn(async () => null) },
}));
vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
vi.mock('@server/entity/CollectionMetadata', () => ({
  CollectionMetadata: class {},
}));
vi.mock('@server/entity/PosterTemplate', () => ({ PosterTemplate: class {} }));
vi.mock('@server/entity/User', () => ({ User: class {} }));
vi.mock('@server/api/imdbRatings', () => ({ default: class {} }));
vi.mock('@server/lib/cache', () => ({
  default: { getCache: vi.fn(() => ({ data: {} })) },
}));
vi.mock('@server/lib/posterStorage', () => ({ generatePoster: vi.fn() }));
vi.mock('@server/lib/collections/services/ServiceUserManager', () => ({
  serviceUserManager: {},
}));
vi.mock('@server/lib/collections/utils/TemplateEngine', () => ({
  templateEngine: {},
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    plex: {
      libraries: [{ key: '4', type: 'movie' }],
      collectionConfigs: [],
    },
    save: vi.fn(),
  }),
  getTmdbLanguage: vi.fn(async () => 'en'),
}));

import { RandomListManager } from '@server/lib/collections/utils/RandomListManager';
import { TmdbCollectionSync } from './tmdb';

const cfg = (extra: Record<string, unknown> = {}): CollectionConfig =>
  ({
    id: 'cfg-1',
    name: 'Adv',
    type: 'tmdb',
    subtype: 'advanced_custom_tmdb',
    libraryId: '4',
    isActive: true,
    maxItems: 0,
    tmdbAdvancedFilters: {
      filterGroups: [
        {
          id: 'g1',
          operator: 'and',
          filters: [
            { id: 'f1', field: 'with_genres', operator: 'and', value: '28' },
          ],
        },
      ],
    },
    ...extra,
  } as unknown as CollectionConfig);

const fullPage = (page: number) => ({
  results: Array.from({ length: 20 }, (_, i) => ({ id: page * 100 + i })),
  total_pages: 5,
});

describe('advanced discover first-page failure', () => {
  beforeEach(() => {
    discover.mockReset();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects when page 1 fails with the error the TMDB client throws', async () => {
    discover.mockRejectedValue(
      new Error(
        '[TMDB] Failed to fetch advanced discover movies: Request failed with status code 404'
      )
    );
    const result = new TmdbCollectionSync().fetchSourceData(cfg()).then(
      () => 'resolved',
      (e: unknown) => e
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toMatchObject({ type: 'api_error' });
  });

  it('rejects after 1 + 3 attempts when page 1 keeps returning 500', async () => {
    discover.mockRejectedValue({ response: { status: 500 } });
    const result = new TmdbCollectionSync().fetchSourceData(cfg()).then(
      () => 'resolved',
      (e: unknown) => e
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toMatchObject({ type: 'api_error' });
    expect(discover).toHaveBeenCalledTimes(4);
  });

  it('keeps the partial list when a later page fails', async () => {
    discover.mockImplementation(async ({ page }: { page: number }) => {
      if (page === 1) return fullPage(1);
      throw { response: { status: 404 } };
    });
    const out = await new TmdbCollectionSync().fetchSourceData(cfg());
    expect(out).toHaveLength(20);
    expect(discover).toHaveBeenCalledTimes(2);
  });
});

describe('fetchSourceData argument order', () => {
  it('passes the library cache to the random list picker', async () => {
    const libraryCache = { '4': { items: [] } } as never;
    const spy = vi.mocked(RandomListManager.getRandomUrlWithTitle);
    spy.mockClear();
    await new TmdbCollectionSync().fetchSourceData(
      cfg({ subtype: 'random_custom_tmdb' }),
      { useCache: false } as never,
      libraryCache
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][3]).toBe(libraryCache);
  });
});
