import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

import { IndividualCollectionScheduler } from './IndividualCollectionScheduler';

const queues = (
  IndividualCollectionScheduler as unknown as {
    libraryQueues: Map<string, { running: boolean; queue: unknown[] }>;
  }
).libraryQueues;

afterEach(() => {
  queues.clear();
  vi.useRealTimers();
});

it('returns true straight away when nothing is queued', async () => {
  await expect(
    IndividualCollectionScheduler.waitForIndividualSyncsToComplete()
  ).resolves.toBe(true);
});

it('gives up when asked to stop', async () => {
  queues.set('1', { running: true, queue: [] });
  await expect(
    IndividualCollectionScheduler.waitForIndividualSyncsToComplete(() => true)
  ).resolves.toBe(false);
});

it('gives up at the deadline', async () => {
  vi.useFakeTimers();
  queues.set('1', { running: true, queue: [] });
  const done = IndividualCollectionScheduler.waitForIndividualSyncsToComplete(
    () => false,
    5_000
  );
  await vi.advanceTimersByTimeAsync(6_000);
  await expect(done).resolves.toBe(false);
});

it('waits for a sync started from a collection sync button', async () => {
  vi.useFakeTimers();
  let finish: () => void = () => undefined;
  IndividualCollectionScheduler.trackManualSync(
    new Promise<void>((resolve) => (finish = resolve))
  );
  expect(IndividualCollectionScheduler.anyIndividualSyncRunning()).toBe(true);

  let cleared: boolean | undefined;
  void IndividualCollectionScheduler.waitForIndividualSyncsToComplete().then(
    (value) => (cleared = value)
  );
  await vi.advanceTimersByTimeAsync(3_000);
  expect(cleared).toBeUndefined();

  finish();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(cleared).toBe(true);
  expect(IndividualCollectionScheduler.manualSyncCount).toBe(0);
});

it('stops counting a button sync that failed', async () => {
  const failed = Promise.reject(new Error('Plex went away'));
  IndividualCollectionScheduler.trackManualSync(failed);
  await failed.catch(() => undefined);
  await Promise.resolve();
  expect(IndividualCollectionScheduler.anyIndividualSyncRunning()).toBe(false);
});
