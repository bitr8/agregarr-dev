import { loadAnimeIds } from '@server/api/animeIds';
import type PlexAPI from '@server/api/plexapi';
import { mappingRelease } from '@server/api/__fixtures__/anibridge';
import { prefetchAllLibraryItems } from '@server/lib/collections/core/CollectionUtilities';
import { autoRequestService } from '@server/lib/collections/services/AutoRequestService';
import { handlePlaceholderCleanup } from '@server/lib/placeholders/services/PlaceholderCleanup';
import type { CollectionConfig } from '@server/lib/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@server/lib/collections/services/AutoRequestService', () => ({
  autoRequestService: { processAutoRequests: vi.fn() },
}));
vi.mock('@server/lib/placeholders/services/PlaceholderCleanup', () => ({
  handlePlaceholderCleanup: vi.fn(),
}));
vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
vi.mock('@server/entity/CollectionMetadata', () => ({
  CollectionMetadata: class {},
}));
vi.mock('@server/entity/CollectionMissingItems', () => ({
  CollectionMissingItems: class {},
}));
vi.mock('@server/entity/PosterTemplate', () => ({ PosterTemplate: class {} }));
vi.mock('@server/entity/User', () => ({ User: class {} }));
vi.mock('@server/api/imdbRatings', () => ({ default: class {} }));
vi.mock('@server/lib/cache', () => ({ default: { getCache: vi.fn() } }));
vi.mock('@server/lib/posterStorage', () => ({ generatePoster: vi.fn() }));
vi.mock('@server/lib/collections/services/ServiceUserManager', () => ({
  serviceUserManager: {},
}));
vi.mock('@server/lib/collections/utils/TemplateEngine', () => ({
  templateEngine: { processTemplate: (t: string) => t },
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    globalExclusions: { movies: [], shows: [] },
    plex: {
      collectionConfigs: [],
      libraries: [
        { key: '1', type: 'show' },
        { key: '2', type: 'movie' },
      ],
    },
  }),
}));

import { AnilistCollectionSync } from './anilist';

const episodes = { '1-12': '1-12' };
const overgeared = {
  'tmdb_show:324502:s1': episodes,
  'tvdb_show:478752:s1': episodes,
  'mal:64340': episodes,
  'anidb:20077:R': episodes,
};
const data = mappingRelease({
  $meta: { schema_version: '3.0.3' },
  'mal:20505': { 'anilist:20480': episodes, 'tmdb_movie:726213': episodes },
  'anilist:20480': { 'tmdb_movie:726213': episodes },
  'anilist:212888': overgeared,
  'mal:64340': { ...overgeared, 'anilist:212888': episodes },
  'anilist:2': {
    'tmdb_movie:324502': episodes,
    'imdb_movie:tt0123456': episodes,
  },
  'anilist:3': { 'tmdb_show:15:s1': episodes, 'tmdb_show:16:s2': episodes },
  'anilist:4': { 'tmdb_show:20:s1': episodes, 'tmdb_show:20:s2': episodes },
  'anilist:6': {
    'tmdb_show:324502:s2': episodes,
    'tvdb_show:478752:s2': episodes,
  },
  'anilist:5': { 'tmdb_show:21:s1': { '1-': null } },
  'anilist:7': { 'tmdb_show:12:s0': episodes, 'tvdb_show:14:s0': episodes },
  'anilist:541': { 'tmdb_show:43004:s3': episodes },
  'mal:541': {
    'anilist:541': episodes,
    'tmdb_show:43004:s3': episodes,
    'tvdb_show:80009:s3': episodes,
  },
  'anilist:159074': { 'tvdb_show:368364:s0': episodes },
  'mal:56425': {
    'anilist:159074': episodes,
    'tmdb_show:233408:s1': episodes,
    'tvdb_show:438685:s1': episodes,
  },
  'mal:2724': {
    'anilist:2724': { '1': '1' },
    'anilist:121664': { '2': '1' },
    'imdb_movie:tt2121749': { '2': '1' },
    'imdb_movie:tt3066198': { '1': '1' },
    'tmdb_movie:99662': { '1': '1' },
    'tvdb_movie:127367': { '2': '1' },
    'tvdb_movie:200134': { '1': '1' },
  },
  'anilist:2724': {
    'tvdb_movie:200134': { '1': '1' },
    'tmdb_movie:99662': { '1': '1' },
  },
  'anilist:121664': {
    'tvdb_movie:127367': { '1': '1' },
    'imdb_movie:tt2121749': { '1': '1' },
  },
});

