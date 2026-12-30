import type PlexAPI from '@server/api/plexapi';
import type {
  PlexCollection,
  TmdbFranchiseSourceData,
} from '@server/lib/collections/core/types';
import { syncCacheService } from '@server/lib/collections/services/SyncCacheService';
import type { CollectionConfig } from '@server/lib/settings';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { writeSnapshotMock } = vi.hoisted(() => ({
  writeSnapshotMock: vi.fn(),
}));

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
  templateEngine: {
    createFranchiseContext: vi.fn((franchiseData: TmdbFranchiseSourceData) => ({
      franchiseName: franchiseData.franchiseName,
    })),
    processTemplate: vi.fn(
      async (_template: string, context: { franchiseName: string }) =>
        context.franchiseName
    ),
  },
}));
vi.mock('@server/lib/collections/utils/franchiseSnapshot', async () => ({
  ...(await vi.importActual<object>(
    '@server/lib/collections/utils/franchiseSnapshot'
  )),
  writeFranchiseSnapshot: writeSnapshotMock,
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({ plex: { collectionConfigs: [] }, save: vi.fn() }),
  getTmdbLanguage: vi.fn(async () => 'en'),
}));
vi.mock('@server/lib/placeholders/services/PlaceholderCleanup', () => ({
  handlePlaceholderCleanup: vi.fn(async () => undefined),
}));

import { TmdbCollectionSync } from './tmdb';

const cfg = (extra: Partial<CollectionConfig> = {}): CollectionConfig =>
  ({
    id: 'cfg-1',
    name: 'Auto Franchises',
    type: 'tmdb',
    subtype: 'auto_franchise',
    libraryId: '4',
    isActive: true,
    ...extra,
  } as CollectionConfig);

// The Crow: three TMDB parts; 1196012 stands for the remake TMDB leaves out
const crow = (): TmdbFranchiseSourceData => ({
  franchiseId: 9888,
  franchiseName: 'The Crow Collection',
  movies: [
    { tmdbId: 9495, title: 'The Crow', releaseDate: '1994-05-11' },
    { tmdbId: 9496, title: 'City of Angels', releaseDate: '1996-08-30' },
    { tmdbId: 9497, title: 'Salvation', releaseDate: '2000-01-11' },
  ],
});

const REMAKE = 1196012;

const labelled = (ratingKey: string): PlexCollection =>
  ({
    ratingKey,
    title: 'The Crow Collection',
    type: 'collection',
    libraryKey: '4',
    labels: ['AgregarrAutoFranchise-cfg-1-9888'],
  } as unknown as PlexCollection);

const wire = (sync: TmdbCollectionSync, owned: number[], failedCount = 0) => {
  vi.spyOn(sync as any, 'getLibraryMovies').mockResolvedValue(
    owned.map((tmdbId) => ({
      ratingKey: `rk-${tmdbId}`,
      title: `Movie ${tmdbId}`,
      type: 'movie',
      tmdbId,
    }))
  );
  vi.spyOn(sync as any, 'discoverFranchises').mockResolvedValue({
    franchiseMap: new Map([[9888, crow()]]),
    failedCount,
  });
  vi.spyOn(sync as any, 'findPlexItemsForFranchise').mockImplementation(((
    data: TmdbFranchiseSourceData
  ) =>
    Promise.resolve(
      data.movies
        .filter((m) => owned.includes(m.tmdbId))
        .map((m) => ({
          ratingKey: `rk-${m.tmdbId}`,
          title: m.title,
          type: 'movie' as const,
          tmdbId: m.tmdbId,
        }))
    )) as any);
  const write = vi
    .spyOn(sync, 'createOrUpdateCollectionStandardized')
    .mockResolvedValue({ created: 1, updated: 0 } as any);
  const processMissing = vi
    .spyOn(sync as any, 'processMissingItems')
    .mockResolvedValue([]);
  const deleteCollection = vi.fn(async () => undefined);
  const plexClient = {
    deleteCollection,
    getLibraryContents: vi.fn(async () => ({
      totalSize: owned.length,
      items: owned.map((tmdbId) => ({
        ratingKey: `rk-${tmdbId}`,
        Guid: [{ id: `tmdb://${tmdbId}` }],
      })),
    })),
  } as unknown as PlexAPI;
  return { write, processMissing, deleteCollection, plexClient };
};

