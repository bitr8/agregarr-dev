import type { CustomSyncSchedule } from '@server/lib/settings';
import { SYNC_SCHEDULE_PRESETS } from '@server/lib/settings';
import schedule from 'node-schedule';
import { describe, expect, it } from 'vitest';
import {
  canonicaliseLegacy,
  isRealDayMonth,
  nextRunAfter,
  parseTime,
  reconcileSchedule,
  resolveDateAnchor,
  spreadAnchor,
  toCivil,
  toSpec,
  validateScheduleInput,
  type ScheduleSpec,
} from './syncSchedule';

process.env.TZ = process.env.SCHEDULE_TEST_TZ ?? 'Australia/Sydney';

const L = (y: number, m: number, d: number, h = 0, mi = 0) =>
  new Date(y, m - 1, d, h, mi);
const dayNum = (d: Date) =>
  Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;

const sched = (over: Partial<CustomSyncSchedule> = {}): CustomSyncSchedule => ({
  enabled: true,
  scheduleType: 'preset',
  preset: '1d',
  startNow: true,
  ...over,
});

const run = (
  spec: ScheduleSpec,
  anchor: string,
  from: Date,
  n: number
): Date[] => {
  const out: Date[] = [];
  let t = from;
  for (let i = 0; i < n; i++) {
    const r = nextRunAfter(spec, anchor, t) as Date;
    out.push(r);
    t = r;
  }
  return out;
};

describe('timezone sentinel', () => {
  it('runs in a DST-observing zone (spring-forward gap maps to 03:30)', () => {
    expect(new Date(2026, 9, 4, 2, 30).getHours()).toBe(3);
  });
});

describe('toSpec', () => {
  it('maps all 17 presets', () => {
    expect(SYNC_SCHEDULE_PRESETS).toHaveLength(17);
    const expected: Record<string, ScheduleSpec> = {
      '10m': { kind: 'ms', everyMs: 600_000 },
      '15m': { kind: 'ms', everyMs: 900_000 },
      '30m': { kind: 'ms', everyMs: 1_800_000 },
      '1h': { kind: 'ms', everyMs: 3_600_000 },
      '2h': { kind: 'ms', everyMs: 7_200_000 },
      '3h': { kind: 'ms', everyMs: 10_800_000 },
      '6h': { kind: 'ms', everyMs: 21_600_000 },
      '12h': { kind: 'ms', everyMs: 43_200_000 },
      '1d': { kind: 'days', step: 1 },
      '2d': { kind: 'days', step: 2 },
      '3d': { kind: 'days', step: 3 },
      '1w': { kind: 'days', step: 7 },
      '2w': { kind: 'days', step: 14 },
      '1m': { kind: 'months', step: 1 },
      '3m': { kind: 'months', step: 3 },
      '6m': { kind: 'months', step: 6 },
      '1y': { kind: 'months', step: 12 },
    };
    for (const p of SYNC_SCHEDULE_PRESETS) {
      expect(toSpec(sched({ preset: p.key }))).toEqual(expected[p.key]);
    }
  });

  it('maps legacy intervalHours to the matching preset, else ms', () => {
    const legacy = (h: number) =>
      toSpec({ enabled: true, intervalHours: h } as CustomSyncSchedule);
    expect(legacy(24)).toEqual({ kind: 'days', step: 1 });
    expect(legacy(168)).toEqual({ kind: 'days', step: 7 });
    expect(legacy(720)).toEqual({ kind: 'months', step: 1 });
    expect(legacy(5.5)).toEqual({ kind: 'ms', everyMs: 19_800_000 });
  });

  it('passes custom cron through unchanged and ignores disabled', () => {
    expect(
      toSpec(sched({ scheduleType: 'custom', customCron: '0 9 * * MON' }))
    ).toEqual({ kind: 'cron', expr: '0 9 * * MON' });
    expect(toSpec(sched({ enabled: false }))).toBeNull();
    expect(toSpec(sched({ scheduleType: 'custom' }))).toBeNull();
  });
});

