import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: undefined as unknown,
  order: [] as string[],
  save: vi.fn(),
  individualRunning: false,
  buttonSyncRunning: false,
  overlayRunning: false,
  onIndividualWait: undefined as undefined | (() => void),
}));

vi.mock('@server/lib/settings', async (importOriginal) => {
  const actual = (await importOriginal()) as { getSettings: () => unknown };
  return {
    ...actual,
    getSettings: () => h.settings ?? actual.getSettings(),
  };
});

vi.mock('@server/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@server/api/plexapi', () => ({
  default: class {
    clearHubManagementCache = vi.fn();
    getStatus = vi.fn(async () => {
      h.order.push('plex');
      return true;
    });
    recordPhaseTime = vi.fn();
    getAllCollections = vi.fn(async () => []);
  },
}));

vi.mock('@server/lib/collections/core/CollectionUtilities', () => ({
  extractErrorMessage: (e: unknown) =>
    e instanceof Error ? e.message : String(e),
  getAdminUser: async () => ({ plexToken: 'token-x' }),
}));

vi.mock('@server/lib/collections/CollectionSyncProgress', () => ({
  default: new Proxy({}, { get: () => vi.fn() }),
}));

vi.mock('@server/lib/collections/services/CollectionSyncService', () => ({
  collectionSyncService: {
    cancel: vi.fn(),
    syncAllConfigurations: vi.fn(async () => {
      h.order.push('configs');
      throw new Error('stop after configs');
    }),
  },
}));

vi.mock('@server/lib/collections/services/CollectionCleanupService', () => ({
  CollectionCleanupService: class {},
}));

vi.mock('@server/lib/collections/services/DiscoveryService', () => ({
  discoveryService: { status: { running: false } },
}));

vi.mock(
  '@server/lib/collections/services/IndividualCollectionScheduler',
  () => ({
    IndividualCollectionScheduler: {
      anyIndividualSyncRunning: () =>
        h.individualRunning || h.buttonSyncRunning,
      manualSyncCount: 0,
      getLibraryQueuesStatus: () =>
        h.individualRunning
          ? [{ libraryId: '1', queueSize: 1, running: true }]
          : [],
      waitForIndividualSyncsToComplete: vi.fn(async () => {
        h.onIndividualWait?.();
        return true;
      }),
      setFullSyncRunning: vi.fn(),
      processPendingQueues: vi.fn(async () => undefined),
    },
  })
);

vi.mock('@server/lib/randomizeHomeOrder', () => ({
  default: { status: { running: false } },
}));
vi.mock('@server/lib/collectionsQuickSync', () => ({
  default: { status: { running: false } },
}));
vi.mock('@server/lib/overlayApplication', () => ({
  default: {
    status: {
      get running() {
        return h.overlayRunning;
      },
    },
  },
}));
vi.mock('@server/lib/placeholderSwapTrigger', () => ({
  default: { busy: false },
}));
vi.mock('@server/lib/posterizarrTrigger', () => ({
  default: { busy: false },
}));
vi.mock('@server/lib/placeholders/seerrIgnorePatterns', () => ({
  ensureSeerrIgnorePatterns: vi.fn(async () => undefined),
}));
vi.mock('@server/lib/rotation/rotationApply', () => ({
  default: { status: { running: false }, kick: vi.fn() },
  markVerified: vi.fn(async () => undefined),
}));
vi.mock('@server/routes/reorder', () => ({
  autoReorderLibrary: vi.fn(async () => undefined),
}));
vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: { getPosterLocalPath: vi.fn(async () => null) },
}));

import { IndividualCollectionScheduler } from '@server/lib/collections/services/IndividualCollectionScheduler';
import collectionsSync from '@server/lib/collectionsSync';
import rotationGroupService from '@server/lib/rotation/RotationGroupService';

const makeSettings = () => ({
  plex: { ip: '203.0.113.1', machineId: 'machine-x', libraries: [] },
  save: h.save,
  load() {
    return this;
  },
  setGlobalSyncComplete: vi.fn(),
  setGlobalSyncError: vi.fn(),
});

beforeEach(() => {
  h.settings = makeSettings();
  h.order.length = 0;
  h.save.mockClear();
  h.individualRunning = false;
  h.buttonSyncRunning = false;
  h.overlayRunning = false;
  h.onIndividualWait = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('collectionsSync.run rotation hook', () => {
  it('runs the rotation pass once, after the Plex check and before the configs sync, with a sync run id', async () => {
    vi.spyOn(rotationGroupService, 'hasEnabledGroups').mockReturnValue(true);
    vi.spyOn(rotationGroupService, 'captureSeqs').mockReturnValue({});
    const pass = vi
      .spyOn(rotationGroupService, 'runPass')
      .mockImplementation(() => {
        h.order.push('rotation');
        return { changed: [], rotated: [], saved: false };
      });

    await collectionsSync.run();

    expect(pass).toHaveBeenCalledTimes(1);
    expect(pass.mock.calls[0][0]?.syncRunId).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(h.order).toEqual(['plex', 'rotation', 'configs']);
  });

  it('with no rotation groups the pass is skipped and settings are not written', async () => {
    const pass = vi.spyOn(rotationGroupService, 'runPass');

    await collectionsSync.run();

    expect(h.order).toEqual(['plex', 'configs']);
    expect(pass).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('a cancel while waiting on individual syncs stops the full sync before it touches Plex', async () => {
    h.individualRunning = true;
    h.onIndividualWait = () => collectionsSync.cancel();

    await collectionsSync.run();

    expect(h.order).toEqual([]);
    expect(collectionsSync.status.running).toBe(false);
  });

  it('waits for Overlay Application again when it starts during the individual sync wait', async () => {
    vi.useFakeTimers();
    h.individualRunning = true;
    h.onIndividualWait = () => {
      h.individualRunning = false;
      // Overlays only check `running`, which a waiting full sync hasn't claimed
      h.overlayRunning = true;
      setTimeout(() => {
        h.order.push('overlays done');
        h.overlayRunning = false;
      }, 2500);
    };

    const run = collectionsSync.run();
    await vi.advanceTimersByTimeAsync(5000);
    await run;

    expect(h.order).toEqual(['overlays done', 'plex', 'configs']);
  });

  it('waits for a button sync when no library queue is busy', async () => {
    h.buttonSyncRunning = true;
    h.onIndividualWait = () => {
      h.order.push('button sync done');
      h.buttonSyncRunning = false;
    };

    await collectionsSync.run();

    expect(h.order).toEqual(['button sync done', 'plex', 'configs']);
  });

  it('shares one wait limit across repeated individual waits', async () => {
    vi.useFakeTimers();
    const wait = vi.mocked(
      IndividualCollectionScheduler.waitForIndividualSyncsToComplete
    );
    wait.mockClear();
    const minute = 60 * 1000;
    h.individualRunning = true;
    h.onIndividualWait = () => {
      vi.setSystemTime(Date.now() + 90 * minute);
      h.individualRunning = wait.mock.calls.length < 2;
    };

    await collectionsSync.run();

    expect(wait.mock.calls.map((call) => call[1])).toEqual([
      120 * minute,
      30 * minute,
    ]);
  });
});
