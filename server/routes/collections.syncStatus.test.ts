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

const sync = vi.hoisted(() => ({
  status: {
    running: false,
    pending: false,
    currentStage: '',
    totalCollections: 0,
    processedCollections: 0,
    progress: 0,
  },
}));
const apply = vi.hoisted(() => ({ status: { running: false } }));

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
  return {
    ...actual,
    getSettings: () => ({
      plex: { libraries: [], collectionConfigs: [], hubConfigs: [] },
      getGlobalSyncStatus: () => ({}),
    }),
  };
});
vi.mock('@server/lib/collectionsSync', () => ({ default: sync }));
vi.mock('@server/lib/rotation/rotationApply', () => ({
  rotationApply: apply,
  default: apply,
}));
vi.mock('@server/lib/collections/utils/TemplateEngine', () => ({
  templateEngine: {},
  TemplateEngine: class {},
}));
vi.mock('@server/lib/collections/services/LibraryCacheService', () => ({
  libraryCacheService: {},
}));
vi.mock('@server/routes/reorder', () => ({
  autoReorderLibrary: vi.fn().mockResolvedValue(undefined),
}));

describe('GET /sync/status busy flag', () => {
  let server: Server;
  let base = '';

  beforeAll(async () => {
    const { default: routes } = await import('./collections');
    const app = express();
    app.use('/', routes);
    await new Promise<void>((r) => {
      server = app.listen(0, () => r());
    });
    base = `http://localhost:${(server.address() as { port: number }).port}`;
  }, 60_000);
  afterAll(() => server?.close());
  beforeEach(() => {
    sync.status.running = false;
    sync.status.pending = false;
    apply.status.running = false;
  });

  const get = async () => (await fetch(`${base}/sync/status`)).json();

  it('is false when nothing is going on', async () => {
    const body = await get();
    expect(body.busy).toBe(false);
    expect(body.running).toBe(false);
  });

  it('is true while a sync is pending but not running', async () => {
    sync.status.pending = true;
    const body = await get();
    expect(body.running).toBe(false);
    expect(body.busy).toBe(true);
  });

  it('is true while a rotation apply runs', async () => {
    apply.status.running = true;
    const body = await get();
    expect(body.running).toBe(false);
    expect(body.busy).toBe(true);
  });

  it('is true while a sync runs', async () => {
    sync.status.running = true;
    expect((await get()).busy).toBe(true);
  });
});
