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
  it('shows the first sync of an unsaved dated edit, with its year', () => {
    const info = getSyncRunInfo(sched(), undefined, undefined, now);
    expect(info?.kind).toBe('first');
    expect(formatSyncDate((info as { date: Date }).date)).toBe(
      '25/11/2027 09:00'
    );
  });

  it('shows the saved next sync while the visible fields are unchanged', () => {
    const saved = sched();
    const iso = new Date(2026, 11, 2, 9, 0).toISOString();
    const info = getSyncRunInfo(saved, saved, iso, now);
    expect(info?.kind).toBe('next');
    expect(formatSyncDate((info as { date: Date }).date)).toBe(
      '02/12/2026 09:00'
    );
    const edited = getSyncRunInfo(
      sched({ startDate: '05-12' }),
      saved,
      iso,
      now
    );
    expect(edited?.kind).toBe('first');
    expect(formatSyncDate((edited as { date: Date }).date)).toBe(
      '05/12/2026 09:00'
    );
  });

  it('shows nothing for cron, invalid dates and unsaved start-now', () => {
    expect(
      getSyncRunInfo(
        sched({ scheduleType: 'custom', customCron: '0 9 * * *' }),
        undefined,
        undefined,
        now
      )
    ).toBeNull();
    expect(
      getSyncRunInfo(sched({ startDate: '31-04' }), undefined, undefined, now)
    ).toBeNull();
    expect(
      getSyncRunInfo(sched({ startNow: true }), undefined, undefined, now)
    ).toBeNull();
  });
});
