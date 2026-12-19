import { reconcileSchedule } from '@server/lib/collections/schedule/syncSchedule';
import type { CustomSyncSchedule } from '@server/lib/settings';
import schedule from 'node-schedule';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.TZ = process.env.SCHEDULE_TEST_TZ ?? 'Australia/Sydney';

const settings = vi.hoisted(() => ({
  plex: { collectionConfigs: [] as Record<string, unknown>[] },
  save: vi.fn(),
}));

vi.mock('@server/api/plexapi', () => ({ default: class {} }));
vi.mock('./CollectionSyncService', () => ({ collectionSyncService: {} }));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', async () => {
  const actual = await vi.importActual<object>('@server/lib/settings');
  return { ...actual, getSettings: () => settings };
});

import { IndividualCollectionScheduler as S } from './IndividualCollectionScheduler';

type Internals = {
  executeCollectionSync: (id: string) => Promise<void>;
  libraryQueues: Map<string, unknown>;
  apiQueues: Map<string, unknown>;
  initialized: boolean;
};
const internals = S as unknown as Internals;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const L = (y: number, m: number, d: number, h = 0, mi = 0) =>
  new Date(y, m - 1, d, h, mi);

const sched = (over: Partial<CustomSyncSchedule> = {}): CustomSyncSchedule => ({
  enabled: true,
  scheduleType: 'preset',
  preset: '1d',
  startNow: true,
  anchorAt: '2026-11-29T09:00',
  ...over,
});

const addConfig = (
  id: string,
  s: CustomSyncSchedule | Record<string, unknown>
) => {
  settings.plex.collectionConfigs.push({
    id,
    name: `Collection ${id}`,
    type: 'trakt',
    libraryId: '1',
    customSyncSchedule: s,
  });
};
const cfg = (id: string) =>
  settings.plex.collectionConfigs.find((c) => c.id === id) as {
    customSyncSchedule: CustomSyncSchedule;
  };

const edit = (id: string, merged: CustomSyncSchedule) => {
  const c = cfg(id);
  const { schedule: next } = reconcileSchedule(
    c.customSyncSchedule,
    merged,
    new Date(),
    id
  );
  c.customSyncSchedule = next;
  S.reconcileJobs();
};