describe('date validation', () => {
  it('accepts real days and 29-02, rejects 31-04 and 30-02', () => {
    expect(isRealDayMonth('29-02')).toBe(true);
    expect(isRealDayMonth('31-01')).toBe(true);
    expect(isRealDayMonth('31-04')).toBe(false);
    expect(isRealDayMonth('30-02')).toBe(false);
    expect(isRealDayMonth('')).toBe(false);
    expect(isRealDayMonth(undefined)).toBe(false);
    expect(parseTime('09:00')).toEqual({ h: 9, mi: 0 });
    expect(parseTime('24:00')).toBeNull();
    expect(parseTime('')).toBeNull();
  });

  it('validateScheduleInput only flags enabled preset date mode', () => {
    expect(
      validateScheduleInput(
        sched({ startNow: false, startDate: '31-04', startTime: '09:00' })
      )
    ).toMatch(/date/);
    expect(
      validateScheduleInput(
        sched({ startNow: false, startDate: '01-01', startTime: '' })
      )
    ).toMatch(/time/);
    expect(
      validateScheduleInput(
        sched({ startNow: false, startDate: '29-02', startTime: '09:00' })
      )
    ).toBeNull();
    expect(validateScheduleInput(sched({ startDate: '31-04' }))).toBeNull();
    expect(
      validateScheduleInput(sched({ enabled: false, startNow: false }))
    ).toBeNull();
  });
});

describe('resolveDateAnchor (always future)', () => {
  const now = L(2026, 11, 29, 10, 0);
  it('01-01 typed in November is next January', () => {
    expect(resolveDateAnchor('01-01', '09:00', now)).toBe('2027-01-01T09:00');
  });
  it('today with an earlier time goes to next year, later time stays today', () => {
    expect(resolveDateAnchor('29-11', '09:00', now)).toBe('2027-11-29T09:00');
    expect(resolveDateAnchor('29-11', '11:00', now)).toBe('2026-11-29T11:00');
  });
  it('exactly now counts as at-or-after', () => {
    expect(resolveDateAnchor('29-11', '10:00', now)).toBe('2026-11-29T10:00');
  });
  it('29-02 waits for the next leap year', () => {
    expect(resolveDateAnchor('29-02', '09:00', now)).toBe('2028-02-29T09:00');
    expect(resolveDateAnchor('29-02', '09:00', L(2028, 3, 1))).toBe(
      '2032-02-29T09:00'
    );
  });
});

