import express from 'express';
import type { Server } from 'http';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const settings = vi.hoisted(() => ({
  plex: {
    libraries: [
      { key: '1', name: 'Movies', type: 'movie' },
      { key: '2', name: 'Series', type: 'show' },
      { key: '3', name: 'More', type: 'movie' },
    ],
    collectionConfigs: [] as Record<string, unknown>[],
    hubConfigs: [],
    preExistingCollectionConfigs: [],
  },
  save: vi.fn(),
  // Mirrors Settings.markCollectionModified: marks the live record
  markCollectionModified(id: string) {
    const live = settings.plex.collectionConfigs.find((c) => c.id === id);
    if (live) Object.assign(live, { needsSync: true });
  },
}));
const scheduler = vi.hoisted(() => ({
  reconcileJobs: vi.fn(),
  syncNowOnce: vi.fn(),
  refreshAllJobs: vi.fn(),
  cancelCollectionSync: vi.fn(),
}));

vi.mock('@server/api/plexapi', () => ({ default: class {} }));
vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
vi.mock('@server/entity/User', () => ({ User: class {} }));
vi.mock('@server/middleware/auth', () => ({
  isAuthenticated: () => (_a: unknown, _b: unknown, next: () => void) => next(),
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', async () => {
  const actual = await vi.importActual<object>('@server/lib/settings');
  return { ...actual, getSettings: () => settings };
});
vi.mock('@server/lib/collections/utils/TemplateEngine', () => ({
  templateEngine: {
    getDefaultContext: () => ({}),
    processTemplate: (t: string) => t,
  },
  TemplateEngine: class {},
}));
vi.mock('@server/lib/collections/services/LibraryCacheService', () => ({
  libraryCacheService: {},
}));
vi.mock(
  '@server/lib/collections/services/IndividualCollectionScheduler',
  () => ({ IndividualCollectionScheduler: scheduler })
);
const rotation = vi.hoisted(() => ({
  onCollectionDeleted: vi.fn(),
  reassertManagedFields: vi.fn(),
}));
vi.mock('@server/lib/rotation/RotationGroupService', () => ({
  default: rotation,
}));
const ids = vi.hoisted(() => ({
  next: 20000,
  configsAtAllocation: [] as number[],
}));
vi.mock('@server/utils/idGenerator', () => ({
  IdGenerator: {
    generateIds: (count: number) => {
      ids.configsAtAllocation.push(settings.plex.collectionConfigs.length);
      return Array.from({ length: count }, () => String(ids.next++));
    },
    generateId: () => String(ids.next++),
  },
}));
vi.mock('@server/routes/reorder', () => ({
  autoReorderLibrary: vi.fn().mockResolvedValue(undefined),
}));

type Stored = Record<string, unknown>;

describe('changing the libraries of a collection', () => {
  let server: Server;
  let base = '';

  beforeAll(async () => {
    const { default: routes } = await import('./collections');
    const app = express();
    app.use(express.json());
    app.use('/', routes);
    await new Promise<void>((r) => {
      server = app.listen(0, () => r());
    });
    base = `http://localhost:${(server.address() as { port: number }).port}`;
  }, 60_000);
  afterAll(() => {
    server?.close();
  });

  const single = (extra: Stored = {}): Stored => ({
    id: 'c1',
    name: 'Top on Netflix',
    type: 'networks',
    subtype: 'netflix_top_10',
    libraryId: '1',
    libraryName: 'Movies',
    mediaType: 'movie',
    template: 'Top on Netflix',
    isLinked: false,
    linkId: 0,
    collectionRatingKey: '555',
    ...extra,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    settings.plex.collectionConfigs = [single()];
  });

  // The edit form echoes the stored link fields alongside the selection.
  const put = (libraryIds: string[] | undefined, extra: Stored = {}) =>
    fetch(`${base}/c1/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        template: 'Top on Netflix',
        libraryId: '1',
        libraryName: 'Movies',
        mediaType: 'movie',
        isLinked: false,
        linkId: 0,
        libraryIds,
        ...extra,
      }),
    });
  const configs = () => settings.plex.collectionConfigs;
  const inLibrary = (id: string) => configs().find((c) => c.libraryId === id);

  it('adding a library links the collection and creates one for the new library', async () => {
    expect((await put(['1', '2'])).status).toBe(200);

    expect(configs()).toHaveLength(2);
    const movies = inLibrary('1') as Stored;
    const series = inLibrary('2') as Stored;
    expect(movies.id).toBe('c1');
    expect(movies.isLinked).toBe(true);
    expect(movies.linkId).toBeGreaterThanOrEqual(1);
    expect(movies.collectionRatingKey).toBe('555');
    expect(series).toMatchObject({
      isLinked: true,
      linkId: movies.linkId,
      libraryName: 'Series',
      mediaType: 'tv',
      collectionRatingKey: undefined,
    });
    expect(series.id).not.toBe('c1');
    for (const c of configs()) {
      expect(c.libraryIds).toBeUndefined();
      expect(c.libraryNames).toBeUndefined();
    }
  });

  it('swapping the only library replaces the collection with one in the new library', async () => {
    expect((await put(['2'])).status).toBe(200);

    expect(configs()).toHaveLength(1);
    expect(inLibrary('1')).toBeUndefined();
    expect(inLibrary('2')).toMatchObject({
      libraryName: 'Series',
      mediaType: 'tv',
      isLinked: true,
    });
  });

  it('saving the same single library leaves it unlinked', async () => {
    expect((await put(['1'])).status).toBe(200);

    expect(configs()).toHaveLength(1);
    expect(configs()[0]).toMatchObject({
      id: 'c1',
      isLinked: false,
      linkId: 0,
    });
    expect(configs()[0].libraryIds).toBeUndefined();
  });

  it('a config left holding both libraries by the old save gets its second one when saved with both', async () => {
    settings.plex.collectionConfigs = [
      single({ libraryIds: ['1', '2'], libraryNames: ['Movies'] }),
    ];

    expect((await put(['1', '2'])).status).toBe(200);
    expect(inLibrary('2')).toMatchObject({ mediaType: 'tv', isLinked: true });
    expect(inLibrary('1')?.libraryIds).toBeUndefined();
  });

  it('unlinking a group whose members still hold the old selection adds nothing', async () => {
    settings.plex.collectionConfigs = [
      single({ isLinked: true, linkId: 4, libraryIds: ['1', '3'] }),
      single({
        id: 'c2',
        libraryId: '3',
        libraryName: 'More',
        isLinked: true,
        linkId: 4,
        libraryIds: ['1', '3'],
      }),
    ];
    // The linking handlers strip the selection (withoutLibrarySelection)
    const unlink = (id: string) =>
      fetch(`${base}/${id}/settings`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          template: 'Top on Netflix',
          isLinked: false,
          linkId: 4,
        }),
      });

    expect((await unlink('c1')).status).toBe(200);
    expect((await unlink('c2')).status).toBe(200);
    expect(configs()).toHaveLength(2);
    expect(configs().every((c) => c.isLinked === false)).toBe(true);
  });

  it('a new member starts with its own per-library state', async () => {
    settings.plex.collectionConfigs = [
      single({
        isPromotedToHub: true,
        lastSyncedAt: '2026-12-01',
        lastSyncError: 'boom',
        missing: true,
      }),
    ];
    expect((await put(['1', '2'])).status).toBe(200);
    const series = inLibrary('2') as Stored;
    expect(series.isPromotedToHub).toBeUndefined();
    expect(series.lastSyncedAt).toBeUndefined();
    expect(series.lastSyncError).toBeUndefined();
    expect(series.missing).toBeUndefined();
    expect(inLibrary('1')?.lastSyncedAt).toBe('2026-12-01');
  });

  it('a group member whose library has gone still saves', async () => {
    settings.plex.collectionConfigs = [
      single({ isLinked: true, linkId: 4 }),
      single({
        id: 'c2',
        libraryId: '8',
        libraryName: 'Gone',
        isLinked: true,
        linkId: 4,
      }),
    ];
    expect((await put(['1', '8'], { isLinked: true, linkId: 4 })).status).toBe(
      200
    );
    expect(configs()).toHaveLength(2);
  });

  it('adding a library to an existing linked group keeps its linkId', async () => {
    settings.plex.collectionConfigs = [
      single({ isLinked: true, linkId: 4 }),
      single({
        id: 'c2',
        libraryId: '3',
        libraryName: 'More',
        isLinked: true,
        linkId: 4,
      }),
    ];

    const res = await fetch(`${base}/c1/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        template: 'Top on Netflix',
        isLinked: true,
        linkId: 4,
        libraryIds: ['1', '3', '2'],
      }),
    });

    expect(res.status).toBe(200);
    expect(configs()).toHaveLength(3);
    expect(configs().every((c) => c.linkId === 4 && c.isLinked)).toBe(true);
    expect(inLibrary('2')?.mediaType).toBe('tv');
  });

  it('swapping removes the old config from rotation groups', async () => {
    expect((await put(['2'])).status).toBe(200);
    expect(rotation.onCollectionDeleted).toHaveBeenCalledWith('c1');
  });

  it('a new member does not inherit the legacy smart collection key', async () => {
    settings.plex.collectionConfigs = [
      single({ smartCollectionRatingKey: '777' }),
    ];
    expect((await put(['1', '2'])).status).toBe(200);
    expect(inLibrary('1')?.smartCollectionRatingKey).toBe('777');
    expect(inLibrary('2')?.smartCollectionRatingKey).toBeUndefined();
  });

  it('a name clash in the added library rejects the save and changes nothing', async () => {
    const clash = single({
      id: 'other',
      libraryId: '2',
      libraryName: 'Series',
      collectionRatingKey: '999',
    });
    settings.plex.collectionConfigs = [single(), clash];
    const before = JSON.parse(JSON.stringify(settings.plex.collectionConfigs));

    expect((await put(['2'])).status).toBe(400);
    expect(settings.plex.collectionConfigs).toEqual(before);
    expect(settings.save).not.toHaveBeenCalled();
  });

  it('rejects an unknown or empty selection before touching anything', async () => {
    const before = JSON.parse(JSON.stringify(settings.plex.collectionConfigs));
    expect((await put(['9'])).status).toBe(400);
    expect((await put(['1', '9'])).status).toBe(400);
    expect(settings.plex.collectionConfigs).toEqual(before);

    settings.plex.collectionConfigs = [
      single({ isLinked: true, linkId: 4 }),
      single({
        id: 'c2',
        libraryId: '3',
        libraryName: 'More',
        isLinked: true,
        linkId: 4,
      }),
    ];
    expect((await put([], { isLinked: true, linkId: 4 })).status).toBe(400);
    expect(configs()).toHaveLength(2);
  });

  it('a duplicate id in the selection does not link the collection', async () => {
    expect((await put(['1', '1'])).status).toBe(200);
    expect(configs()).toHaveLength(1);
    expect(configs()[0]).toMatchObject({ isLinked: false, linkId: 0 });
  });

  it('unlink and relink still save the link state they send', async () => {
    settings.plex.collectionConfigs = [
      single({ isLinked: true, linkId: 4 }),
      single({
        id: 'c2',
        libraryId: '3',
        libraryName: 'More',
        isLinked: true,
        linkId: 4,
      }),
    ];
    expect((await put(undefined, { isLinked: false, linkId: 4 })).status).toBe(
      200
    );
    expect(configs().find((c) => c.id === 'c1')?.isLinked).toBe(false);

    expect((await put(undefined, { isLinked: true, linkId: 4 })).status).toBe(
      200
    );
    expect(configs().find((c) => c.id === 'c1')?.isLinked).toBe(true);
  });

  it('marks the edited collection and the new member as needing sync', async () => {
    settings.plex.collectionConfigs = [single({ needsSync: false })];
    expect((await put(['1', '2'])).status).toBe(200);
    expect(inLibrary('1')?.needsSync).toBe(true);
    expect(inLibrary('2')?.needsSync).toBe(true);
  });

  it('an explicitly empty selection is rejected even when unlinked', async () => {
    expect((await put([])).status).toBe(400);
    expect(configs()).toHaveLength(1);
  });

  it("'all' expands to every library", async () => {
    expect((await put(['all'])).status).toBe(200);
    expect(
      configs()
        .map((c) => c.libraryId)
        .sort()
    ).toEqual(['1', '2', '3']);
  });

  it('a new member does not inherit the multi-collection Plex keys', async () => {
    settings.plex.collectionConfigs = [
      single({ collectionRatingKeys: ['11', '12'] }),
    ];
    expect((await put(['1', '2'])).status).toBe(200);
    expect(inLibrary('1')?.collectionRatingKeys).toEqual(['11', '12']);
    expect(inLibrary('2')?.collectionRatingKeys).toBeUndefined();
  });

  it('reserves ids for every added library before adding any of them', async () => {
    const clash = single({
      id: 'other',
      libraryId: '3',
      libraryName: 'More',
    });
    settings.plex.collectionConfigs = [single(), clash];
    ids.configsAtAllocation = [];
    const before = JSON.parse(JSON.stringify(settings.plex.collectionConfigs));

    expect((await put(['1', '2', '3'])).status).toBe(400);
    expect(ids.configsAtAllocation).toEqual([2]);
    expect(settings.plex.collectionConfigs).toEqual(before);
  });
});
