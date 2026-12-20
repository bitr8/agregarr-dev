import type { CustomSyncSchedule } from '@server/lib/settings';
import { describe, expect, it } from 'vitest';
import {
  formatSyncDate,
  formatSyncDateInZone,
  getSyncRunInfo,
  isRealDayMonth,
} from './syncScheduleValidation';

const sched = (over: Partial<CustomSyncSchedule> = {}): CustomSyncSchedule => ({
  enabled: true,
  scheduleType: 'preset',
  preset: '1w',
  startNow: false,
  startDate: '25-11',
  startTime: '09:00',
  ...over,
});
const now = new Date(2026, 10, 29, 10, 0);

describe('isRealDayMonth', () => {
  it('accepts real dates including 29-02', () => {
    expect(isRealDayMonth('29-02')).toBe(true);
    expect(isRealDayMonth('31-12')).toBe(true);
    expect(isRealDayMonth('01-01')).toBe(true);
  });

  it('rejects impossible and blank dates', () => {
    expect(isRealDayMonth('31-04')).toBe(false);
    expect(isRealDayMonth('30-02')).toBe(false);
    expect(isRealDayMonth('00-05')).toBe(false);
    expect(isRealDayMonth('10-13')).toBe(false);
    expect(isRealDayMonth('')).toBe(false);
    expect(isRealDayMonth(undefined)).toBe(false);
  });
});

describe('getSyncRunInfo', () => {
  const fmt = (i: ReturnType<typeof getSyncRunInfo>) =>
    i ? `${i.kind} ${formatSyncDate(i.date)}` : null;

  it('shows the first sync of an unsaved dated edit, with its year', () => {
    expect(fmt(getSyncRunInfo(sched(), undefined, now))).toBe(
      'first 25/11/2027 09:00'
    );
  });

  it('matches the server when a dated 2d schedule is switched to 1w on the same date', () => {
    const saved = sched({
      preset: '2d',
      startDate: '15-11',
      startTime: '03:00',
      anchorAt: '2026-11-15T03:00',
    });
    expect(
      fmt(
        getSyncRunInfo(
          { ...saved, preset: '1w', anchorAt: undefined },
          saved,
          now
        )
      )
    ).toBe('first 06/12/2026 03:00');
  });

  it('matches the server when a disabled dated schedule is re-enabled with the same date', () => {
    const saved = sched({
      enabled: false,
      preset: '1w',
      startDate: '15-11',
      startTime: '03:00',
      anchorAt: '2026-11-15T03:00',
    });
    expect(fmt(getSyncRunInfo({ ...saved, enabled: true }, saved, now))).toBe(
      'first 06/12/2026 03:00'
    );
  });

  it('reports an unchanged saved schedule as the next sync', () => {
    const saved = sched({
      startDate: '15-11',
      startTime: '03:00',
      anchorAt: '2026-11-15T03:00',
    });
    expect(fmt(getSyncRunInfo(saved, saved, now))).toBe(
      'next 06/12/2026 03:00'
    );
  });

  it('shows nothing for cron, invalid dates and an unsaved start-now', () => {
    expect(
      getSyncRunInfo(
        sched({ scheduleType: 'custom', customCron: '0 9 * * *' }),
        undefined,
        now
      )
    ).toBeNull();
    expect(
      getSyncRunInfo(sched({ startDate: '31-04' }), undefined, now)
    ).toBeNull();
    expect(
      getSyncRunInfo(sched({ startNow: true }), undefined, now)
    ).toBeNull();
  });
});

describe('server clock for exact-instant schedules', () => {
  it('formats an instant on the given zone, not the browser zone', () => {
    const d = new Date('2026-11-30T00:28:34.706Z');
    expect(formatSyncDateInZone(d, 'Australia/Sydney')).toBe(
      '30/11/2026 11:28'
    );
    expect(formatSyncDateInZone(d, 'UTC')).toBe('30/11/2026 00:28');
    expect(formatSyncDateInZone(d, 'America/New_York')).toBe(
      '29/11/2026 19:28'
    );
  });

  it('flags a saved start-now 6h schedule as an exact instant', () => {
    const saved = sched({
      preset: '6h',
      startNow: true,
      startDate: undefined,
      startTime: undefined,
      anchorAt: '2026-08-10T12:28:34.706Z',
    });
    const info = getSyncRunInfo(saved, saved, new Date('2026-11-29T12:02:00Z'));
    expect(info?.kind).toBe('next');
    expect(info?.date.toISOString()).toBe('2026-11-29T12:28:34.706Z');
    expect(info?.exactInstant).toBe(true);
  });

  it('keeps calendar and dated schedules on local digits', () => {
    expect(getSyncRunInfo(sched(), undefined, now)?.exactInstant).toBe(false);
    expect(
      getSyncRunInfo(sched({ preset: '6h' }), undefined, now)?.exactInstant
    ).toBe(false);
  });
});
