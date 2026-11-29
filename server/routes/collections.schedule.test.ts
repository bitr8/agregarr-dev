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
  save: vi.fn(),
  markCollectionModified: () => undefined,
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
vi.mock('@server/routes/reorder', () => ({
  autoReorderLibrary: vi.fn().mockResolvedValue(undefined),
}));

const stored = {
  enabled: true,
  scheduleType: 'preset',
  preset: '1w',
  startNow: false,
  startDate: '05-12',
  startTime: '09:00',
  firstSyncAt: '2026-01-01T00:00:00.000Z',
  anchorAt: '2026-12-05T09:00',
};

describe('collection schedule routes', () => {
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
    vi.clearAllMocks();
    settings.plex.collectionConfigs = [
      {
        id: 'c1',
        name: 'Trending',
        type: 'trakt',
        subtype: 'trending',
        libraryId: '1',
        libraryName: 'Movies',
        template: 'Trending',
        customSyncSchedule: { ...stored },
      },
    ];
  });

  const put = (body: object) =>
    fetch(`${base}/c1/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const schedule = () =>
    (settings.plex.collectionConfigs[0] as { customSyncSchedule: object })
      .customSyncSchedule;

  it('keeps the schedule untouched when the body omits it', async () => {
    expect((await put({ template: 'Trending' })).status).toBe(200);
    expect(schedule()).toEqual(stored);
    expect(scheduler.syncNowOnce).not.toHaveBeenCalled();
  });

  it('ignores a client-sent anchorAt and keeps the stored anchor', async () => {
    const res = await put({
      customSyncSchedule: { ...stored, anchorAt: '1999-01-01T00:00' },
    });
    expect(res.status).toBe(200);
    expect(schedule()).toEqual(stored);
  });

  it('keeps a past anchor when the same visible date is saved again', async () => {
    const pastStored = {
      ...stored,
      anchorAt: '2026-01-01T09:00',
      startDate: '01-01',
    };
    settings.plex.collectionConfigs[0].customSyncSchedule = pastStored;
    const res = await put({
      customSyncSchedule: { ...pastStored, anchorAt: undefined },
    });
    expect(res.status).toBe(200);
    expect(schedule()).toEqual(pastStored);
  });

  it('rejects an impossible start date with 400 and does not save', async () => {
    const res = await put({
      customSyncSchedule: { ...stored, startDate: '31-04' },
    });
    expect(res.status).toBe(400);
    expect(settings.save).not.toHaveBeenCalled();
    expect(schedule()).toEqual(stored);
  });

  it('accepts 29-02 and resolves it to a leap-year anchor', async () => {
    const res = await put({
      customSyncSchedule: { ...stored, startDate: '29-02' },
    });
    expect(res.status).toBe(200);
    expect(
      (schedule() as { anchorAt: string }).anchorAt.endsWith('-02-29T09:00')
    ).toBe(true);
  });

  it('switching to start-now anchors at now and syncs the collection once', async () => {
    const before = Date.now();
    const res = await put({
      customSyncSchedule: { ...stored, startNow: true },
    });
    expect(res.status).toBe(200);
    const s = schedule() as { anchorAt: string; firstSyncAt: string };
    expect(new Date(s.firstSyncAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(s.anchorAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(scheduler.syncNowOnce).toHaveBeenCalledTimes(1);
    expect(scheduler.syncNowOnce).toHaveBeenCalledWith('c1');
    expect(scheduler.reconcileJobs).toHaveBeenCalled();
  });

  it('a start-now preset change restarts the cycle without an immediate sync', async () => {
    settings.plex.collectionConfigs[0].customSyncSchedule = {
      enabled: true,
      scheduleType: 'preset',
      preset: '1d',
      startNow: true,
      firstSyncAt: '2026-01-01T00:00:00.000Z',
      anchorAt: '2026-01-01T00:00',
    };
    const res = await put({
      customSyncSchedule: {
        enabled: true,
        scheduleType: 'preset',
        preset: '1w',
        startNow: true,
      },
    });
    expect(res.status).toBe(200);
    expect((schedule() as { anchorAt: string }).anchorAt).not.toBe(
      '2026-01-01T00:00'
    );
    expect(scheduler.syncNowOnce).not.toHaveBeenCalled();
  });
});
