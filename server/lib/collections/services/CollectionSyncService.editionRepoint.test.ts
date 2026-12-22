import type PlexAPI from '@server/api/plexapi';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { collectionSyncService } from './CollectionSyncService';

const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  configs: [] as Record<string, unknown>[],
}));
const cleanup = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<boolean>>(async () => true)
);
const roots = vi.hoisted(() => ({ map: {} as Record<string, string> }));

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({ plex: { collectionConfigs: state.configs } }),
}));
vi.mock('@server/datasource', () => ({
  getRepository: () => ({
    createQueryBuilder: () => ({
      where: (sql: string) => ({
        getMany: async () =>
          sql.includes('pendingRealRatingKey IS NOT NULL')
            ? state.rows.filter((r) => r.pendingRealRatingKey != null)
            : state.rows,
      }),
    }),
  }),
}));
vi.mock('@server/api/themoviedb', () => ({ default: class {} }));
vi.mock('@server/lib/placeholders/services/PlaceholderCleanup', () => ({
  cleanupPlaceholderForRealContent: cleanup,
  rootOf: (configId: string) => roots.map[configId] ?? '/root',
  removeGhostEntries: vi.fn(),
}));
vi.mock('@server/lib/placeholders/placeholderManager', () => ({
  resolveRecordPath: (root: string, p: string) => {
    if (p.includes('..')) throw new Error('escapes root');
    return root + '/' + p;
  },
}));
vi.mock('@server/lib/placeholders/helpers/placeholderPathHelpers', () => ({
  getPlaceholderRootFolder: () => '/root',
}));

const RUN_START = '2026-11-28T00:00:00.000Z';

const REAL = {
  type: 'show',
  Guid: [{ id: 'tmdb://1' }],
};

const plexWith = (
  members: string[] | Error | Record<string, string[] | Error>,
  real: unknown = REAL
) =>
  ({
    getCollectionItemsOrThrow: vi.fn(async (rk: string) => {
      const m =
        Array.isArray(members) || members instanceof Error
          ? members
          : members[rk];
      if (m instanceof Error) throw m;
      return m;
    }),
    getMetadata: vi.fn(
      async (_rk: string, opts?: { includeChildren?: boolean }) => {
        if (real instanceof Error) throw real;
        if (opts?.includeChildren) return real;
        const rest = { ...(real as Record<string, unknown>) };
        delete rest.Children;
        return rest;
      }
    ),
    removeItemFromCollection: vi.fn(async () => undefined),
  } as unknown as PlexAPI & {
    removeItemFromCollection: ReturnType<typeof vi.fn>;
  });

beforeEach(() => {
  cleanup.mockClear();
  roots.map = {};
  state.rows = [
    {
      configId: 'cfg',
      placeholderPath: 'Show {edition-Trailer}',
      plexRatingKey: '100',
      pendingRealRatingKey: '200',
      tmdbId: 1,
      mediaType: 'tv',
      title: 'Show',
    },
  ];
  state.configs = [
    {
      id: 'cfg',
      collectionRatingKey: '9',
      libraryId: '1',
      lastSyncedAt: RUN_START,
    },
  ];
});

const run = (plex: PlexAPI) =>
  collectionSyncService['processEditionRepoints'](plex, RUN_START);

