import type PlexAPI from '@server/api/plexapi';
import { mappingRelease } from '@server/api/__fixtures__/anibridge';
import { prefetchAllLibraryItems } from '@server/lib/collections/core/CollectionUtilities';
import { autoRequestService } from '@server/lib/collections/services/AutoRequestService';
import type { CollectionConfig } from '@server/lib/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MyAnimeListCollectionSync } from './myanimelist';

const { excludedShows, getRankedAnime, getByExternalId } = vi.hoisted(() => ({
  excludedShows: [] as { type: 'tvdb'; id: number }[],
  getRankedAnime: vi.fn(),
  getByExternalId: vi.fn(),
}));
vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getByExternalId = getByExternalId;
  },
}));
vi.mock('@server/api/myanimelist', () => ({ getRankedAnime }));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    globalExclusions: { movies: [], shows: excludedShows },
    plex: { collectionConfigs: [], libraries: [{ key: '1', type: 'show' }] },
  }),
}));
vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
vi.mock('@server/lib/placeholders/services/PlaceholderCleanup', () => ({
  handlePlaceholderCleanup: vi.fn(),
}));
vi.mock('@server/lib/collections/services/AutoRequestService', () => ({
  autoRequestService: { processAutoRequests: vi.fn() },
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe('MAL collection sync', () => {
  const config = {
    id: 'c',
    name: 'MAL',
    type: 'myanimelist',
    libraryId: '1',
    collectionRatingKey: 'collection',
    autoPoster: false,
    searchMissingTV: true,
  } as CollectionConfig;
  const entry = {
    malId: 64340,
    rank: 1,
    title: 'Overgeared',
    raw: { media_type: 'tv' },
  };
  const series = {
    'tmdb_show:324502:s1': { '1-12': '1-12' },
    'tvdb_show:478752:s1': { '1-12': '1-12' },
  };
  const data = mappingRelease({
    $meta: { schema_version: '3.0.3' },
    'anilist:212888': series,
    'mal:64340': series,
    'mal:2': series,
    'mal:299': {
      'anilist:299': { '1-4': '1-4' },
      'tvdb_show:455547:s1': { '1-4': '1-4' },
    },
    'anilist:299': {
      'tmdb_show:8864:s0': { '1-4': '1-4' },
      'tvdb_show:455547:s1': { '1-4': '1-4' },
    },
    'mal:18': {
      'anilist:18': { '1-24': '1-24' },
      'tvdb_show:70900:s4': { '1-24': '1-24' },
    },
    'anilist:18': {
      'tmdb_show:40424:s3': { '1-24': '1-24' },
      'tvdb_show:70900:s4': { '1-24': '1-24' },
    },
    'mal:103': {
      'anidb:854:R': { '1-74': '1-74' },
      'anilist:103': { '1-74': '1-74' },
    },
    'anilist:103': {
      'anidb:854:R': { '1-74': '1-74' },
      'mal:103': { '1-74': '1-74' },
      'tmdb_show:34179:s1': { '1-30': '1-30' },
      'tmdb_show:34179:s2': { '31-56': '1-26' },
      'tmdb_show:34179:s3': { '57-74': '1-18' },
      'tvdb_show:72878:s1': { '1-30': '1-30' },
      'tvdb_show:72878:s2': { '31-56': '1-26' },
      'tvdb_show:72878:s3': { '57-74': '1-18' },
    },
    'mal:104': { 'tmdb_show:12:s0': { '1': '1' } },
  });
  class Sync extends MyAnimeListCollectionSync {
    protected async updateCollectionMetadata() {
      return { ratingKeyIsStale: false };
    }
    protected persistCollectionRatingKey = vi.fn();
  }
  const plex = {
    getLibraries: async () => [{ key: '1', type: 'show' }],
    getLibraryContents: vi.fn(),
    getCollectionMetadata: async () => ({
      librarySectionID: '1',
      ratingKey: 'collection',
      title: 'MAL',
    }),
    updateCollectionContentSort: vi.fn(),
    updateCollectionContents: vi.fn(async () => ({ removedKeys: [] })),
    getItemsWithLabel: async () => [],
    recordPhaseTime: vi.fn(),
  };
  const client = plex as unknown as PlexAPI;

  beforeEach(() => {
    vi.clearAllMocks();
    excludedShows.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(data)))
    );
    getRankedAnime.mockResolvedValue({
      data: [64340, 2].map((id) => ({
        node: { id, title: 'Overgeared', media_type: 'tv' },
        ranking: { rank: 1 },
      })),
    });
    plex.getLibraryContents.mockResolvedValue({
      items: [
        {
          ratingKey: 'owned',
          title: 'Overgeared',
          guid: 'com.plexapp.agents.myanimelist://64340',
        },
      ],
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(['cached preview', 'fresh ranking'])(
    'loads mappings on a cold %s',
    async (mode) => {
      vi.resetModules();
      const { MyAnimeListCollectionSync: ColdSync } = await import(
        './myanimelist'
      );
      const sync = new ColdSync();
      const cache = await prefetchAllLibraryItems(client);
      const rows =
        mode === 'cached preview'
          ? [entry]
          : await sync.fetchSourceData(config, undefined, cache);
      if (mode === 'fresh ranking') expect(fetch).toHaveBeenCalledTimes(1);
      const mapped = await sync.mapSourceDataToItems(
        rows,
        config,
        client,
        cache
      );
      expect(mapped.items[0]?.ratingKey).toBe('owned');
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    [103, 'tvdb://72878'],
    [18, 'tmdb://40424'],
  ] as const)(
    'writes MAL %i via its AniList providers without requesting the show',
    async (id, guid) => {
      const title = `MAL ${id}`;
      const ratingKey = String(id);
      getRankedAnime.mockResolvedValue({
        data: [
          {
            node: { id, title, media_type: 'tv' },
            ranking: { rank: 1 },
          },
        ],
      });
      plex.getLibraryContents.mockResolvedValue({
        items: [{ ratingKey, title, Guid: [{ id: guid }] }],
      });
      const sync = new Sync();
      vi.spyOn(sync, 'generateCollectionNameWithCustom').mockResolvedValue(
        'MAL'
      );
      await sync['processConfiguration'](
        config,
        client,
        [],
        undefined,
        await prefetchAllLibraryItems(client)
      );
      expect(plex.updateCollectionContents).toHaveBeenCalledWith(
        'collection',
        [{ ratingKey, title }],
        'MAL'
      );
      expect(autoRequestService.processAutoRequests).not.toHaveBeenCalled();
    }
  );

  it('keeps MAL 299 missing when the paired TMDB ID belongs to another Plex series', async () => {
    getRankedAnime.mockResolvedValue({
      data: [
        {
          node: { id: 299, title: '.hack//Liminality', media_type: 'ova' },
          ranking: { rank: 1 },
        },
        {
          node: { id: 64340, title: 'Overgeared', media_type: 'tv' },
          ranking: { rank: 2 },
        },
      ],
    });
    getByExternalId.mockResolvedValueOnce({ tv_results: [{ id: 123456 }] });
    const sync = new Sync();
    vi.spyOn(sync, 'generateCollectionNameWithCustom').mockResolvedValue('MAL');
    await sync['processConfiguration'](config, client, [], undefined, {
      '1': [
        {
          ratingKey: 'wrong',
          title: '.hack',
          Guid: [{ id: 'tmdb://8864' }, { id: 'tvdb://79099' }],
        },
        {
          ratingKey: 'owned',
          title: 'Overgeared',
          Guid: [{ id: 'tmdb://324502' }],
        },
      ],
    });
    expect(plex.updateCollectionContents).toHaveBeenCalledWith(
      'collection',
      [{ ratingKey: 'owned', title: 'Overgeared' }],
      'MAL'
    );
    expect(getByExternalId).toHaveBeenCalledWith({
      externalId: 455547,
      type: 'tvdb',
    });
    expect(autoRequestService.processAutoRequests).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          tmdbId: 123456,
          tvdbId: 455547,
          originalPosition: 1,
        }),
      ],
      config,
      'myanimelist'
    );
  });

  it('matches owned specials but never requests their parent series', async () => {
    const sync = new Sync();
    const rows = [{ ...entry, malId: 104, raw: { media_type: 'special' } }];
    const item = {
      ratingKey: 'parent',
      title: 'Series',
      Guid: [{ id: 'tmdb://12' }],
    };
    const owned = await sync.mapSourceDataToItems(rows, config, client, {
      '1': [item],
    });
    expect(owned.items[0]?.ratingKey).toBe('parent');
    const absent = await sync.mapSourceDataToItems(rows, config, client, {
      '1': [],
    });
    expect(absent.missingItems).toEqual([]);
  });

  it('writes the owned primary-GUID series once and never requests it', async () => {
    const sync = new Sync();
    vi.spyOn(sync, 'generateCollectionNameWithCustom').mockResolvedValue('MAL');
    await sync['processConfiguration'](
      config,
      client,
      [],
      undefined,
      await prefetchAllLibraryItems(client)
    );
    expect(plex.updateCollectionContents).toHaveBeenCalledWith(
      'collection',
      [{ ratingKey: 'owned', title: 'Overgeared' }],
      'MAL'
    );
    expect(autoRequestService.processAutoRequests).not.toHaveBeenCalled();
  });

  it('honours TVDB exclusions at both writers and requests an allowed missing series only once', async () => {
    const sync = new Sync();
    excludedShows.push({ type: 'tvdb', id: 478752 });
    for (const cache of [await prefetchAllLibraryItems(client), { '1': [] }]) {
      await sync['processConfiguration'](config, client, [], undefined, cache);
    }
    expect(plex.updateCollectionContents).not.toHaveBeenCalled();
    expect(autoRequestService.processAutoRequests).not.toHaveBeenCalled();
    excludedShows.length = 0;
    await sync['processConfiguration'](config, client, [], undefined, {
      '1': [],
    });
    expect(autoRequestService.processAutoRequests).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          tmdbId: 324502,
          tvdbId: 478752,
          originalPosition: 1,
        }),
      ],
      config,
      'myanimelist'
    );
  });
});
