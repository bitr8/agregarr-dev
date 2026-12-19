import type { CustomSyncSchedule } from '@server/lib/settings';
import schedule from 'node-schedule';

export type ScheduleSpec =
  | { kind: 'cron'; expr: string }
  | { kind: 'ms'; everyMs: number }
  | { kind: 'days'; step: number }
  | { kind: 'months'; step: number };

export interface ReconcileResult {
  schedule: CustomSyncSchedule;
  immediate: boolean;
}

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const SPREAD_FLOOR_MIN = 5;

const PRESET_SPECS: Record<string, ScheduleSpec> = {
  '10m': { kind: 'ms', everyMs: 10 * MIN_MS },
  '15m': { kind: 'ms', everyMs: 15 * MIN_MS },
  '30m': { kind: 'ms', everyMs: 30 * MIN_MS },
  '1h': { kind: 'ms', everyMs: HOUR_MS },
  '2h': { kind: 'ms', everyMs: 2 * HOUR_MS },
  '3h': { kind: 'ms', everyMs: 3 * HOUR_MS },
  '6h': { kind: 'ms', everyMs: 6 * HOUR_MS },
  '12h': { kind: 'ms', everyMs: 12 * HOUR_MS },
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

const PRESET_HOURS: Record<string, number> = {
  '10m': 1 / 6,
  '15m': 1 / 4,
  '30m': 0.5,
  '1h': 1,
  '2h': 2,
  '3h': 3,
  '6h': 6,
  '12h': 12,
  '1d': 24,
  '2d': 48,
  '3d': 72,
  '1w': 168,
  '2w': 336,
  '1m': 720,
  '3m': 2160,
  '6m': 4320,
  '1y': 8760,
};

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

export const toCivil = (d: Date): string =>
  `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(
    d.getDate()
  )}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

const CIVIL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

interface Civil {
  y: number;
  mo: number; // 0-based
  d: number;
  h: number;
  mi: number;
}

const parseCivil = (s: string): Civil | null => {
  const m = CIVIL_RE.exec(s);
  if (!m) return null;
  return {
    y: Number(m[1]),
    mo: Number(m[2]) - 1,
    d: Number(m[3]),
    h: Number(m[4]),
    mi: Number(m[5]),
  };
};

const daysInMonth = (y: number, mo: number): number =>
  new Date(y, mo + 1, 0).getDate();

export const isLeapYear = (y: number): boolean =>
  (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

export const isRealDayMonth = (value: string | undefined): boolean => {
  if (!value) return false;
  const m = /^(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const day = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12 || day < 1) return false;
  const dim = month === 2 ? 29 : daysInMonth(2001, month - 1);
  return day <= dim;
};

export const parseTime = (
  value: string | undefined
): { h: number; mi: number } | null => {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return { h, mi };
};

const presetKeyForHours = (hours: number): string | null => {
  for (const [key, h] of Object.entries(PRESET_HOURS)) {
    if (Math.abs(h - hours) < 1e-9) return key;
  }
  return null;
};

const specFromHours = (hours: number): ScheduleSpec | null => {
  if (!(hours > 0)) return null;
  const key = presetKeyForHours(hours);
  if (key) return PRESET_SPECS[key];
  return { kind: 'ms', everyMs: Math.round(hours * HOUR_MS) };
};

const cronOf = (s: CustomSyncSchedule): string | null =>
  typeof s.customCron === 'string' && s.customCron.trim() ? s.customCron : null;

export const toSpec = (
  s: CustomSyncSchedule | undefined
): ScheduleSpec | null => {
  if (!s?.enabled) return null;
  if (s.scheduleType === 'custom') {
    const expr = cronOf(s);
    return expr ? { kind: 'cron', expr } : null;
  }
  if (
    s.scheduleType === 'preset' &&
    typeof s.preset === 'string' &&
    PRESET_SPECS[s.preset]
  ) {
    return PRESET_SPECS[s.preset];
  }
  if (typeof s.intervalHours === 'number')
    return specFromHours(s.intervalHours);
  return null;
};

// Upgrade only: legacy intervalHours configs (including custom with a blank cron) become a preset.
export const canonicaliseLegacy = (
  s: CustomSyncSchedule
): CustomSyncSchedule => {
  if (
    !s.enabled ||
    typeof s.intervalHours !== 'number' ||
    !(s.intervalHours > 0)
  ) {
    return s;
  }
  if (s.scheduleType === 'custom' && cronOf(s)) return s;
  if (
    s.scheduleType === 'preset' &&
    typeof s.preset === 'string' &&
    PRESET_SPECS[s.preset]
  ) {
    return s;
  }
  const key = presetKeyForHours(s.intervalHours);
  if (key) return { ...s, scheduleType: 'preset', preset: key };
  return s.scheduleType === 'custom' ? { ...s, scheduleType: 'preset' } : s;
};

const specEqual = (a: ScheduleSpec | null, b: ScheduleSpec | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const civilToDate = (c: Civil): Date => new Date(c.y, c.mo, c.d, c.h, c.mi);

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const anchorInstant = (a: string): Date | null => {
  if (ISO_RE.test(a)) return new Date(a);
  const c = parseCivil(a);
  return c ? civilToDate(c) : null;
};

const anchorCivil = (a: string): Civil | null =>
  ISO_RE.test(a) ? parseCivil(toCivil(new Date(a))) : parseCivil(a);

// Elapsed-time cycles keep the exact instant; calendar cycles use local civil minutes.
const anchorFor = (spec: ScheduleSpec | null, d: Date): string =>
  spec?.kind === 'ms' ? d.toISOString() : toCivil(d);

// 'future': next occurrence at or after now (saves). 'past': most recent at or before now (upgrade seeding).
export const resolveDateAnchor = (
  startDate: string,
  startTime: string,
  now: Date,
  mode: 'future' | 'past' = 'future'
): string => {
  const [dd, mm] = startDate.split('-').map(Number);
  const t = parseTime(startTime) as { h: number; mi: number };
  const dir = mode === 'future' ? 1 : -1;
  for (let n = 0; n < 9; n++) {
    const y = now.getFullYear() + dir * n;
    const dim = daysInMonth(y, mm - 1);
    if (dd > dim && isRealDayMonth(startDate)) continue;
    const day = Math.min(dd, dim);
    const at = new Date(y, mm - 1, day, t.h, t.mi).getTime();
    if (mode === 'future' ? at >= now.getTime() : at <= now.getTime()) {
      return `${pad(y, 4)}-${pad(mm)}-${pad(day)}T${pad(t.h)}:${pad(t.mi)}`;
    }
  }
  /* c8 ignore next */
  return toCivil(now);
};

const hashId = (id: string): number => {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const specMinutes = (spec: ScheduleSpec | null): number => {
  if (!spec || spec.kind === 'cron') return 24 * 60;
  if (spec.kind === 'ms') return Math.max(1, Math.round(spec.everyMs / MIN_MS));
  if (spec.kind === 'days') return spec.step * 24 * 60;
  return spec.step * 30 * 24 * 60;
};

export const spreadAnchor = (
  spec: ScheduleSpec | null,
  collectionId: string,
  now: Date
): string => {
  const span = Math.min(specMinutes(spec), 24 * 60);
  const offset = hashId(collectionId) % span;
  const target = now.getTime() + (SPREAD_FLOOR_MIN + offset) * MIN_MS;
  return anchorFor(
    spec,
    new Date(spec?.kind === 'ms' ? target : Math.ceil(target / MIN_MS) * MIN_MS)
  );
};

const anchorFromIso = (
  spec: ScheduleSpec | null,
  iso: string | undefined
): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : anchorFor(spec, d);
};

let cronProbeCount = 0;
const acceptsCron = (expr: string): boolean => {
  const name = `cron-validate-${++cronProbeCount}`;
  const job = schedule.scheduleJob(name, expr, () => undefined);
  job?.cancel();
  // node-schedule keeps a named entry even when it rejects the expression
  delete schedule.scheduledJobs[name];
  return !!job;
};

export const validateScheduleInput = (
  s: CustomSyncSchedule | undefined,
  prev?: CustomSyncSchedule
): string | null => {
  if (!s?.enabled) return null;
  if (s.scheduleType === 'custom') {
    const expr = cronOf(s);
    const unchanged =
      prev?.enabled && prev.scheduleType === 'custom' && cronOf(prev) === expr;
    if (expr && !unchanged && !acceptsCron(expr)) {
      return 'Custom cron expression is not valid';
    }
    return null;
  }
  if (s.scheduleType !== 'preset' || s.startNow) return null;
  if (!isRealDayMonth(s.startDate)) {
    return 'Start date must be a real date in DD-MM format';
  }
  if (!parseTime(s.startTime)) return 'Start time must be HH:MM';
  return null;
};

const withAnchor = (
  s: CustomSyncSchedule,
  anchorAt: string | undefined
): CustomSyncSchedule => {
  const out = { ...s };
  delete out.anchorAt;
  if (anchorAt) out.anchorAt = anchorAt;
  return out;
};

export const reconcileSchedule = (
  prev: CustomSyncSchedule | undefined,
  merged: CustomSyncSchedule,
  now: Date,
  collectionId = '',
  dateMode: 'future' | 'past' = 'future'
): ReconcileResult => {
  const spec = toSpec(merged);
  if (!merged.enabled || !spec || spec.kind === 'cron') {
    return { schedule: withAnchor(merged, prev?.anchorAt), immediate: false };
  }

  if (merged.startNow === true) {
    const entering = !prev?.enabled || prev.startNow !== true;
    const specChanged = !specEqual(toSpec(prev), spec);
    if (entering || specChanged) {
      return {
        schedule: withAnchor(
          { ...merged, firstSyncAt: now.toISOString() },
          anchorFor(spec, now)
        ),
        immediate: entering,
      };
    }
    const seeded =
      prev?.anchorAt ??
      anchorFromIso(spec, merged.firstSyncAt) ??
      spreadAnchor(spec, collectionId, now);
    return { schedule: withAnchor(merged, seeded), immediate: false };
  }

  const t = parseTime(merged.startTime);
  const clampable =
    dateMode === 'past' &&
    /^(0[1-9]|[12]\d|3[01])-(0[1-9]|1[0-2])$/.test(merged.startDate ?? '');
  if ((isRealDayMonth(merged.startDate) || clampable) && t) {
    const [dd, mm] = (merged.startDate as string).split('-');
    const pc = prev?.anchorAt ? anchorCivil(prev.anchorAt) : null;
    const pt = parseTime(prev?.startTime);
    const keep =
      !!prev &&
      prev.startNow !== true &&
      prev.startDate === merged.startDate &&
      pt?.h === t.h &&
      pt?.mi === t.mi &&
      pc !== null &&
      pc.d === Math.min(Number(dd), daysInMonth(pc.y, pc.mo)) &&
      pc.mo + 1 === Number(mm) &&
      pc.h === t.h &&
      pc.mi === t.mi;
    return {
      schedule: withAnchor(
        merged,
        keep
          ? prev?.anchorAt
          : resolveDateAnchor(
              merged.startDate as string,
              merged.startTime as string,
              now,
              dateMode
            )
      ),
      immediate: false,
    };
  }

  const anchor =
    anchorFromIso(spec, merged.firstSyncAt) ??
    prev?.anchorAt ??
    spreadAnchor(spec, collectionId, now);
  const repaired = Object.fromEntries(
    Object.entries({ ...merged, startNow: true }).filter(
      ([k]) => k !== 'startDate' && k !== 'startTime'
    )
  ) as unknown as CustomSyncSchedule;
  return { schedule: withAnchor(repaired, anchor), immediate: false };
};

export const nextRunAfter = (
  spec: ScheduleSpec,
  anchorAt: string,
  t: Date | number
): Date | null => {
  if (spec.kind === 'cron') return null;
  const tm = typeof t === 'number' ? t : t.getTime();

  if (spec.kind === 'ms') {
    const a0 = anchorInstant(anchorAt);
    if (!a0) return null;
    if (a0.getTime() > tm) return a0;
    const k = Math.floor((tm - a0.getTime()) / spec.everyMs) + 1;
    return new Date(a0.getTime() + k * spec.everyMs);
  }

  const c = anchorCivil(anchorAt);
  if (!c) return null;
  const a0 = civilToDate(c);

  const occ =
    spec.kind === 'days'
      ? (k: number) => new Date(c.y, c.mo, c.d + k * spec.step, c.h, c.mi)
      : (k: number) => {
          const idx = c.mo + k * spec.step;
          const y = c.y + Math.floor(idx / 12);
          const mo = ((idx % 12) + 12) % 12;
          return new Date(y, mo, Math.min(c.d, daysInMonth(y, mo)), c.h, c.mi);
        };

  if (a0.getTime() > tm) return a0;
  const DAY = 86_400_000;
  let k: number;
  if (spec.kind === 'days') {
    k = Math.floor((tm - a0.getTime()) / (spec.step * DAY)) - 1;
  } else {
    const nowD = new Date(tm);
    const months = (nowD.getFullYear() - c.y) * 12 + nowD.getMonth() - c.mo;
    k = Math.floor(months / spec.step) - 1;
  }
  k = Math.max(0, k);
  let r = occ(k);
  while (r.getTime() <= tm) r = occ(++k);
  return r;
};

export const nextSyncAt = (
  schedule: CustomSyncSchedule | undefined,
  now: Date
): Date | null => {
  const spec = toSpec(schedule);
  if (!spec || !schedule?.anchorAt) return null;
  return nextRunAfter(spec, schedule.anchorAt, now);
};