describe('nextRunAfter', () => {
  const before = (anchor: string) =>
    new Date(new Date(anchor + ':00').getTime() - 1);

  it.each([
    ['2d', { kind: 'days', step: 2 }, '2026-12-29T09:00'],
    ['3d', { kind: 'days', step: 3 }, '2026-12-28T09:00'],
    ['2w', { kind: 'days', step: 14 }, '2026-12-17T09:00'],
  ] as [string, ScheduleSpec & { kind: 'days' }, string][])(
    '%s runs exactly every N days over a year rollover',
    (_n, spec, anchor) => {
      const a = L(
        +anchor.slice(0, 4),
        +anchor.slice(5, 7),
        +anchor.slice(8, 10)
      );
      const runs = run(spec, anchor, before(anchor), 10);
      runs.forEach((r, k) => {
        expect(dayNum(r)).toBe(dayNum(a) + k * spec.step);
        expect([r.getHours(), r.getMinutes()]).toEqual([9, 0]);
      });
      expect(runs[0].getFullYear()).toBe(2026);
      expect(runs[9].getFullYear()).toBe(2027);
    }
  );

  it('2d literal sequence', () => {
    const days = run(
      { kind: 'days', step: 2 },
      '2026-12-29T09:00',
      L(2026, 12, 1),
      5
    ).map((d) => toCivil(d).slice(0, 10));
    expect(days).toEqual([
      '2026-12-29',
      '2026-12-31',
      '2027-01-02',
      '2027-01-04',
      '2027-01-06',
    ]);
  });

  it('1w from a Thursday stays on Thursday', () => {
    const runs = run(
      { kind: 'days', step: 7 },
      '2026-12-03T09:00',
      L(2026, 12, 1),
      8
    );
    expect(runs.map((r) => r.getDay())).toEqual(Array(8).fill(4));
  });

  it('1m from the 31st clamps to short months and returns to the 31st', () => {
    const runs = run(
      { kind: 'months', step: 1 },
      '2026-01-31T09:00',
      L(2026, 1, 1),
      12
    );
    expect(runs.map((r) => r.getDate())).toEqual([
      31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
    ]);
    expect(runs.map((r) => r.getMonth())).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ]);
  });

  it('3m and 6m land on calendar months', () => {
    const q = run(
      { kind: 'months', step: 3 },
      '2026-11-30T09:00',
      L(2026, 1, 1),
      4
    );
    expect(q.map((r) => toCivil(r).slice(0, 10))).toEqual([
      '2026-11-30',
      '2027-02-28',
      '2027-05-30',
      '2027-08-30',
    ]);
    const h = run(
      { kind: 'months', step: 6 },
      '2026-08-31T09:00',
      L(2026, 1, 1),
      3
    );
    expect(h.map((r) => toCivil(r).slice(0, 10))).toEqual([
      '2026-08-31',
      '2027-02-28',
      '2027-08-31',
    ]);
  });

  it('1y from 29-02 uses 28-02 in non-leap years and returns on leap years', () => {
    const runs = run(
      { kind: 'months', step: 12 },
      '2028-02-29T09:00',
      L(2028, 1, 1),
      8
    );
    expect(runs.map((r) => toCivil(r).slice(0, 10))).toEqual([
      '2028-02-29',
      '2029-02-28',
      '2030-02-28',
      '2031-02-28',
      '2032-02-29',
      '2033-02-28',
      '2034-02-28',
      '2035-02-28',
    ]);
  });

  it('1d 09:00 keeps wall-clock time across both DST transitions', () => {
    const spec: ScheduleSpec = { kind: 'days', step: 1 };
    const runs = run(spec, '2026-03-01T09:00', L(2026, 2, 1), 260);
    expect(runs.every((r) => r.getHours() === 9 && r.getMinutes() === 0)).toBe(
      true
    );
    const at = (day: string) =>
      (runs.find((r) => toCivil(r).startsWith(day)) as Date).getTime();
    const gap = (a: string, b: string) => (at(b) - at(a)) / 3_600_000;
    expect(gap('2026-04-04', '2026-04-05')).toBe(25);
    expect(gap('2026-10-03', '2026-10-04')).toBe(23);
  });

  it('1d 02:30 runs at 03:30 on spring-forward day, then back to 02:30', () => {
    const spec: ScheduleSpec = { kind: 'days', step: 1 };
    const a = '2026-09-01T02:30';
    const d1 = nextRunAfter(spec, a, L(2026, 10, 3, 3, 0)) as Date;
    expect([d1.getDate(), d1.getHours(), d1.getMinutes()]).toEqual([4, 3, 30]);
    const d2 = nextRunAfter(spec, a, d1) as Date;
    expect([d2.getDate(), d2.getHours(), d2.getMinutes()]).toEqual([5, 2, 30]);
  });

  it('is strictly after t, including when t equals an occurrence', () => {
    const spec: ScheduleSpec = { kind: 'days', step: 2 };
    const occ = L(2026, 12, 31, 9, 0);
    expect(nextRunAfter(spec, '2026-12-29T09:00', occ)).toEqual(
      L(2027, 1, 2, 9, 0)
    );
    const ms: ScheduleSpec = { kind: 'ms', everyMs: 3_600_000 };
    expect(
      nextRunAfter(ms, '2026-12-29T09:00', L(2026, 12, 29, 10, 0))
    ).toEqual(L(2026, 12, 29, 11, 0));
  });

  it('a future anchor is a lower bound', () => {
    const anchor = '2027-06-01T09:00';
    for (const spec of [
      { kind: 'ms', everyMs: 600_000 },
      { kind: 'days', step: 1 },
      { kind: 'months', step: 1 },
    ] as ScheduleSpec[]) {
      expect(nextRunAfter(spec, anchor, L(2026, 11, 29))).toEqual(
        L(2027, 6, 1, 9, 0)
      );
    }
  });

  it('ms cycles are counted from the anchor, not from now', () => {
    const spec: ScheduleSpec = { kind: 'ms', everyMs: 6 * 3_600_000 };
    expect(
      nextRunAfter(spec, '2026-11-01T03:10', L(2026, 11, 29, 10, 0))
    ).toEqual(L(2026, 11, 29, 15, 10));
  });

  it('jumps directly for very old anchors', () => {
    const r = nextRunAfter(
      { kind: 'days', step: 1 },
      '2000-01-01T09:00',
      L(2026, 11, 29, 10, 0)
    );
    expect(r).toEqual(L(2026, 11, 30, 9, 0));
  });

  it('cron has no next run here', () => {
    expect(
      nextRunAfter(
        { kind: 'cron', expr: '* * * * *' },
        '2026-01-01T00:00',
        new Date()
      )
    ).toBeNull();
  });
});

