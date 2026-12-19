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
      { key: '2', name: 'Kids', type: 'movie' },
      { key: '3', name: 'More', type: 'movie' },
    ],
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
  anchorAt: '2025-12-05T09:00',
};

import { toSpec } from '@server/lib/collections/schedule/syncSchedule';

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
  afterAll(() => {
    vi.useRealTimers();
    server?.close();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 29, 10, 0));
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
    expect((schedule() as { anchorAt: string }).anchorAt).toBe(
      '2028-02-29T09:00'
    );
  });

  it('switching to start-now anchors at now and syncs the collection once', async () => {
    const before = Date.now();
    const res = await put({
      customSyncSchedule: { ...stored, startNow: true },
    });
    expect(res.status).toBe(200);
    const s = schedule() as { anchorAt: string; firstSyncAt: string };
    expect(new Date(s.firstSyncAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(s.anchorAt).toBe('2026-11-29T10:00');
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
    expect((schedule() as { anchorAt: string }).anchorAt).toBe(
      '2026-11-29T10:00'
    );
    expect(scheduler.syncNowOnce).not.toHaveBeenCalled();
  });

  it('merges a partial schedule onto the stored one before validating', async () => {
    const res = await put({ customSyncSchedule: { enabled: false } });
    expect(res.status).toBe(200);
    expect(schedule()).toEqual({ ...stored, enabled: false });
  });

  it('rejects a changed invalid custom cron but saves an unchanged stored one', async () => {
    const custom = { enabled: true, scheduleType: 'custom' };
    settings.plex.collectionConfigs[0].customSyncSchedule = {
      ...custom,
      customCron: 'not a cron',
    };
    const bad = await put({
      customSyncSchedule: { ...custom, customCron: '61 * * * *' },
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe('Invalid sync schedule');
    expect(
      (await put({ template: 'Other', customSyncSchedule: { ...custom } }))
        .status
    ).toBe(200);
    const ok = await put({
      customSyncSchedule: { ...custom, customCron: '0 9 * * 0,7' },
    });
    expect(ok.status).toBe(200);
  });

  it('strips nextSyncAt from the body before persisting', async () => {
    expect((await put({ nextSyncAt: '2030-01-01T00:00:00Z' })).status).toBe(
      200
    );
    expect(settings.plex.collectionConfigs[0]).not.toHaveProperty('nextSyncAt');
  });

  it('saving a custom schedule with a blank cron leaves no executable schedule', async () => {
    settings.plex.collectionConfigs[0].customSyncSchedule = {
      enabled: true,
      scheduleType: 'preset',
      preset: '6h',
      intervalHours: 6,
      startNow: true,
      anchorAt: '2026-11-29T00:00:00.000Z',
    };
    const res = await put({
      customSyncSchedule: {
        enabled: true,
        scheduleType: 'custom',
        customCron: '',
        startNow: true,
      },
    });
    expect(res.status).toBe(200);
    expect(toSpec(schedule() as never)).toBeNull();
  });

  it('GET survives one malformed schedule and still reports the others', async () => {
    settings.plex.collectionConfigs.push({
      id: 'bad',
      name: 'Bad',
      type: 'trakt',
      libraryId: '1',
      customSyncSchedule: {
        enabled: true,
        scheduleType: 'custom',
        customCron: 123,
        startNow: true,
      },
    });
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    const body = (await res.json()).collectionConfigs as {
      id: string;
      nextSyncAt?: string;
    }[];
    expect(body.find((c) => c.id === 'c1')?.nextSyncAt).toBe(
      new Date(2026, 11, 4, 9, 0).toISOString()
    );
    expect(body.find((c) => c.id === 'bad')).not.toHaveProperty('nextSyncAt');
  });

  describe('linked collections', () => {
    const off = {
      enabled: false,
      scheduleType: 'preset',
      preset: '1d',
      startNow: true,
    };
    const member = (id: string, libraryId: string) => ({
      id,
      name: `Trending ${id}`,
      type: 'trakt',
      subtype: 'trending',
      libraryId,
      libraryName: `Lib ${libraryId}`,
      template: 'Trending',
      isLinked: true,
      linkId: 7,
      customSyncSchedule: { ...off },
    });

    beforeEach(() => {
      settings.plex.collectionConfigs = [member('c1', '1'), member('c2', '2')];
    });

    it('an invalid date leaves every config untouched and adds nothing', async () => {
      const before = JSON.parse(
        JSON.stringify(settings.plex.collectionConfigs)
      );
      const res = await put({
        libraryIds: ['1', '3'],
        customSyncSchedule: {
          enabled: true,
          scheduleType: 'preset',
          preset: '1w',
          startNow: false,
          startDate: '31-04',
          startTime: '09:00',
        },
      });
      expect(res.status).toBe(400);
      expect(settings.plex.collectionConfigs).toEqual(before);
      expect(settings.save).not.toHaveBeenCalled();
    });

    it('only the new member syncs when siblings already run the same schedule', async () => {
      const running = {
        enabled: true,
        scheduleType: 'preset',
        preset: '6h',
        startNow: true,
        firstSyncAt: '2026-11-01T00:00:00.000Z',
        anchorAt: '2026-11-01T00:00:00.000Z',
      };
      for (const c of settings.plex.collectionConfigs) {
        c.customSyncSchedule = { ...running };
      }
      const res = await put({
        libraryIds: ['1', '2', '3'],
        customSyncSchedule: { ...running, anchorAt: 'bogus' },
      });
      expect(res.status).toBe(200);
      const all = settings.plex.collectionConfigs as {
        id: string;
        libraryId: string;
        customSyncSchedule: { anchorAt: string };
      }[];
      expect(all.map((c) => c.customSyncSchedule.anchorAt)).toEqual(
        Array(3).fill('2026-11-01T00:00:00.000Z')
      );
      const added = all.find((c) => c.libraryId === '3') as (typeof all)[0];
      expect(scheduler.syncNowOnce.mock.calls.map((c) => c[0])).toEqual([
        added.id,
      ]);
    });

    it('moving to another library still validates the schedule', async () => {
      const res = await put({
        libraryIds: ['3'],
        customSyncSchedule: {
          enabled: true,
          scheduleType: 'preset',
          preset: '1w',
          startNow: false,
          startDate: '31-02',
          startTime: '09:00',
        },
      });
      expect(res.status).toBe(400);
    });

    it('a removed member with a broken disabled cron does not block the save', async () => {
      settings.plex.collectionConfigs = [
        { ...member('c1', '1'), customSyncSchedule: { ...off } },
        {
          ...member('c2', '2'),
          customSyncSchedule: {
            enabled: false,
            scheduleType: 'custom',
            customCron: 'not a cron',
          },
        },
      ];
      const res = await put({
        libraryIds: ['1'],
        customSyncSchedule: { enabled: true },
      });
      expect(res.status).toBe(200);
    });

    it('a new linked library gets its own anchor and an immediate sync', async () => {
      const res = await put({
        libraryIds: ['1', '2', '3'],
        customSyncSchedule: {
          enabled: true,
          scheduleType: 'preset',
          preset: '6h',
          startNow: true,
          anchorAt: 'bogus',
          firstSyncAt: '1999-01-01T00:00:00.000Z',
        },
      });
      expect(res.status).toBe(200);
      const all = settings.plex.collectionConfigs as {
        id: string;
        libraryId: string;
        customSyncSchedule: { anchorAt: string; firstSyncAt: string };
      }[];
      expect(all).toHaveLength(3);
      const added = all.find((c) => c.libraryId === '3') as (typeof all)[0];
      const expectedAnchor = new Date(2026, 10, 29, 10, 0).toISOString();
      for (const c of all) {
        expect(c.customSyncSchedule.anchorAt).toBe(expectedAnchor);
        expect(c.customSyncSchedule.firstSyncAt).toBe(expectedAnchor);
      }
      const called = scheduler.syncNowOnce.mock.calls.map((c) => c[0]).sort();
      expect(called).toEqual(all.map((c) => c.id).sort());
      expect(called).toContain(added.id);
    });
  });
});
