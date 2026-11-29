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
    libraries: [{ key: '1', name: 'Movies', type: 'movie' }],
    collectionConfigs: [] as Record<string, unknown>[],
    hubConfigs: [],
    preExistingCollectionConfigs: [],
  },
  save: () => undefined,
  markCollectionModified: () => undefined,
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

describe('PUT /:id/settings clearing numeric fields', () => {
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
    settings.plex.collectionConfigs = [
      {
        id: 'c1',
        name: 'Trending',
        type: 'trakt',
        subtype: 'trending',
        libraryId: '1',
        libraryName: 'Movies',
        template: 'Trending',
        maxItems: 30,
        minimumYear: 2010,
      },
    ];
  });

  const put = (body: object) =>
    fetch(`${base}/c1/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const get = async () =>
    (await (await fetch(`${base}/`)).json()).collectionConfigs[0];

  it('clears maxItems and minimumYear when sent as null', async () => {
    expect((await put({ maxItems: null, minimumYear: null })).status).toBe(200);
    const config = await get();
    expect(config).not.toHaveProperty('maxItems');
    expect(config).not.toHaveProperty('minimumYear');
  });

  it('keeps them when they are not sent', async () => {
    expect((await put({ template: 'Trending' })).status).toBe(200);
    const config = await get();
    expect(config.maxItems).toBe(30);
    expect(config.minimumYear).toBe(2010);
  });
});