describe('reconcileSchedule', () => {
  const now = L(2026, 11, 29, 10, 0);
  const nowCivil = '2026-11-29T10:00';
  const dated = (over: Partial<CustomSyncSchedule> = {}) =>
    sched({ startNow: false, startDate: '01-01', startTime: '09:00', ...over });

  it('identical schedules are untouched (startNow and date mode)', () => {
    const a = sched({
      anchorAt: '2026-11-01T03:00',
      firstSyncAt: '2026-11-01T03:00:00.000Z',
    });
    expect(reconcileSchedule(a, { ...a }, now)).toEqual({
      schedule: a,
      immediate: false,
    });
    const b = dated({ anchorAt: '2027-01-01T09:00' });
    expect(reconcileSchedule(b, { ...b }, now)).toEqual({
      schedule: b,
      immediate: false,
    });
  });

  it('create with start-now anchors at now and runs immediately', () => {
    const r = reconcileSchedule(undefined, sched(), now);
    expect(r.schedule.anchorAt).toBe(nowCivil);
    expect(r.schedule.firstSyncAt).toBe(now.toISOString());
    expect(r.immediate).toBe(true);
  });

  it('create in date mode resolves a future anchor, no immediate', () => {
    const r = reconcileSchedule(undefined, dated(), now);
    expect(r.schedule.anchorAt).toBe('2027-01-01T09:00');
    expect(r.immediate).toBe(false);
  });

  it('preset change in start-now mode restarts the cycle from now without an immediate sync', () => {
    const prev = sched({ preset: '1d', anchorAt: '2026-11-01T03:00' });
    const r = reconcileSchedule(prev, sched({ preset: '1w' }), now);
    expect(r.schedule.anchorAt).toBe(nowCivil);
    expect(r.immediate).toBe(false);
  });

  it('preset change in date mode keeps the anchor', () => {
    const prev = dated({ preset: '1d', anchorAt: '2027-01-01T09:00' });
    const r = reconcileSchedule(prev, dated({ preset: '1w' }), now);
    expect(r.schedule.anchorAt).toBe('2027-01-01T09:00');
    expect(r.immediate).toBe(false);
  });

  it('start-now false to true restarts and syncs immediately', () => {
    const prev = dated({ anchorAt: '2027-01-01T09:00' });
    const r = reconcileSchedule(prev, sched(), now);
    expect(r.schedule.anchorAt).toBe(nowCivil);
    expect(r.immediate).toBe(true);
  });

  it('start-now true to false resolves the typed date, no immediate', () => {
    const prev = sched({ anchorAt: '2026-11-01T03:00' });
    const r = reconcileSchedule(prev, dated({ startDate: '05-12' }), now);
    expect(r.schedule.anchorAt).toBe('2026-12-05T09:00');
    expect(r.immediate).toBe(false);
  });

  it('date and time edits re-resolve the anchor', () => {
    const prev = dated({ anchorAt: '2027-01-01T09:00' });
    expect(
      reconcileSchedule(prev, dated({ startDate: '15-03' }), now).schedule
        .anchorAt
    ).toBe('2027-03-15T09:00');
    expect(
      reconcileSchedule(prev, dated({ startTime: '21:30' }), now).schedule
        .anchorAt
    ).toBe('2027-01-01T21:30');
  });

  it('disable keeps the anchor; re-enable start-now restarts, re-enable dated keeps it', () => {
    const on = sched({ anchorAt: '2026-11-01T03:00' });
    const off = reconcileSchedule(on, { ...on, enabled: false }, now);
    expect(off).toEqual({
      schedule: { ...on, enabled: false },
      immediate: false,
    });
    const back = reconcileSchedule(off.schedule, sched(), now);
    expect(back.schedule.anchorAt).toBe(nowCivil);
    expect(back.immediate).toBe(true);

    const d = dated({ anchorAt: '2027-01-01T09:00' });
    const dOff = reconcileSchedule(d, { ...d, enabled: false }, now).schedule;
    const dBack = reconcileSchedule(dOff, dated(), now);
    expect(dBack.schedule.anchorAt).toBe('2027-01-01T09:00');
    expect(dBack.immediate).toBe(false);
  });

  it('visible date wins over a stale firstSyncAt', () => {
    const r = reconcileSchedule(
      undefined,
      dated({ startDate: '05-12', firstSyncAt: '2026-02-02T02:00:00.000Z' }),
      now
    );
    expect(r.schedule.anchorAt).toBe('2026-12-05T09:00');
  });

  it('blank date mode becomes start-now, seeded from firstSyncAt', () => {
    const first = L(2026, 10, 1, 7, 15);
    const r = reconcileSchedule(
      undefined,
      sched({
        startNow: false,
        startDate: '',
        startTime: '',
        firstSyncAt: first.toISOString(),
      }),
      now,
      'c1'
    );
    expect(r.schedule.startNow).toBe(true);
    expect(r.schedule.anchorAt).toBe('2026-10-01T07:15');
    expect(r.immediate).toBe(false);
  });

  it('legacy 31-04 is treated as invalid and repaired without a herd', () => {
    const r = reconcileSchedule(
      undefined,
      sched({ startNow: false, startDate: '31-04', startTime: '09:00' }),
      now,
      'c1'
    );
    expect(r.schedule.startNow).toBe(true);
    expect(r.immediate).toBe(false);
    expect(r.schedule.anchorAt).toBe(
      spreadAnchor({ kind: 'days', step: 1 }, 'c1', now)
    );
  });

  it('legacy intervalHours-only keeps the phase of firstSyncAt', () => {
    const first = L(2026, 11, 20, 4, 5);
    const legacy = {
      enabled: true,
      intervalHours: 6,
      firstSyncAt: first.toISOString(),
    } as CustomSyncSchedule;
    const r = reconcileSchedule(legacy, legacy, now, 'c1');
    expect(r.schedule.anchorAt).toBe(first.toISOString());
    expect(r.immediate).toBe(false);
  });

  it('start-now with no anchor and no firstSyncAt is spread, never immediate', () => {
    const s = sched();
    const r = reconcileSchedule(s, s, now, 'abc');
    expect(r.schedule.anchorAt).toBe(
      spreadAnchor({ kind: 'days', step: 1 }, 'abc', now)
    );
    expect(r.immediate).toBe(false);
  });

  it('custom cron keeps any anchor and never goes immediate', () => {
    const prev = sched({ anchorAt: '2026-11-01T03:00' });
    const cron = sched({
      scheduleType: 'custom',
      customCron: '0 9 * * MON',
      preset: '',
    });
    const r = reconcileSchedule(prev, cron, now);
    expect(r.schedule).toEqual({ ...cron, anchorAt: '2026-11-01T03:00' });
    expect(r.immediate).toBe(false);
  });
});

