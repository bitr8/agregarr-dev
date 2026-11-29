import {
  isRealDayMonth,
  nextRunAfter,
  parseTime,
  resolveDateAnchor,
  toSpec,
} from '@server/lib/collections/schedule/syncSchedule';
import type { CustomSyncSchedule } from '@server/lib/settings';

export { isRealDayMonth };

const pad = (n: number) => String(n).padStart(2, '0');

export const formatSyncDate = (d: Date): string =>
  `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;

export interface SyncRunInfo {
  kind: 'next' | 'first';
  date: Date;
}

const sameVisible = (a: CustomSyncSchedule, b: CustomSyncSchedule): boolean =>
  a.enabled === b.enabled &&
  a.scheduleType === b.scheduleType &&
  a.preset === b.preset &&
  !!a.startNow === !!b.startNow &&
  (a.startDate ?? '') === (b.startDate ?? '') &&
  (a.startTime ?? '') === (b.startTime ?? '');

// Saved schedules show the server's next run; edited dated ones show the first run they would get.
export const getSyncRunInfo = (
  schedule: CustomSyncSchedule | undefined,
  saved: CustomSyncSchedule | undefined,
  savedNextSyncAt: string | undefined,
  now: Date
): SyncRunInfo | null => {
  const spec = toSpec(schedule);
  if (!schedule || !spec || spec.kind === 'cron') return null;
  if (saved && savedNextSyncAt && sameVisible(schedule, saved)) {
    const date = new Date(savedNextSyncAt);
    if (!Number.isNaN(date.getTime())) return { kind: 'next', date };
  }
  if (
    schedule.startNow ||
    !isRealDayMonth(schedule.startDate) ||
    !parseTime(schedule.startTime)
  ) {
    return null;
  }
  const anchor = resolveDateAnchor(
    schedule.startDate as string,
    schedule.startTime as string,
    now,
    'future'
  );
  const date = nextRunAfter(spec, anchor, now);
  return date ? { kind: 'first', date } : null;
};