it('cleans up when the edition is no longer in the collection', async () => {
  const plex = plexWith([]);
  await run(plex);
  expect(plex.removeItemFromCollection).not.toHaveBeenCalled();
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it('removes the edition when its config synced this run and the real show never joined', async () => {
  const plex = plexWith(['100']);
  await run(plex);
  expect(plex.removeItemFromCollection).toHaveBeenCalledWith('9', '100');
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it('defers when the config did not sync this run', async () => {
  state.configs[0].lastSyncedAt = '2026-11-27T00:00:00.000Z';
  const plex = plexWith(['100']);
  await run(plex);
  expect(plex.removeItemFromCollection).not.toHaveBeenCalled();
  expect(cleanup).not.toHaveBeenCalled();
});

it('defers when the collection read throws', async () => {
  const plex = plexWith(new Error('plex down'));
  await run(plex);
  expect(plex.removeItemFromCollection).not.toHaveBeenCalled();
  expect(cleanup).not.toHaveBeenCalled();
});

it('defers when the pending real show has the wrong tmdb id', async () => {
  const plex = plexWith([], { type: 'show', Guid: [{ id: 'tmdb://999' }] });
  await run(plex);
  expect(cleanup).not.toHaveBeenCalled();
});

it('accepts a real show whose matching tmdb id is not its first', async () => {
  const plex = plexWith([], {
    type: 'show',
    Guid: [{ id: 'tmdb://999' }, { id: 'tmdb://1' }],
  });
  await run(plex);
  expect(cleanup).toHaveBeenCalled();
});

it('defers when the pending real show is itself an edition', async () => {
  const plex = plexWith([], { ...REAL, editionTitle: 'Trailer' });
  await run(plex);
  expect(cleanup).not.toHaveBeenCalled();
});

it('defers when the pending real show cannot be fetched', async () => {
  const plex = plexWith([], new Error('404'));
  await run(plex);
  expect(cleanup).not.toHaveBeenCalled();
});

it('does not clean up when one of two collections defers', async () => {
  state.configs[0] = {
    id: 'cfg',
    collectionRatingKeys: ['9', '10'],
    libraryId: '1',
    lastSyncedAt: '2026-11-27T00:00:00.000Z',
  };
  const plex = plexWith({ '9': ['100', '200'], '10': ['100'] });
  await run(plex);
  expect(plex.removeItemFromCollection).toHaveBeenCalledTimes(1);
  expect(cleanup).not.toHaveBeenCalled();
});

it('skips the re-point pass when the sync was cancelled', async () => {
  const svc = collectionSyncService as unknown as { cancelled: boolean };
  svc.cancelled = true;
  const plex = plexWith(['100']);
  try {
    await run(plex);
  } finally {
    svc.cancelled = false;
  }
  expect(plex.getCollectionItemsOrThrow).not.toHaveBeenCalled();
  expect(cleanup).not.toHaveBeenCalled();
});

it('defers when the pending real show only has a Season 00', async () => {
  const plex = plexWith([], {
    ...REAL,
    Children: { Metadata: [{ index: 0 }] },
  });
  await run(plex);
  expect(cleanup).not.toHaveBeenCalled();
});

it('defers when the pending real item is not a show', async () => {
  const plex = plexWith([], { ...REAL, type: 'movie' });
  await run(plex);
  expect(cleanup).not.toHaveBeenCalled();
});

it('stops before removing or cleaning up when cancelled mid-pass', async () => {
  const plex = plexWith(['100', '200']);
  (
    plex.getCollectionItemsOrThrow as ReturnType<typeof vi.fn>
  ).mockImplementation(async () => {
    collectionSyncService['cancelled'] = true;
    return ['100', '200'];
  });
  try {
    await run(plex);
  } finally {
    collectionSyncService['cancelled'] = false;
  }
  expect(plex.removeItemFromCollection).not.toHaveBeenCalled();
  expect(cleanup).not.toHaveBeenCalled();
});

it('waits when the edition ratingKey is unknown and a config has not synced this run', async () => {
  state.rows[0].plexRatingKey = null;
  state.configs[0].lastSyncedAt = '2026-11-27T00:00:00.000Z';
  const plex = plexWith([]);
  await run(plex);
  expect(cleanup).not.toHaveBeenCalled();
});

it('cleans up an unknown-ratingKey edition once every config synced this run', async () => {
  state.rows[0].plexRatingKey = null;
  const plex = plexWith([]);
  await run(plex);
  expect(cleanup).toHaveBeenCalled();
});

it('cleans up an unknown-ratingKey edition when the custom-scheduled owner already holds the real show', async () => {
  state.rows[0].plexRatingKey = null;
  state.configs[0].lastSyncedAt = '2026-11-27T00:00:00.000Z';
  state.configs[0].customSyncSchedule = { enabled: true };
  const plex = plexWith(['200']);
  await run(plex);
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it('waits on an unknown-ratingKey edition when every owner is custom-scheduled and the real show is not in the collection', async () => {
  state.rows[0].plexRatingKey = null;
  state.configs[0].lastSyncedAt = '2026-11-27T00:00:00.000Z';
  state.configs[0].customSyncSchedule = { enabled: true };
  const plex = plexWith([]);
  await run(plex);
  expect(cleanup).not.toHaveBeenCalled();
});

it('waits when a custom-scheduled co-owner lacks the real show even though the other owner synced', async () => {
  state.rows[0].plexRatingKey = null;
  state.rows.push({ ...state.rows[0], configId: 'cfg2' });
  state.configs.push({
    id: 'cfg2',
    collectionRatingKey: '10',
    libraryId: '1',
    lastSyncedAt: '2026-11-27T00:00:00.000Z',
    customSyncSchedule: { enabled: true },
  });
  const plex = plexWith({ '9': [], '10': [] });
  await run(plex);
  expect(cleanup).not.toHaveBeenCalled();
});

it('waits on an unknown-ratingKey edition when the membership read throws', async () => {
  state.rows[0].plexRatingKey = null;
  state.configs[0].lastSyncedAt = '2026-11-27T00:00:00.000Z';
  const plex = plexWith(new Error('plex down'));
  await run(plex);
  expect(cleanup).not.toHaveBeenCalled();
});

it('cleans up an unknown-ratingKey edition when the owner has no collections', async () => {
  state.rows[0].plexRatingKey = null;
  state.configs[0] = {
    id: 'cfg',
    libraryId: '1',
    lastSyncedAt: '2026-11-27T00:00:00.000Z',
  };
  const plex = plexWith([]);
  await run(plex);
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it('treats identical relative paths in different TV roots as separate placeholders', async () => {
  roots.map = { cfgA: '/rootA', cfgB: '/rootB' };
  state.rows = [
    { ...state.rows[0], configId: 'cfgA' },
    { ...state.rows[0], configId: 'cfgB', pendingRealRatingKey: '300' },
  ];
  state.configs = [
    {
      id: 'cfgA',
      collectionRatingKey: '9',
      libraryId: '1',
      lastSyncedAt: RUN_START,
    },
    {
      id: 'cfgB',
      collectionRatingKey: '10',
      libraryId: '2',
      lastSyncedAt: RUN_START,
    },
  ];
  const plex = plexWith({ '9': [], '10': [] });
  await run(plex);
  const paths = cleanup.mock.calls.map((c) => (c as unknown[])[1]);
  expect(paths).toEqual([
    '/rootA/Show {edition-Trailer}',
    '/rootB/Show {edition-Trailer}',
  ]);
});

it('skips only a row whose stored path escapes its root', async () => {
  state.rows = [
    { ...state.rows[0], placeholderPath: '../evil', tmdbId: 7 },
    { ...state.rows[0] },
  ];
  const plex = plexWith([]);
  await run(plex);
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(cleanup.mock.calls[0][1]).toBe('/root/Show {edition-Trailer}');
});

describe('shared tmdbId across roots', () => {
  beforeEach(() => {
    roots.map = { cfgA: '/rootA', cfgB: '/rootB' };
    state.rows = [
      { ...state.rows[0], configId: 'cfgA' },
      { ...state.rows[0], configId: 'cfgB', pendingRealRatingKey: '300' },
    ];
    state.configs = [
      {
        id: 'cfgA',
        collectionRatingKey: '9',
        libraryId: '1',
        lastSyncedAt: RUN_START,
      },
      {
        id: 'cfgB',
        collectionRatingKey: '10',
        libraryId: '2',
        lastSyncedAt: RUN_START,
      },
    ];
  });

  it('still cleans root A, path-scoped, when root B fails its gate', async () => {
    const plex = plexWith({ '9': [], '10': [] });
    const getMetadata = plex.getMetadata as ReturnType<typeof vi.fn>;
    const orig = getMetadata.getMockImplementation() as (
      ...a: unknown[]
    ) => Promise<unknown>;
    getMetadata.mockImplementation(async (rk: string, o?: never) =>
      rk === '300'
        ? { type: 'show', Guid: [{ id: 'tmdb://999' }] }
        : orig(rk, o)
    );
    await run(plex);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup.mock.calls[0]).toEqual([
      1,
      '/rootA/Show {edition-Trailer}',
      'tv',
      plex,
      '100',
      { scopeToPath: true },
    ]);
  });

  it('cleans both roots, each path-scoped, when both pass', async () => {
    const plex = plexWith({ '9': [], '10': [] });
    await run(plex);
    expect(cleanup).toHaveBeenCalledTimes(2);
    for (const c of cleanup.mock.calls) {
      expect((c as unknown[])[5]).toEqual({ scopeToPath: true });
    }
  });

  it('cleans root A when root B has no pending real show (still a live placeholder)', async () => {
    state.rows[1].pendingRealRatingKey = null;
    const plex = plexWith({ '9': [], '10': [] });
    await run(plex);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup.mock.calls[0][1]).toBe('/rootA/Show {edition-Trailer}');
    expect((cleanup.mock.calls[0] as unknown[])[5]).toEqual({
      scopeToPath: true,
    });
  });
});

it('never removes the real show when its key was stored as the placeholder key', async () => {
  state.rows[0].plexRatingKey = '200';
  const plex = plexWith(['200']);
  await run(plex);
  expect(plex.removeItemFromCollection).not.toHaveBeenCalled();
  expect(cleanup).toHaveBeenCalledTimes(1);
});
