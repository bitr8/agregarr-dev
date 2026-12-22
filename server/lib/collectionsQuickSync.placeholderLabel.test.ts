import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  records: [] as Record<string, unknown>[],
}));
vi.mock('@server/datasource', () => ({
  getRepository: () => ({
    createQueryBuilder: () => {
      let params: { configIds?: string[]; mediaType?: string } = {};
      const qb = {
        where: (_clause: string, p: typeof params = {}) => {
          params = p;
          return qb;
        },
        getMany: async () =>
          db.records.filter(
            (r) =>
              (!params.configIds ||
                params.configIds.includes(r.configId as string)) &&
              (!params.mediaType || params.mediaType === r.mediaType)
          ),
      };
      return qb;
    },
    find: async () => db.records,
    update: vi.fn(),
    remove: vi.fn(),
  }),
}));
vi.mock('@server/entity/CollectionMissingItems', () => ({
  CollectionMissingItems: class {},
}));
vi.mock('@server/entity/ComingSoonItem', () => ({ ComingSoonItem: class {} }));
const logger = vi.hoisted(() => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@server/logger', () => ({ default: logger }));
const cfg = vi.hoisted(() => ({
  libraryId: '1' as string | string[],
  libType: 'movie' as 'show' | 'movie',
  placeholders: true,
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    plex: {
      libraries: [{ key: '1', type: cfg.libType }],
      collectionConfigs: [
        {
          id: 'cfg-1',
          libraryId: cfg.libraryId,
          createPlaceholdersForMissing: cfg.placeholders,
        },
      ],
    },
  }),
}));
const removePlaceholder = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@server/lib/placeholders/placeholderManager', () => ({
  removePlaceholder,
  resolveRecordPath: (root: string, p: string) => `${root}/${p}`,
}));
vi.mock('@server/lib/placeholders/services/PlaceholderCleanup', () => ({
  rootOf: () => '/lib',
  cleanupPlaceholderRemnants: vi.fn(),
}));
vi.mock(
  '@server/lib/placeholders/services/PlaceholderContextService',
  async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return { placeholderContextService: actual.placeholderContextService };
  }
);
vi.mock('@server/lib/collections/services/LibraryCacheService', () => ({
  libraryCacheService: {},
}));
vi.mock(
  '@server/lib/collections/services/IndividualCollectionScheduler',
  () => ({ IndividualCollectionScheduler: {} })
);
vi.mock('@server/lib/collections/services/CollectionSyncService', () => ({
  collectionSyncService: {},
}));
vi.mock('@server/lib/collectionsSync', () => ({ default: {} }));

import collectionsQuickSync from './collectionsQuickSync';

const makeClient = () => ({
  removeLabelFromItem: vi.fn(),
  addLabelToItem: vi.fn(async () => undefined),
});

const cleanup = (items: unknown[], client: unknown) =>
  (
    collectionsQuickSync as unknown as {
      cleanupPlaceholdersForRecentItems: (
        items: unknown[],
        libraryId: string,
        plexClient: unknown
      ) => Promise<{ deletedCount: number }>;
    }
  ).cleanupPlaceholdersForRecentItems(items, '1', client);

const movie = (extra: Record<string, unknown> = {}) => ({
  ratingKey: '900',
  title: 'Film',
  type: 'movie',
  guid: 'plex://movie/abc',
  Guid: [{ id: 'tmdb://42' }],
  ...extra,
});

const show = (extra: Record<string, unknown> = {}) => ({
  ratingKey: '901',
  title: 'Show',
  type: 'show',
  guid: 'plex://show/abc',
  Guid: [{ id: 'tmdb://77' }],
  ...extra,
});

const dbRecord = (
  tmdbId: number,
  mediaType: 'movie' | 'tv',
  extra: Record<string, unknown> = {}
) => ({
  id: 1,
  tmdbId,
  mediaType,
  configId: 'cfg-1',
  ...extra,
  placeholderPath: 'x/x.mkv',
});

