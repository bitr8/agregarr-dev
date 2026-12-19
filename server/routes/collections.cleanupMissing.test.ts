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

type Cfg = Record<string, unknown>;

const settings = vi.hoisted(() => ({
  plex: {
    ip: '127.0.0.1',
    port: 32400,
    libraries: [{ key: '1', name: 'Movies', type: 'movie' }],
    collectionConfigs: [] as Cfg[],
    hubConfigs: [] as Cfg[],
    preExistingCollectionConfigs: [] as Cfg[],
  },
  save: () => undefined,
  markCollectionModified: () => undefined,
}));

const plex = vi.hoisted(() => ({
  deleteHubItem: vi.fn(async (): Promise<void> => undefined),
}));

vi.mock('@server/api/plexapi', () => ({
  default: class {
    deleteHubItem = plex.deleteHubItem;
  },
}));
vi.mock('@server/datasource', () => ({
  getRepository: () => ({
    findOne: async () => ({ id: 1, plexToken: 'token' }),
  }),
}));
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
  () => ({
    IndividualCollectionScheduler: {
      refreshAllJobs: vi.fn(),
      reconcileJobs: vi.fn(),
      syncNowOnce: vi.fn(),
      cancelCollectionSync: vi.fn(),
    },
  })
);
vi.mock('@server/routes/reorder', () => ({
  autoReorderLibrary: vi.fn().mockResolvedValue(undefined),
}));

describe('DELETE /cleanup-missing', () => {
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
  afterAll(() => server?.close());

  beforeEach(() => {
    plex.deleteHubItem.mockReset();
    settings.plex.collectionConfigs = [
      {
        id: 'gone',
        name: 'Gone',
        libraryId: '1',
        missing: true,
        collectionRatingKey: '10',
      },
      { id: 'kept', name: 'Kept', libraryId: '1', collectionRatingKey: '20' },
    ];
    settings.plex.hubConfigs = [];
    settings.plex.preExistingCollectionConfigs = [];
  });

  it('keeps settings changed by a concurrent writer during the Plex calls', async () => {
    plex.deleteHubItem.mockImplementation(async () => {
      settings.plex.collectionConfigs = settings.plex.collectionConfigs.map(
        (c) => (c.id === 'kept' ? { ...c, collectionRatingKey: '99' } : c)
      );
    });

    const res = await fetch(`${base}/cleanup-missing`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      cleanupCount: 1,
      hubDeleteCount: 1,
    });
    expect(settings.plex.collectionConfigs).toEqual([
      { id: 'kept', name: 'Kept', libraryId: '1', collectionRatingKey: '99' },
    ]);
  });

  it('does not count a config that recovered during the Plex calls', async () => {
    plex.deleteHubItem.mockImplementation(async () => {
      settings.plex.collectionConfigs = settings.plex.collectionConfigs.map(
        (c) => (c.id === 'gone' ? { ...c, missing: undefined } : c)
      );
    });
    const res = await fetch(`${base}/cleanup-missing`, { method: 'DELETE' });
    expect(await res.json()).toMatchObject({ cleanupCount: 0 });
    expect(settings.plex.collectionConfigs.map((c) => c.id)).toEqual([
      'gone',
      'kept',
    ]);
  });

  it('keeps a healthy config that shares an id with a missing one', async () => {
    settings.plex.collectionConfigs.push({
      id: 'gone',
      name: 'Healthy twin',
      libraryId: '2',
      collectionRatingKey: '30',
    });
    const res = await fetch(`${base}/cleanup-missing`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(settings.plex.collectionConfigs.map((c) => c.name)).toEqual([
      'Kept',
      'Healthy twin',
    ]);
  });
});