describe('IndividualCollectionScheduler (fake clock)', () => {
  let started: string[];
  let gate: { promise: Promise<void>; resolve: () => void } | null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(L(2026, 11, 29, 10, 0));
    S.clearAllJobs();
    internals.libraryQueues = new Map();
    internals.apiQueues = new Map();
    internals.initialized = false;
    settings.plex.collectionConfigs = [];
    settings.save.mockClear();
    started = [];
    gate = null;
    vi.spyOn(internals, 'executeCollectionSync').mockImplementation(
      async (id: string) => {
        started.push(id);
        if (gate) await gate.promise;
        S.releaseApiAccess('trakt');
      }
    );
  });

  afterEach(() => {
    S.clearAllJobs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const hold = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    gate = { promise, resolve };
  };

  it('disabling mid-sync leaves zero jobs and no wake for 30 days', async () => {
    addConfig('c1', sched());
    S.reconcileJobs();
    hold();
    await vi.advanceTimersByTimeAsync(23 * HOUR);
    expect(started).toEqual(['c1']);
    expect(S.getJobsStatus()[0].due).toEqual(L(2026, 12, 1, 9, 0));

    edit('c1', { ...cfg('c1').customSyncSchedule, enabled: false });
    expect(S.getJobsStatus()).toEqual([]);
    (gate as NonNullable<typeof gate>).resolve();
    await vi.advanceTimersByTimeAsync(30 * DAY);

    expect(started).toEqual(['c1']);
    expect(S.getJobsStatus()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a 1d to 1w edit mid-sync makes the next due follow 1w', async () => {
    addConfig('c1', sched());
    S.reconcileJobs();
    hold();
    await vi.advanceTimersByTimeAsync(23 * HOUR);
    expect(started).toEqual(['c1']);

    edit('c1', { ...cfg('c1').customSyncSchedule, preset: '1w' });
    expect(S.getJobsStatus()[0].due).toEqual(L(2026, 12, 7, 9, 0));
    (gate as NonNullable<typeof gate>).resolve();

    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(started).toEqual(['c1']);
    expect(S.getJobsStatus()[0].due).toEqual(L(2026, 12, 7, 9, 0));

    gate = null;
    await vi.advanceTimersByTimeAsync(6 * DAY);
    expect(started).toEqual(['c1', 'c1']);
    expect(S.getJobsStatus()[0].due).toEqual(L(2026, 12, 14, 9, 0));
  });

  it('triple reconcile plus two syncNowOnce gives one job, one sync and one rerun', async () => {
    const created = reconcileSchedule(
      undefined,
      sched({ anchorAt: undefined }),
      new Date(),
      'c1'
    );
    expect(created.immediate).toBe(true);
    addConfig('c1', created.schedule);
    hold();

    S.reconcileJobs();
    S.reconcileJobs();
    S.reconcileJobs();
    const first = S.syncNowOnce('c1');
    const second = S.syncNowOnce('c1');
    await vi.advanceTimersByTimeAsync(10);

    expect(started).toEqual(['c1']);
    expect(S.getJobsStatus()).toHaveLength(1);
    (gate as NonNullable<typeof gate>).resolve();
    await vi.advanceTimersByTimeAsync(2000);
    await Promise.all([first, second]);
    expect(started).toEqual(['c1', 'c1']);
  });

  it('unchanged schedules keep their job across reconciles and restarts', () => {
    addConfig('c1', sched());
    S.reconcileJobs();
    const due = S.getJobsStatus()[0].due;
    const job = (S as unknown as { jobs: Map<string, unknown> }).jobs.get('c1');
    S.reconcileJobs();
    expect(
      (S as unknown as { jobs: Map<string, unknown> }).jobs.get('c1')
    ).toBe(job);

    S.clearAllJobs();
    S.reconcileJobs();
    expect(S.getJobsStatus()[0].due).toEqual(due);
  });

  it('500 legacy schedules: quiet for 4m59s, one save, nothing due before boot + 5 minutes', async () => {
    const boot = new Date(Date.UTC(2026, 10, 29, 0, 0, 30, 400));
    vi.setSystemTime(boot);
    const hours = [1 / 6, 6, 24, 168];
    for (let i = 0; i < 500; i++) {
      addConfig(`legacy-${i}`, { enabled: true, intervalHours: hours[i % 4] });
    }
    await S.initialize();
    await vi.advanceTimersByTimeAsync(4 * 60_000 + 59_000);

    expect(started).toEqual([]);
    expect(settings.save).toHaveBeenCalledTimes(1);
    const status = S.getJobsStatus();
    expect(status).toHaveLength(500);
    expect(
      settings.plex.collectionConfigs.every((c) =>
        Boolean((c.customSyncSchedule as CustomSyncSchedule).anchorAt)
      )
    ).toBe(true);
    const dues = status.map((j) => (j.due as Date).getTime());
    expect(Math.min(...dues)).toBeGreaterThanOrEqual(boot.getTime() + 300_000);
    expect(new Set(dues).size).toBeGreaterThan(300);
  });

  it('a 6m schedule fires once at its due time across hourly wakes', async () => {
    addConfig('c1', sched({ preset: '6m', anchorAt: '2026-11-29T09:00' }));
    const spy = vi.spyOn(globalThis, 'setTimeout');
    S.reconcileJobs();
    expect(S.getJobsStatus()[0].due).toEqual(L(2027, 5, 29, 9, 0));

    await vi.advanceTimersByTimeAsync(
      L(2027, 5, 29, 8, 59).getTime() - Date.now()
    );
    expect(started).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(started).toEqual(['c1']);
    expect(S.getJobsStatus()[0].due).toEqual(L(2027, 11, 29, 9, 0));

    const delays = spy.mock.calls.map((c) => Number(c[1] ?? 0));
    expect(Math.max(...delays)).toBeLessThanOrEqual(HOUR);
  });

  it('ensureAnchors keeps the phase of existing 6h schedules', () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 29, 12, 2)));
    addConfig('a', {
      enabled: true,
      scheduleType: 'preset',
      preset: '6h',
      startNow: true,
      firstSyncAt: '2026-08-10T12:28:34.706Z',
    });
    addConfig('b', {
      enabled: true,
      scheduleType: 'preset',
      preset: '6h',
      startNow: true,
      firstSyncAt: '2026-01-10T01:20:00.000Z',
      customCron: '',
      intervalHours: 6,
    });
    expect(S.ensureAnchors(new Date())).toBe(2);
    S.reconcileJobs();
    const due = Object.fromEntries(
      S.getJobsStatus().map((j) => [j.collectionId, j.due?.toISOString()])
    );
    expect(due).toEqual({
      a: '2026-11-29T12:28:34.706Z',
      b: '2026-11-29T13:20:00.000Z',
    });
  });

  it('ensureAnchors seeds a dated weekly schedule from the past occurrence', () => {
    addConfig('w', {
      enabled: true,
      scheduleType: 'preset',
      preset: '1w',
      startNow: false,
      startDate: '01-01',
      startTime: '09:00',
    });
    expect(S.ensureAnchors(new Date())).toBe(1);
    expect(cfg('w').customSyncSchedule.anchorAt).toBe('2026-01-01T09:00');
    S.reconcileJobs();
    expect(S.getJobsStatus()[0].due).toEqual(L(2026, 12, 3, 9, 0));
    expect(started).toEqual([]);
  });

  it('ensureAnchors turns legacy interval shapes into a preset with an anchor', () => {
    addConfig('l1', { enabled: true, intervalHours: 6, startNow: true });
    addConfig('l2', {
      enabled: true,
      scheduleType: 'custom',
      customCron: '',
      intervalHours: 24,
      startNow: true,
    });
    addConfig('l3', { enabled: true, intervalHours: 5.5, startNow: true });
    expect(S.ensureAnchors(new Date())).toBe(3);
    expect(cfg('l1').customSyncSchedule).toMatchObject({
      scheduleType: 'preset',
      preset: '6h',
    });
    expect(cfg('l2').customSyncSchedule).toMatchObject({
      scheduleType: 'preset',
      preset: '1d',
    });
    expect(cfg('l3').customSyncSchedule.scheduleType).toBeUndefined();
    S.reconcileJobs();
    expect(S.getJobsStatus()).toHaveLength(3);
  });

  it('initialize still arms jobs when saving the anchors throws', async () => {
    addConfig('c1', { enabled: true, intervalHours: 24, startNow: true });
    settings.save.mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    await S.initialize();
    expect(S.getJobsStatus().map((j) => j.collectionId)).toEqual(['c1']);
  });

  it('one malformed schedule does not stop the others from arming', () => {
    addConfig('bad', {
      enabled: true,
      scheduleType: 'custom',
      customCron: 123,
      startNow: true,
    });
    addConfig('good', sched());
    expect(() => S.ensureAnchors(new Date())).not.toThrow();
    S.reconcileJobs();
    expect(S.getJobsStatus().map((j) => j.collectionId)).toEqual(['good']);
  });

  it('a custom schedule with a blank cron arms no job, even with intervalHours', () => {
    addConfig('c1', {
      enabled: true,
      scheduleType: 'custom',
      customCron: '',
      intervalHours: 6,
      startNow: true,
      anchorAt: '2026-11-29T00:00:00.000Z',
    });
    S.reconcileJobs();
    expect(S.getJobsStatus()).toEqual([]);
  });

  it('upgrade still canonicalises a legacy custom-with-blank-cron 6h to the 6h preset', () => {
    addConfig('c1', {
      enabled: true,
      scheduleType: 'custom',
      customCron: '',
      intervalHours: 6,
      startNow: true,
    });
    expect(S.ensureAnchors(new Date())).toBe(1);
    expect(cfg('c1').customSyncSchedule).toMatchObject({
      scheduleType: 'preset',
      preset: '6h',
    });
    S.reconcileJobs();
    expect(S.getJobsStatus()).toHaveLength(1);
  });

  it('custom cron is passed to node-schedule unchanged', () => {
    const spy = vi.spyOn(schedule, 'scheduleJob');
    addConfig(
      'c1',
      sched({ scheduleType: 'custom', customCron: '0 9 * * MON', preset: '' })
    );
    S.reconcileJobs();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('0 9 * * MON');
    expect(S.getJobsStatus()[0].customCron).toBe('0 9 * * MON');
  });

  it('removing a config cancels its job on reconcile', () => {
    addConfig('c1', sched());
    addConfig('c2', sched());
    S.reconcileJobs();
    expect(
      S.getJobsStatus()
        .map((j) => j.collectionId)
        .sort()
    ).toEqual(['c1', 'c2']);
    settings.plex.collectionConfigs = settings.plex.collectionConfigs.filter(
      (c) => c.id !== 'c1'
    );
    S.reconcileJobs();
    expect(S.getJobsStatus().map((j) => j.collectionId)).toEqual(['c2']);
  });
});