describe('upgrade seeding of dated schedules (past mode)', () => {
  const t = L(2026, 11, 29, 10, 0);
  const seeded = (over: Partial<CustomSyncSchedule>) => {
    const s = sched({
      startNow: false,
      startDate: '01-01',
      startTime: '09:00',
      anchorAt: undefined,
      ...over,
    });
    const r = reconcileSchedule(s, s, t, 'c1', 'past');
    expect(r.immediate).toBe(false);
    return r.schedule;
  };
  const next = (s: CustomSyncSchedule) =>
    toCivil(
      nextRunAfter(toSpec(s) as ScheduleSpec, s.anchorAt as string, t) as Date
    );

  it('resolves to the most recent occurrence at or before now', () => {
    expect(resolveDateAnchor('01-01', '09:00', t, 'past')).toBe(
      '2026-01-01T09:00'
    );
    expect(resolveDateAnchor('29-11', '10:00', t, 'past')).toBe(
      '2026-11-29T10:00'
    );
    expect(resolveDateAnchor('29-11', '11:00', t, 'past')).toBe(
      '2025-11-29T11:00'
    );
    expect(resolveDateAnchor('29-02', '09:00', t, 'past')).toBe(
      '2024-02-29T09:00'
    );
  });

  it('weekly 01-01 keeps cycling on its weekday (Thursday)', () => {
    expect(next(seeded({ preset: '1w' }))).toBe('2026-12-03T09:00');
  });

  it('yearly 01-01 next fires 01-01-2027', () => {
    expect(next(seeded({ preset: '1y' }))).toBe('2027-01-01T09:00');
  });

  it('monthly 31-01 next fires on the last day of November', () => {
    expect(next(seeded({ preset: '1m', startDate: '31-01' }))).toBe(
      '2026-11-30T09:00'
    );
  });

  it('a save keeps an existing anchor when the visible date is unchanged', () => {
    const prev = sched({
      preset: '1w',
      startNow: false,
      startDate: '01-01',
      startTime: '09:00',
      anchorAt: '2026-01-01T09:00',
    });
    const r = reconcileSchedule(
      prev,
      { ...prev, anchorAt: undefined },
      t,
      'c1'
    );
    expect(r.schedule.anchorAt).toBe('2026-01-01T09:00');
  });
});