beforeEach(async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(JSON.stringify(data)))
  );
  await loadAnimeIds();
});
afterEach(() => vi.unstubAllGlobals());

it('ignores a TMDB movie link with the same numeric ID as a Plex show', async () => {
  const result = await new AnilistCollectionSync().mapSourceDataToItems(
    [
      {
        anilistId: 99,
        title: 'Source title',
        raw: {
          format: 'TV',
          externalLinks: [
            { site: 'TMDB', url: 'https://www.themoviedb.org/movie/20' },
          ],
        },
      },
    ],
    { libraryId: '1' } as CollectionConfig,
    undefined,
    {
      '1': [
        { ratingKey: 'show', title: 'Series', Guid: [{ id: 'tmdb://20' }] },
      ],
    }
  );
  expect(result.items).toEqual([]);
  expect(result.missingItems).toEqual([]);
});

describe('AniList external links', () => {
  const config = { libraryId: '1' } as CollectionConfig;
  const linkedEntry = (url: string) => ({
    anilistId: 99,
    title: 'Source title',
    raw: { format: 'TV', externalLinks: [{ site: 'TMDB', url }] },
  });

  it.each(['1', '2'])('pages through library %s', async (libraryId) => {
    const format = libraryId === '1' ? 'TV' : 'MOVIE';
    const kind = libraryId === '1' ? 'tv' : 'movie';
    const mappings = await import('@server/api/animeIds');
    const ready = vi
      .spyOn(mappings, 'ensureAnimeIdsLoaded')
      .mockResolvedValue();
    const source = await import('@server/api/anilist');
    const fetchPage = vi
      .spyOn(source, 'getTrendingAnime')
      .mockImplementation(async (page = 1) => ({
        Page: {
          pageInfo: {
            total: 4,
            perPage: 1,
            currentPage: page,
            lastPage: 4,
            hasNextPage: page < 4,
          },
          media: [
            {
              id: [4, 212888, 6, 5][page - 1],
              title: { english: 'Series' },
              format,
              externalLinks: [
                {
                  id: page,
                  site: 'TMDB',
                  url:
                    'https://www.themoviedb.org/' +
                    kind +
                    '/' +
                    (page === 1 ? 20 : 324502),
                },
              ],
            },
          ],
        },
      }));
    try {
      const rows = await new AnilistCollectionSync().fetchSourceData(
        { ...config, libraryId, maxItems: 1 },
        undefined,
        {
          [libraryId]: [
            {
              ratingKey: 'owned',
              title: 'Overgeared',
              Guid: [{ id: 'tmdb://324502' }],
            },
          ],
          [libraryId === '1' ? '2' : '1']: [
            {
              ratingKey: 'foreign',
              title: 'Series',
              Guid: [{ id: 'tmdb://20' }],
            },
          ],
        }
      );
      expect(rows).toMatchObject(
        [4, 212888, 6].map((anilistId) => ({ anilistId }))
      );
      expect(fetchPage).toHaveBeenCalledTimes(3);
    } finally {
      fetchPage.mockRestore();
      ready.mockRestore();
    }
  });

  it('requires one distinct same-type link for a download and one owned match for membership', async () => {
    const fromLinks = (...paths: string[]) => ({
      ...linkedEntry(''),
      raw: {
        format: 'TV',
        externalLinks: paths.map((path) => ({
          site: 'TMDB',
          url: 'https://www.themoviedb.org/' + path,
        })),
      },
    });
    const sync = new AnilistCollectionSync();
    const entries = [
      fromLinks('tv/20', 'tv/21'),
      fromLinks('movie/20', 'tv/21', 'tv/21'),
    ];
    const missing = await sync.mapSourceDataToItems(
      entries,
      config,
      undefined,
      { '1': [] }
    );
    expect(missing.missingItems).toEqual([
      expect.objectContaining({ tmdbId: 21, originalPosition: 2 }),
    ]);
    const owned = await sync.mapSourceDataToItems(
      entries.slice(0, 1),
      config,
      undefined,
      {
        '1': [
          { ratingKey: 'owned', title: 'Show', Guid: [{ id: 'tmdb://21' }] },
        ],
      }
    );
    expect(owned.items.map((item) => item.ratingKey)).toEqual(['owned']);
    expect(owned.missingItems).toEqual([]);
    const ambiguous = await sync.mapSourceDataToItems(
      entries.slice(0, 1),
      config,
      undefined,
      {
        '1': [20, 21].map((id) => ({
          ratingKey: String(id),
          title: 'Show',
          Guid: [{ id: 'tmdb://' + id }],
        })),
      }
    );
    expect(ambiguous).toEqual({ items: [], missingItems: [] });
  });

  it('stops before missing-item processing when prefetch fails, and processes a successful empty read', async () => {
    const getLibraryContents = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ items: [] });
    const plex = {
      getLibraries: async () => [{ key: '1', type: 'show' }],
      getLibraryContents,
    } as unknown as PlexAPI;
    const sync = new AnilistCollectionSync();
    const entry = linkedEntry('https://www.themoviedb.org/tv/20');
    vi.spyOn(sync, 'fetchSourceData').mockResolvedValue([entry]);
    const mappings = await import('@server/api/animeIds');
    const ready = vi
      .spyOn(mappings, 'ensureAnimeIdsLoaded')
      .mockResolvedValue();
    const requestConfig = { ...config, searchMissingTV: true };
    vi.clearAllMocks();
    try {
      await expect(
        sync['processConfiguration'](
          requestConfig,
          plex,
          [],
          undefined,
          await prefetchAllLibraryItems(plex)
        )
      ).rejects.toThrow('Plex library 1 is missing from the library cache');
      expect(autoRequestService.processAutoRequests).not.toHaveBeenCalled();
      expect(handlePlaceholderCleanup).not.toHaveBeenCalled();
      await sync['processConfiguration'](
        requestConfig,
        plex,
        [],
        undefined,
        await prefetchAllLibraryItems(plex)
      );
      expect(autoRequestService.processAutoRequests).toHaveBeenCalledWith(
        [expect.objectContaining({ tmdbId: 20, originalPosition: 1 })],
        requestConfig,
        'anilist'
      );
    } finally {
      ready.mockRestore();
    }
  });

  it('ignores cached items from other libraries when the selected library is absent', async () => {
    await expect(
      new AnilistCollectionSync().mapSourceDataToItems(
        [linkedEntry('https://www.themoviedb.org/tv/20')],
        config,
        undefined,
        {
          '2': [
            {
              ratingKey: 'elsewhere',
              title: 'Other library',
              Guid: [{ id: 'tmdb://20' }],
            },
          ],
        }
      )
    ).rejects.toThrow('Plex library 1 is missing from the library cache');
  });
});
describe('AniBridge collection matching', () => {
  const config = { libraryId: '1' } as CollectionConfig;
  const entry = (anilistId: number, idMal?: number) => ({
    anilistId,
    title: 'Source title',
    raw: { format: 'TV', idMal },
  });

  it('uses the paired TVDB ID only when the direct Plex match is absent', async () => {
    const sync = new AnilistCollectionSync();
    const rows = [entry(541, 541)];
    const paired = {
      ratingKey: 'paired',
      title: 'Paired',
      Guid: [{ id: 'tvdb://80009' }],
    };
    const direct = {
      ratingKey: 'direct',
      title: 'Direct',
      Guid: [{ id: 'tmdb://43004' }],
    };
    const fallback = await sync.mapSourceDataToItems(rows, config, undefined, {
      '1': [paired],
    });
    expect(fallback.items).toMatchObject([
      { ratingKey: 'paired', tvdbId: 80009 },
    ]);
    expect(fallback.missingItems).toEqual([]);
    const conflict = await sync.mapSourceDataToItems(rows, config, undefined, {
      '1': [{ ...paired, guid: 'com.plexapp.agents.themoviedb://999?lang=en' }],
    });
    expect(conflict.items).toEqual([]);
    expect(conflict.missingItems).toMatchObject([{ tmdbId: 43004 }]);
    const both = await sync.mapSourceDataToItems(rows, config, undefined, {
      '1': [paired, direct],
    });
    expect(both.items).toMatchObject([{ ratingKey: 'direct' }]);
    const absent = await sync.mapSourceDataToItems(rows, config, undefined, {
      '1': [],
    });
    expect(absent.missingItems).toMatchObject([
      { tmdbId: 43004, tvdbId: undefined },
    ]);
  });

  it('does not borrow a TMDB ID from a conflicting TVDB series', async () => {
    const result = await new AnilistCollectionSync().mapSourceDataToItems(
      [entry(159074, 56425)],
      config,
      undefined,
      {
        '1': [
          {
            ratingKey: 'wrong',
            title: 'Wrong',
            Guid: [{ id: 'tmdb://233408' }],
          },
        ],
      }
    );
    expect(result.items).toEqual([]);
    expect(result.missingItems).toEqual([]);
  });

  it('matches both films by their own IDs when MAL 2724 names both', async () => {
    const rows = [121664, 2724].map((anilistId) => ({
      ...entry(anilistId),
      raw: { format: 'MOVIE', idMal: 2724 },
    }));
    const result = await new AnilistCollectionSync().mapSourceDataToItems(
      rows,
      { ...config, libraryId: '2' },
      undefined,
      {
        '2': [
          {
            ratingKey: 'agent',
            title: 'Both films',
            guid: 'com.plexapp.agents.myanimelist://2724',
          },
          {
            ratingKey: 'first',
            title: 'Film one',
            Guid: [{ id: 'tvdb://200134' }],
          },
          {
            ratingKey: 'second',
            title: 'Film two',
            Guid: [{ id: 'tvdb://127367' }],
          },
        ],
      }
    );
    expect(result.items.map((item) => item.ratingKey)).toEqual([
      'second',
      'first',
    ]);
  });

  it('does not request a parent show for a season-zero special with a TMDB link', async () => {
    const special = {
      ...entry(7),
      raw: {
        format: 'SPECIAL',
        externalLinks: [
          { site: 'TMDB', url: 'https://www.themoviedb.org/tv/12' },
        ],
      },
    };
    const result = await new AnilistCollectionSync().mapSourceDataToItems(
      [special],
      config,
      undefined,
      { '1': [] }
    );
    expect(result.missingItems).toEqual([]);
  });

  it('matches a MAL-agent show by its AniList alias when the row has only a movie ID', async () => {
    const result = await new AnilistCollectionSync().mapSourceDataToItems(
      [entry(20480)],
      config,
      undefined,
      {
        '1': [
          {
            ratingKey: 'agent',
            title: 'Kimi to Boku',
            guid: 'com.plexapp.agents.myanimelist://20505',
          },
          {
            ratingKey: 'other',
            title: 'Unrelated show',
            Guid: [{ id: 'tmdb://726213' }],
          },
        ],
      }
    );
    expect(result.items.map((item) => [item.ratingKey, item.tmdbId])).toEqual([
      ['agent', undefined],
    ]);
    expect(result.missingItems).toEqual([]);
  });

  it.each([
    'tmdb://324502',
    'tvdb://478752',
    'com.plexapp.agents.myanimelist://64340',
  ])(
    'matches Overgeared via %s and keeps its AniList position',
    async (guid) => {
      const sync = new AnilistCollectionSync();
      const mapped = await sync.mapSourceDataToItems(
        [entry(2), entry(212888), entry(4), entry(6)],
        config,
        undefined,
        {
          '1': [
            {
              ratingKey: 'second',
              title: 'Another series',
              Guid: [{ id: 'tmdb://20' }],
            },
            { ratingKey: 'first', title: 'Overgeared', Guid: [{ id: guid }] },
          ],
        }
      );
      const result = await sync.applyFilteringToMappedItems(mapped, config);
      expect(
        result.items.map((item) => [
          item.ratingKey,
          item.metadata?.originalPosition,
        ])
      ).toEqual([
        ['first', 2],
        ['second', 3],
      ]);
      expect(result.missingItems).toEqual([]);
    }
  );

  it('falls back to the MAL source when the AniList row is absent', async () => {
    const cache = {
      '1': [
        {
          ratingKey: 'hit',
          title: 'Overgeared',
          Guid: [{ id: 'tvdb://478752' }],
        },
      ],
    };
    const ani = await new AnilistCollectionSync().mapSourceDataToItems(
      [entry(99, 64340)],
      config,
      undefined,
      cache
    );
    expect(ani.items[0]?.ratingKey).toBe('hit');
  });

  it('only creates missing items for unambiguous, correctly typed IDs', async () => {
    const result = await new AnilistCollectionSync().mapSourceDataToItems(
      [entry(3, 64340), entry(5), entry(2), entry(212888)],
      config,
      undefined,
      {
        '1': [],
        '2': [
          {
            ratingKey: 'wrong-library',
            title: 'Movie',
            Guid: [{ id: 'tmdb://324502' }],
          },
        ],
      }
    );
    expect(result.items).toEqual([]);
    expect(result.missingItems).toEqual([
      expect.objectContaining({
        originalPosition: 4,
        tmdbId: 324502,
        tvdbId: 478752,
        mediaType: 'tv',
      }),
    ]);
  });

  it('requests two missing seasons once at their first source position', async () => {
    vi.clearAllMocks();
    const sync = new AnilistCollectionSync();
    vi.spyOn(sync, 'fetchSourceData').mockResolvedValue([
      entry(212888),
      entry(6),
    ]);
    const requestConfig = { ...config, searchMissingTV: true };
    await sync['processConfiguration'](
      requestConfig,
      {} as PlexAPI,
      [],
      undefined,
      { '1': [] }
    );
    expect(autoRequestService.processAutoRequests).toHaveBeenCalledWith(
      [expect.objectContaining({ tmdbId: 324502, originalPosition: 1 })],
      requestConfig,
      'anilist'
    );
  });

  it('uses a movie IMDb target in a movie library', async () => {
    const result = await new AnilistCollectionSync().mapSourceDataToItems(
      [{ ...entry(2), raw: { format: 'MOVIE' } }],
      { libraryId: '2' } as CollectionConfig,
      undefined,
      {
        '2': [
          {
            ratingKey: 'movie',
            title: 'Movie',
            Guid: [{ id: 'imdb://tt0123456' }],
          },
        ],
      }
    );
    expect(result.items[0]).toMatchObject({
      ratingKey: 'movie',
      type: 'movie',
      tmdbId: 324502,
    });
  });

  it('matches ambiguous mappings via external links but skips them for downloads', async () => {
    const linkedEntry = (anilistId: number, tmdbId: number) => ({
      ...entry(anilistId),
      raw: {
        format: 'TV',
        externalLinks: [
          { site: 'TMDB', url: `https://www.themoviedb.org/tv/${tmdbId}` },
        ],
      },
    });
    const result = await new AnilistCollectionSync().mapSourceDataToItems(
      [linkedEntry(3, 20), linkedEntry(3, 21), linkedEntry(99, 21)],
      config,
      undefined,
      {
        '1': [
          { ratingKey: 'linked', title: 'Series', Guid: [{ id: 'tmdb://20' }] },
        ],
      }
    );
    expect(result.items).toEqual([
      expect.objectContaining({
        ratingKey: 'linked',
        metadata: { libraryKey: '1', originalPosition: 1 },
      }),
    ]);
    expect(result.missingItems).toEqual([
      expect.objectContaining({ tmdbId: 21, originalPosition: 3 }),
    ]);
  });
});
