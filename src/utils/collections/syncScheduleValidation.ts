import {
  isRealDayMonth,
  nextRunAfter,
  reconcileSchedule,
  toSpec,
  validateScheduleInput,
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
  exactInstant: boolean;
}

// An exact-instant anchor yields a true instant, so it must be shown on the server's clock.
export const formatSyncDateInZone = (d: Date, timeZone: string): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value])
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
};

// Runs the same reconcile the server runs on save, so the preview matches what will be stored.
export const getSyncRunInfo = (
  draft: CustomSyncSchedule | undefined,
  saved: CustomSyncSchedule | undefined,
  now: Date
): SyncRunInfo | null => {
  if (!draft?.enabled) return null;
  const clean = { ...draft } as CustomSyncSchedule & { nextSyncAt?: string };
  delete clean.anchorAt;
  delete clean.firstSyncAt;
  delete clean.nextSyncAt;
  const merged = { ...saved, ...clean } as CustomSyncSchedule;
  if (validateScheduleInput(merged)) return null;
  const { schedule, immediate } = reconcileSchedule(saved, merged, now);
  const spec = toSpec(schedule);
  if (immediate || !spec || spec.kind === 'cron' || !schedule.anchorAt) {
    return null;
  }
  const date = nextRunAfter(spec, schedule.anchorAt, now);
  if (!date) return null;
  const unchanged =
    !!saved?.enabled &&
    saved.anchorAt === schedule.anchorAt &&
    JSON.stringify(toSpec(saved)) === JSON.stringify(spec);
  return {
    kind: unchanged ? 'next' : 'first',
    date,
    exactInstant: spec.kind === 'ms' && schedule.anchorAt.endsWith('Z'),
  };
};