describe('existing 6h start-now schedules keep their phase', () => {
  const t = new Date(Date.UTC(2026, 10, 29, 12, 2));
  const fixtureA = {
    enabled: true,
    scheduleType: 'preset',
    preset: '6h',
    startNow: true,
    firstSyncAt: '2026-08-10T12:28:34.706Z',
  } as CustomSyncSchedule;
  const fixtureB = {
    enabled: true,
    scheduleType: 'preset',
    preset: '6h',
    startNow: true,
    firstSyncAt: '2026-01-10T01:20:00.000Z',
    customCron: '',
    intervalHours: 6,
  } as CustomSyncSchedule;

  const nextOf = (s: CustomSyncSchedule, after: Date) => {
    const { schedule, immediate } = reconcileSchedule(s, s, after, 'live');
    expect(immediate).toBe(false);
    const spec = toSpec(schedule) as ScheduleSpec;
    expect(spec.kind).toBe('ms');
    return nextRunAfter(spec, schedule.anchorAt as string, after) as Date;
  };

  it('A: keeps the exact :28:34.706 instant, from either side of :28:34', () => {
    const spec = toSpec(fixtureA) as ScheduleSpec;
    const { schedule } = reconcileSchedule(fixtureA, fixtureA, t, 'live');
    expect(schedule.anchorAt).toBe('2026-08-10T12:28:34.706Z');
    const from = (iso: string) =>
      (
        nextRunAfter(spec, schedule.anchorAt as string, new Date(iso)) as Date
      ).toISOString();
    expect(from('2026-11-29T12:02:00Z')).toBe('2026-11-29T12:28:34.706Z');
    expect(from('2026-11-29T12:28:10Z')).toBe('2026-11-29T12:28:34.706Z');
    expect(from('2026-11-29T12:28:35Z')).toBe('2026-11-29T18:28:34.706Z');
  });

  it('keeps the second occurrence of the ambiguous autumn hour', () => {
    const s = {
      enabled: true,
      scheduleType: 'preset',
      preset: '6h',
      startNow: true,
      firstSyncAt: '2026-04-04T16:30:00Z',
    } as CustomSyncSchedule;
    const t0 = new Date('2026-04-04T17:00:00Z');
    const { schedule } = reconcileSchedule(s, s, t0, 'live');
    expect(
      (
        nextRunAfter(
          toSpec(s) as ScheduleSpec,
          schedule.anchorAt as string,
          t0
        ) as Date
      ).toISOString()
    ).toBe('2026-04-04T22:30:00.000Z');
  });

  it('B: empty customCron is a preset; next run is 13:20 UTC', () => {
    expect(toSpec(fixtureB)).toEqual({ kind: 'ms', everyMs: 21_600_000 });
    expect(nextOf(fixtureB, t).toISOString()).toBe('2026-11-29T13:20:00.000Z');
  });
});

