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

process.env.TZ = 'Australia/Sydney';

const settings = vi.hoisted(() => ({
  plex: {
    libraries: [{ key: '1', name: 'Movies', type: 'movie' }],
    collectionConfigs: [] as Record<string, unknown>[],
  },
  save: vi.fn(),
}));
const scheduler = vi.hoisted(() => ({
  reconcileJobs: vi.fn(),
  syncNowOnce: vi.fn(),
}));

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
vi.mock(
  '@server/lib/collections/services/IndividualCollectionScheduler',
  () => ({ IndividualCollectionScheduler: scheduler })
);

import {
  nextRunAfter,
  toSpec,
} from '@server/lib/collections/schedule/syncSchedule';
import type { CustomSyncSchedule } from '@server/lib/settings';

describe('POST /import schedules', () => {
  let server: Server;
  let base = '';

  beforeAll(async () => {
    const { default: routes } = await import('./collectionExportImport');
    const app = express();
    app.use(express.json());
    app.use('/', routes);
    await new Promise<void>((r) => {
      server = app.listen(0, () => r());
    });
    base = `http://localhost:${(server.address() as { port: number }).port}`;
  }, 60_000);
  afterAll(() => {
    vi.useRealTimers();
    server?.close();
  });

  const now = new Date('2026-11-29T12:00:00Z');
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    vi.clearAllMocks();
    settings.plex.collectionConfigs = [];
  });

  const importOne = async (schedule: object) => {
    settings.plex.collectionConfigs = [];
    const res = await fetch(`${base}/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        libraryId: '1',
        collections: [
          { name: 'Old export', type: 'trakt', customSyncSchedule: schedule },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const saved = settings.plex.collectionConfigs[0]
      .customSyncSchedule as CustomSyncSchedule;
    const next = nextRunAfter(
      toSpec(saved) as NonNullable<ReturnType<typeof toSpec>>,
      saved.anchorAt as string,
      now
    ) as Date;
    return { saved, next: next.toISOString() };
  };

  const oldExport = (preset: string) => ({
    enabled: true,
    scheduleType: 'preset',
    preset,
    startDate: '01-01',
    startTime: '09:00',
  });

  it('an old export with the hidden 01-01 09:00 default continues its cycle', async () => {
    expect((await importOne(oldExport('6h'))).next).toBe(
      '2026-11-29T16:00:00.000Z'
    );
    expect((await importOne(oldExport('1d'))).next).toBe(
      '2026-11-29T22:00:00.000Z'
    );
    expect((await importOne(oldExport('1w'))).next).toBe(
      '2026-12-02T22:00:00.000Z'
    );
  });

  it('a dated yearly 01-01 still next fires on 01-01-2027 09:00', async () => {
    expect((await importOne(oldExport('1y'))).next).toBe(
      '2026-12-31T22:00:00.000Z'
    );
  });

  it('never syncs on import and arms the jobs', async () => {
    await importOne(oldExport('1d'));
    expect(scheduler.syncNowOnce).not.toHaveBeenCalled();
    expect(scheduler.reconcileJobs).toHaveBeenCalled();
  });
});
