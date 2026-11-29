import type { CustomSyncSchedule } from '@server/lib/settings';
import { describe, expect, it } from 'vitest';
import {
  formatSyncDate,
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