describe('spreadAnchor', () => {
  const now = L(2026, 11, 29, 10, 0);
  const minutesFromNow = (a: string) => {
    if (a.endsWith('Z'))
      return (new Date(a).getTime() - now.getTime()) / 60_000;
    const [d, t] = a.split('T');
    const [y, m, dd] = d.split('-').map(Number);
    const [h, mi] = t.split(':').map(Number);
    return (new Date(y, m - 1, dd, h, mi).getTime() - now.getTime()) / 60_000;
  };

  it('is deterministic and lands 5 minutes to 24 hours ahead', () => {
    const day: ScheduleSpec = { kind: 'days', step: 7 };
    const hits = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const a = spreadAnchor(day, `id-${i}`, now);
      expect(a).toBe(spreadAnchor(day, `id-${i}`, now));
      expect(minutesFromNow(a)).toBeGreaterThanOrEqual(5);
      expect(minutesFromNow(a)).toBeLessThan(5 + 24 * 60);
      hits.add(a);
    }
    expect(hits.size).toBeGreaterThan(300);
  });

  it('is bounded by a short interval', () => {
    const six: ScheduleSpec = { kind: 'ms', everyMs: 6 * 3_600_000 };
    for (let i = 0; i < 100; i++) {
      const m = minutesFromNow(spreadAnchor(six, `id-${i}`, now));
      expect(m).toBeGreaterThanOrEqual(5);
      expect(m).toBeLessThan(5 + 360);
    }
  });
});

describe('spread quiet period', () => {
  const ten: ScheduleSpec = { kind: 'ms', everyMs: 600_000 };
  const day: ScheduleSpec = { kind: 'days', step: 1 };

  it('first run is at least 5 minutes after a mid-minute boot, for every id', () => {
    const boot = new Date(Date.UTC(2026, 10, 29, 0, 0, 59, 500));
    for (const spec of [ten, day]) {
      for (let i = 0; i < 200; i++) {
        const a = spreadAnchor(spec, `legacy-${i}`, boot);
        const due = nextRunAfter(spec, a, boot) as Date;
        expect(due.getTime()).toBeGreaterThanOrEqual(boot.getTime() + 300_000);
      }
    }
  });

  it('holds across the autumn ambiguous hour', () => {
    const boot = new Date('2026-04-04T15:55:00Z');
    for (let i = 0; i < 200; i++) {
      const a = spreadAnchor(ten, `legacy-${i}`, boot);
      const due = nextRunAfter(ten, a, boot) as Date;
      expect(due.getTime()).toBeGreaterThanOrEqual(boot.getTime() + 300_000);
    }
  });
});

describe('reconcileSchedule mode changes and repairs', () => {
  const now = L(2026, 11, 29, 10, 0);

  it('start-now to a dated schedule resolves a new future anchor', () => {
    const prev = sched({ preset: '1d', anchorAt: '2026-11-28T09:00' });
    const r = reconcileSchedule(
      prev,
      sched({ startNow: false, startDate: '28-11', startTime: '09:00' }),
      now
    );
    expect(r.schedule.anchorAt).toBe('2027-11-28T09:00');
    expect(r.immediate).toBe(false);
  });

  it('a dated schedule with a changed time does not keep the old anchor', () => {
    const prev = sched({
      startNow: false,
      startDate: '05-12',
      startTime: '09:00',
      anchorAt: '2026-12-05T09:00',
    });
    const r = reconcileSchedule(prev, { ...prev, startTime: '10:00' }, now);
    expect(r.schedule.anchorAt).toBe('2026-12-05T10:00');
  });

  it('blank date repair removes the blank date and time fields', () => {
    const r = reconcileSchedule(
      undefined,
      sched({ startNow: false, startDate: '', startTime: '' }),
      now,
      'c1'
    );
    expect(r.schedule).not.toHaveProperty('startDate');
    expect(r.schedule).not.toHaveProperty('startTime');
    expect(r.schedule.startNow).toBe(true);
  });

  it('start-now anchors an elapsed-time schedule at the exact instant', () => {
    const exact = new Date(Date.UTC(2026, 10, 29, 0, 0, 7, 321));
    const r = reconcileSchedule(undefined, sched({ preset: '6h' }), exact);
    expect(r.schedule.anchorAt).toBe('2026-11-29T00:00:07.321Z');
  });
});

