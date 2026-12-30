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

const h = vi.hoisted(() => ({
  finish: undefined as undefined | ((fail?: boolean) => void),
  fullSync: { running: false, status: { running: false } },
}));

const settings = vi.hoisted(() => ({
  plex: {
    libraries: [{ key: '1', name: 'Movies', type: 'movie' }],
    collectionConfigs: [
      { id: 'c1', name: 'Neon Noir', type: 'tmdb', libraryId: '1' },
    ],
    hubConfigs: [],
  },
  load() {
    return this;
  },
  save: vi.fn(),
  markCollectionSynced: vi.fn(),
  setCollectionSyncError: vi.fn(),
  setCollectionSyncWarning: vi.fn(),
}));

vi.mock('@server/api/plexapi', () => ({
  default: class {
    getAllCollections = vi.fn(async () => []);
  },
}));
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
vi.mock('@server/lib/collectionsSync', () => ({ default: h.fullSync }));
vi.mock('@server/lib/collections/core/CollectionUtilities', async () => ({
  ...(await vi.importActual<object>(
    '@server/lib/collections/core/CollectionUtilities'
  )),
  getAdminUser: vi.fn(async () => ({ plexToken: 'token' })),
}));
vi.mock('@server/lib/collections/services/CollectionSyncService', () => ({
  collectionSyncService: {
    createSyncService: vi.fn(async () => ({
      // Settles only when the test says so, like a long Auto Franchise run
      processCollections: () =>
        new Promise((resolve, reject) => {
          h.finish = (fail) =>
            fail ? reject(new Error('Plex went away')) : resolve({});
        }),
    })),
  },
}));
vi.mock('@server/lib/collections/plex/HubSyncService', () => ({
  HubSyncService: class {
    syncUnifiedOrdering = vi.fn(async () => undefined);
  },
}));
vi.mock('@server/lib/collections/utils/TemplateEngine', () => ({
  templateEngine: {},
  TemplateEngine: class {},
}));
vi.mock('@server/lib/collections/services/LibraryCacheService', () => ({
  libraryCacheService: { getCache: vi.fn(async () => ({})) },
}));
vi.mock('@server/routes/reorder', () => ({
  autoReorderLibrary: vi.fn().mockResolvedValue(undefined),
}));

import { getAdminUser } from '@server/lib/collections/core/CollectionUtilities';
import { IndividualCollectionScheduler } from '@server/lib/collections/services/IndividualCollectionScheduler';

describe("a collection's sync button holds off a full sync", () => {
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
    h.finish = undefined;
    h.fullSync.running = false;
  });

  const press = async () => {
    const res = await fetch(`${base}/c1/sync`, { method: 'POST' });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(h.finish).toBeDefined());
  };

  it("keeps a full sync's wait open until the button sync finishes", async () => {
    await press();

    const wait = IndividualCollectionScheduler.waitForIndividualSyncsToComplete(
      () => false,
      10_000
    );
    let cleared: boolean | undefined;
    void wait.then((value) => (cleared = value));
    await new Promise((r) => setTimeout(r, 1_500));
    expect(cleared).toBeUndefined();

    h.finish?.();
    await expect(wait).resolves.toBe(true);
  });

  it('lets the full sync go once a button sync fails', async () => {
    await press();
    expect(IndividualCollectionScheduler.anyIndividualSyncRunning()).toBe(true);

    h.finish?.(true);
    await vi.waitFor(() =>
      expect(IndividualCollectionScheduler.anyIndividualSyncRunning()).toBe(
        false
      )
    );
  });

  it('refuses the button sync when a full sync claims the run during its setup', async () => {
    vi.mocked(getAdminUser).mockImplementationOnce(async () => {
      h.fullSync.running = true;
      return { plexToken: 'token' } as Awaited<ReturnType<typeof getAdminUser>>;
    });

    const res = await fetch(`${base}/c1/sync`, { method: 'POST' });

    expect(res.status).toBe(409);
    expect(IndividualCollectionScheduler.anyIndividualSyncRunning()).toBe(
      false
    );
    expect(h.finish).toBeUndefined();
  });
});