const run = (
  sync: TmdbCollectionSync,
  config: CollectionConfig,
  plexClient: PlexAPI,
  collections: PlexCollection[] = []
) =>
  (sync as any).processFranchiseCollections(
    config,
    plexClient,
    collections,
    undefined,
    { '4': [] }
  );

const writtenIds = (write: ReturnType<typeof wire>['write']) =>
  (write.mock.calls[0][0] as { tmdbId: number }[]).map((item) => item.tmdbId);

const missingIds = (
  processMissing: ReturnType<typeof wire>['processMissing']
) =>
  (processMissing.mock.calls[0][0] as { tmdbId: number }[]).map(
    (item) => item.tmdbId
  );

describe('auto franchise overrides', () => {
  beforeEach(() => {
    syncCacheService.clear();
    writeSnapshotMock.mockClear();
    syncCacheService.setTmdbMovieDetails(REMAKE, {
      id: REMAKE,
      title: 'The Crow',
      release_date: '2024-08-21',
    } as any);
  });

  it('puts an added movie you own into the collection, in release order', async () => {
    const sync = new TmdbCollectionSync();
    const { write, plexClient } = wire(sync, [9495, 9496, 9497, REMAKE]);

    await run(
      sync,
      cfg({ franchiseOverrides: { '9888': { include: [REMAKE] } } }),
      plexClient
    );

    expect(writtenIds(write)).toEqual([9495, 9496, 9497, REMAKE]);
  });

  it('sends an added movie you do not own to missing-item processing (Grab Missing)', async () => {
    const sync = new TmdbCollectionSync();
    const { processMissing, plexClient } = wire(sync, [9495, 9496, 9497]);

    await run(
      sync,
      cfg({ franchiseOverrides: { '9888': { include: [REMAKE] } } }),
      plexClient
    );

    expect(missingIds(processMissing)).toEqual([REMAKE]);
    const missing = processMissing.mock.calls[0][0] as { title: string }[];
    expect(missing[0].title).toBe('The Crow');
  });

  it('keeps an excluded movie out of the collection and never requests it', async () => {
    const sync = new TmdbCollectionSync();
    const { write, processMissing, plexClient } = wire(sync, [9495, 9496]);

    await run(
      sync,
      cfg({
        franchiseMinimumItems: 1,
        franchiseOverrides: { '9888': { exclude: [9496, 9497] } },
      }),
      plexClient
    );

    expect(writtenIds(write)).toEqual([9495]);
    expect(missingIds(processMissing)).toEqual([]);
  });

  it('counts an owned added movie towards the minimum', async () => {
    const sync = new TmdbCollectionSync();
    const { write, deleteCollection, plexClient } = wire(sync, [9495, REMAKE]);

    await run(
      sync,
      cfg({
        franchiseMinimumItems: 2,
        franchiseOverrides: { '9888': { include: [REMAKE] } },
      }),
      plexClient
    );

    expect(writtenIds(write)).toEqual([9495, REMAKE]);
    expect(deleteCollection).not.toHaveBeenCalled();
  });

  it('does not mark an excluded movie stale when it leaves the collection', async () => {
    const sync = new TmdbCollectionSync();
    const { write, plexClient } = wire(sync, [9495, 9496, 9497]);

    await run(
      sync,
      cfg({ franchiseOverrides: { '9888': { exclude: [9497] } } }),
      plexClient
    );

    const userInfo = write.mock.calls[0][7] as {
      skipStaleLabelKeys?: Set<string>;
    };
    expect([...(userInfo.skipStaleLabelKeys ?? [])]).toEqual(['rk-9497']);
  });

  it('removes the collection once excludes leave it under the minimum', async () => {
    const sync = new TmdbCollectionSync();
    const { write, deleteCollection, plexClient } = wire(
      sync,
      [9495, 9496, 9497]
    );

    await run(
      sync,
      cfg({ franchiseOverrides: { '9888': { exclude: [9496, 9497] } } }),
      plexClient,
      [labelled('900')]
    );

    expect(deleteCollection).toHaveBeenCalledWith('900');
    expect(write).not.toHaveBeenCalled();
  });

  it('writes the collection in your saved order', async () => {
    const sync = new TmdbCollectionSync();
    const { write, plexClient } = wire(sync, [9495, 9496, 9497, REMAKE]);

    await run(
      sync,
      cfg({
        franchiseOverrides: {
          '9888': { include: [REMAKE], order: [REMAKE, 9497, 9495] },
        },
      }),
      plexClient
    );

    // 9496 isn't in the saved order, so it follows 9495, released before it
    expect(writtenIds(write)).toEqual([REMAKE, 9497, 9495, 9496]);
  });

  it('never builds a skipped franchise and removes the collection it had', async () => {
    const sync = new TmdbCollectionSync();
    const { write, deleteCollection, plexClient } = wire(
      sync,
      [9495, 9496, 9497]
    );

    await run(
      sync,
      cfg({ franchiseOverrides: { '9888': { skip: true } } }),
      plexClient,
      [labelled('900')]
    );

    expect(write).not.toHaveBeenCalled();
    expect(deleteCollection).toHaveBeenCalledWith('900');
    const snapshot = writeSnapshotMock.mock.calls[0][1] as {
      franchises: { id: number; hasCollection: boolean }[];
    };
    expect(snapshot.franchises).toEqual([
      expect.objectContaining({ id: 9888, hasCollection: false }),
    ]);
  });

  it("saves TMDB's own members for the settings list, excluded ones included", async () => {
    const sync = new TmdbCollectionSync();
    const { plexClient } = wire(sync, [9495, 9496]);

    await run(
      sync,
      cfg({
        franchiseOverrides: { '9888': { include: [REMAKE], exclude: [9497] } },
      }),
      plexClient
    );

    expect(writeSnapshotMock).toHaveBeenCalledTimes(1);
    const [configId, snapshot] = writeSnapshotMock.mock.calls[0];
    expect(configId).toBe('cfg-1');
    expect(snapshot.franchises).toEqual([
      {
        id: 9888,
        name: 'The Crow Collection',
        hasCollection: true,
        movies: [
          {
            id: 9495,
            title: 'The Crow',
            year: 1994,
            releaseDate: '1994-05-11',
            owned: true,
          },
          {
            id: 9496,
            title: 'City of Angels',
            year: 1996,
            releaseDate: '1996-08-30',
            owned: true,
          },
          {
            id: 9497,
            title: 'Salvation',
            year: 2000,
            releaseDate: '2000-01-11',
            owned: false,
          },
        ],
      },
    ]);
  });

  it('does not list a franchise as built when a failed lookup left its count unconfirmed', async () => {
    const sync = new TmdbCollectionSync();
    const { write, plexClient } = wire(sync, [9495], 1);

    await run(sync, cfg({ franchiseMinimumItems: 2 }), plexClient);

    expect(write).not.toHaveBeenCalled();
    const [, snapshot] = writeSnapshotMock.mock.calls[0];
    expect(snapshot.franchises[0].hasCollection).toBe(false);
  });

  it('changes nothing without overrides', async () => {
    const sync = new TmdbCollectionSync();
    const { write, processMissing, plexClient } = wire(sync, [9495, 9496]);

    await run(sync, cfg(), plexClient);

    expect(writtenIds(write)).toEqual([9495, 9496]);
    expect(missingIds(processMissing)).toEqual([9497]);
  });
});