describe('quick sync placeholder label enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cfg.libType = 'movie';
    cfg.libraryId = '1';
    cfg.placeholders = true;
    db.records = [];
  });

  it('labels a recent placeholder that has a DB record but no label', async () => {
    db.records = [dbRecord(42, 'movie', { plexRatingKey: '900' })];
    const client = makeClient();
    await cleanup([movie({ editionTitle: 'Trailer' })], client);
    expect(client.addLabelToItem).toHaveBeenCalledWith(
      '900',
      'trailer-placeholder'
    );
    expect(logger.info).toHaveBeenCalledWith(
      'Quick sync: applied missing placeholder label',
      expect.objectContaining({ ratingKey: '900', reason: 'db' })
    );
  });

  it('labels an edition-titled movie placeholder with no DB record', async () => {
    const client = makeClient();
    await cleanup([movie({ editionTitle: 'Trailer' })], client);
    expect(client.addLabelToItem).toHaveBeenCalledWith(
      '900',
      'trailer-placeholder'
    );
    expect(logger.info).toHaveBeenCalledWith(
      'Quick sync: applied missing placeholder label',
      expect.objectContaining({ reason: 'edition' })
    );
  });

  it('does not re-label an item that already has the label', async () => {
    db.records = [dbRecord(42, 'movie')];
    const client = makeClient();
    await cleanup(
      [
        movie({
          editionTitle: 'Trailer',
          Label: [{ tag: 'Trailer-Placeholder' }],
        }),
      ],
      client
    );
    expect(client.addLabelToItem).not.toHaveBeenCalled();
  });

  it('does not label a Season-00-only show with no DB record or edition', async () => {
    cfg.libType = 'show';
    const client = makeClient();
    await cleanup([show({ Children: { Metadata: [{ index: 0 }] } })], client);
    expect(client.addLabelToItem).not.toHaveBeenCalled();
  });

  it('labels an edition-titled TV placeholder', async () => {
    cfg.libType = 'show';
    const client = makeClient();
    await cleanup([show({ editionTitle: 'Coming Soon' })], client);
    expect(client.addLabelToItem).toHaveBeenCalledWith(
      '901',
      'trailer-placeholder'
    );
  });

  it('does not label a real item and still runs the existing cleanup', async () => {
    db.records = [dbRecord(42, 'movie')];
    const client = makeClient();
    const res = await cleanup([movie()], client);
    expect(client.addLabelToItem).not.toHaveBeenCalled();
    expect(client.removeLabelFromItem).toHaveBeenCalledWith(
      '900',
      'trailer-placeholder'
    );
    expect(removePlaceholder).toHaveBeenCalledTimes(1);
    expect(res.deletedCount).toBe(1);
  });

  it('does nothing when no config on the library has placeholders enabled', async () => {
    cfg.placeholders = false;
    const client = makeClient();
    await cleanup([movie({ editionTitle: 'Trailer' })], client);
    expect(client.addLabelToItem).not.toHaveBeenCalled();
  });

  it('logs and continues when the label write fails', async () => {
    const client = makeClient();
    client.addLabelToItem.mockRejectedValue(new Error('plex down'));
    await expect(
      cleanup(
        [
          movie({ editionTitle: 'Trailer' }),
          movie({ ratingKey: '901', editionTitle: 'Trailer' }),
        ],
        client
      )
    ).resolves.toBeDefined();
    expect(client.addLabelToItem).toHaveBeenCalledTimes(2);
  });

  it('finds a multi-source record stored under a -source-N config id', async () => {
    db.records = [
      dbRecord(42, 'movie', {
        configId: 'cfg-1-source-2',
        plexRatingKey: '900',
      }),
    ];
    const client = makeClient();
    await cleanup([movie({ editionTitle: 'Trailer' })], client);
    expect(logger.info).toHaveBeenCalledWith(
      'Quick sync: applied missing placeholder label',
      expect.objectContaining({ reason: 'db' })
    );
  });

  it('matches a config whose libraryId is an array containing the library', async () => {
    cfg.libraryId = ['1', '2'];
    const client = makeClient();
    await cleanup([movie({ editionTitle: 'Trailer' })], client);
    expect(client.addLabelToItem).toHaveBeenCalledTimes(1);
  });

  describe('DB route on a Season-00-only show', () => {
    const run = async (extra: Record<string, unknown>) => {
      cfg.libType = 'show';
      db.records = [dbRecord(77, 'tv', extra)];
      const client = makeClient();
      await cleanup([show({ Children: { Metadata: [{ index: 0 }] } })], client);
      return client;
    };

    it('does not label when the record tracks a different ratingKey', async () => {
      const client = await run({ plexRatingKey: '555' });
      expect(client.addLabelToItem).not.toHaveBeenCalled();
    });

    it('labels when the record tracks this ratingKey', async () => {
      const client = await run({ plexRatingKey: '901' });
      expect(client.addLabelToItem).toHaveBeenCalledWith(
        '901',
        'trailer-placeholder'
      );
    });

    it('does not label when the record has no ratingKey yet', async () => {
      const client = await run({});
      expect(client.addLabelToItem).not.toHaveBeenCalled();
    });
  });
});
