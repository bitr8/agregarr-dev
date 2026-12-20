import { describe, expect, it, vi } from 'vitest';
import Settings, { rewriteMinuteStepCron } from './settings';

const makeSettings = (schedules: Record<string, string>) => {
  const settings = new Settings();
  const save = vi
    .spyOn(settings, 'save')
    .mockImplementation(() => undefined as never);
  const data = (
    settings as unknown as {
      data: {
        jobs: Record<string, { schedule: string }>;
        completedMigrations?: string[];
      };
    }
  ).data;
  data.completedMigrations = [];
  data.jobs = Object.fromEntries(
    Object.entries(schedules).map(([k, v]) => [k, { schedule: v }])
  );
  return { settings, save, data };
};

describe('rewriteMinuteStepCron', () => {
  it('turns whole-hour minute steps into hour steps', () => {
    expect(rewriteMinuteStepCron('0 */120 * * * *')).toBe('0 0 */2 * * *');
    expect(rewriteMinuteStepCron('0 */300 * * * *')).toBe('0 0 */5 * * *');
    expect(rewriteMinuteStepCron('0 */360 * * * *')).toBe('0 0 */6 * * *');
  });

  it('leaves custom crons with any restricted field untouched', () => {
    for (const cron of [
      '0 */120 9-17 * * MON-FRI',
      '0 */120 9 * * *',
      '0 */120 * 1 * *',
      '0 */120 * * 5 *',
      '0 */120 * * * 1',
      '30 */120 * * * *',
      '0 */180 * * * 1-5',
    ]) {
      expect(rewriteMinuteStepCron(cron)).toBeUndefined();
    }
  });

  it('leaves valid and non-matching expressions alone', () => {
    expect(rewriteMinuteStepCron('0 */30 * * * *')).toBeUndefined();
    expect(rewriteMinuteStepCron('0 0 */6 * * *')).toBeUndefined();
    expect(rewriteMinuteStepCron('0 */90 * * * *')).toBeUndefined();
  });
});

describe('migrateJobMinuteSteps', () => {
  it('rewrites saved schedules once and keeps the others', () => {
    const { settings, data, save } = makeSettings({
      a: '0 */180 * * * *',
      b: '0 */30 * * * *',
    });
    settings.migrateJobMinuteSteps();
    settings.migrateJobMinuteSteps();
    expect(data.jobs.a.schedule).toBe('0 0 */3 * * *');
    expect(data.jobs.b.schedule).toBe('0 */30 * * * *');
    expect(save).toHaveBeenCalledTimes(1);
  });
});