describe('legacy shapes', () => {
  it('custom type with a blank or non-string cron has no spec, even with intervalHours', () => {
    const s = {
      enabled: true,
      scheduleType: 'custom',
      customCron: '  ',
      intervalHours: 6,
      startNow: true,
    } as CustomSyncSchedule;
    expect(toSpec(s)).toBeNull();
    expect(toSpec({ ...s, customCron: 123 as unknown as string })).toBeNull();
    expect(
      toSpec({
        ...s,
        scheduleType: 'preset',
        customCron: 123 as unknown as string,
      })
    ).toEqual({ kind: 'ms', everyMs: 21_600_000 });
  });

  it('canonicaliseLegacy maps preset-equal intervals and leaves others', () => {
    const base = { enabled: true, startNow: true } as CustomSyncSchedule;
    expect(canonicaliseLegacy({ ...base, intervalHours: 6 })).toMatchObject({
      scheduleType: 'preset',
      preset: '6h',
      intervalHours: 6,
    });
    expect(
      canonicaliseLegacy({
        ...base,
        scheduleType: 'custom',
        customCron: '',
        intervalHours: 24,
      })
    ).toMatchObject({ scheduleType: 'preset', preset: '1d' });
    const odd = { ...base, intervalHours: 5.5 };
    expect(canonicaliseLegacy(odd)).toBe(odd);
    expect(
      canonicaliseLegacy({ ...odd, scheduleType: 'custom', customCron: '' })
    ).toMatchObject({ scheduleType: 'preset' });
  });
});

describe('past-mode date repair (upgrade and import)', () => {
  const t = L(2026, 11, 29, 10, 0);

  it('an impossible day keeps its clock time, clamped to the month length', () => {
    const s = sched({
      preset: '1d',
      startNow: false,
      startDate: '31-04',
      startTime: '07:30',
      anchorAt: undefined,
    });
    const r = reconcileSchedule(s, s, t, 'c1', 'past');
    expect(r.schedule.startNow).toBe(false);
    expect(r.schedule.anchorAt).toBe('2026-04-30T07:30');
    expect(
      toCivil(
        nextRunAfter(
          { kind: 'days', step: 1 },
          r.schedule.anchorAt as string,
          t
        ) as Date
      )
    ).toBe('2026-11-30T07:30');
    const again = reconcileSchedule(r.schedule, r.schedule, t, 'c1', 'past');
    expect(again.schedule.anchorAt).toBe('2026-04-30T07:30');
  });

  it('a blank time still repairs to start-now', () => {
    const s = sched({
      startNow: false,
      startDate: '31-04',
      startTime: '',
      anchorAt: undefined,
    });
    expect(reconcileSchedule(s, s, t, 'c1', 'past').schedule.startNow).toBe(
      true
    );
  });

  it('a save still rejects or repairs the impossible day instead of clamping', () => {
    const s = sched({
      startNow: false,
      startDate: '31-04',
      startTime: '07:30',
      anchorAt: undefined,
    });
    expect(reconcileSchedule(undefined, s, t, 'c1').schedule.startNow).toBe(
      true
    );
  });
  it('validateScheduleInput leaves no node-schedule job behind', () => {
    const before = Object.keys(schedule.scheduledJobs).length;
    for (const expr of ['not a cron', '61 * * * *', '*/15 * * * *']) {
      validateScheduleInput(
        sched({ scheduleType: 'custom', customCron: expr })
      );
    }
    expect(Object.keys(schedule.scheduledJobs).length).toBe(before);
  });
  it('validateScheduleInput checks a changed custom cron with node-schedule', () => {
    const custom = (customCron: string) =>
      sched({ scheduleType: 'custom', customCron });
    for (const ok of [
      '0 9 * * 0,7',
      '1-5,3 * * * *',
      '*/15 * * * *',
      '*/10 * * * * *',
    ]) {
      expect(validateScheduleInput(custom(ok))).toBeNull();
    }
    for (const bad of ['not a cron', '61 * * * *', '0 9 * * 8']) {
      expect(validateScheduleInput(custom(bad))).toMatch(/cron/i);
    }
    expect(validateScheduleInput(custom(''))).toBeNull();
    expect(
      validateScheduleInput({ ...custom('not a cron'), enabled: false })
    ).toBeNull();
    expect(
      validateScheduleInput(custom('not a cron'), custom('not a cron'))
    ).toBeNull();
    expect(
      validateScheduleInput(custom('61 * * * *'), custom('not a cron'))
    ).toMatch(/cron/i);
    expect(
      validateScheduleInput(custom('not a cron'), {
        ...custom('not a cron'),
        scheduleType: 'preset',
      })
    ).toMatch(/cron/i);
    expect(
      validateScheduleInput(custom('not a cron'), {
        ...custom('not a cron'),
        enabled: false,
      })
    ).toMatch(/cron/i);
  });
});
