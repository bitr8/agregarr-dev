import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: {
    plex: { collectionConfigs: [] as Record<string, unknown>[] },
    setCollectionSyncError: vi.fn(),
    setCollectionSyncWarning: vi.fn(),
    markCollectionSynced: vi.fn(),
  },
  onGetAll: (): void => undefined,
  process: vi.fn(),
}));

vi.mock('@server/api/plexapi', () => ({
  default: class {
    async getAllCollections() {
      h.onGetAll();
      return [];
    }
  },
}));
vi.mock('./CollectionSyncService', () => ({
  collectionSyncService: {
    createSyncService: async () => ({ processCollections: h.process }),
  },
}));
vi.mock('./LibraryCacheService', () => ({
  libraryCacheService: { getCache: async () => ({}) },
}));
vi.mock('@server/lib/collections/plex/HubSyncService', () => ({
  HubSyncService: class {
    async syncUnifiedOrdering() {
      return undefined;
    }
  },
}));
vi.mock('@server/lib/collections/core/CollectionUtilities', () => ({
  getAdminUser: async () => ({ plexToken: 't' }),
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', async () => {
  const actual = await vi.importActual<object>('@server/lib/settings');
  return { ...actual, getSettings: () => h.settings };
});

import { IndividualCollectionScheduler as S } from './IndividualCollectionScheduler';

type Internals = {
  executeCollectionSync: (id: string, apiType: string) => Promise<void>;
  processLibraryQueue: (libraryId: string) => Promise<void>;
  waitForApiAccess: (...a: string[]) => Promise<void>;
  queueCollectionSync: (id: string) => Promise<void>;
  apiQueues: Map<string, { inUse: boolean }>;
  libraryQueues: Map<string, unknown>;
};
const internals = S as unknown as Internals;

const cfg = (extra: Record<string, unknown> = {}) => ({
  id: 'c1',
  name: 'C1',
  type: 'trakt',
  libraryId: '1',
  customSyncSchedule: { enabled: true, preset: '12h' },
  ...extra,
});

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  internals.apiQueues = new Map();
  internals.libraryQueues = new Map();
  h.settings.plex.collectionConfigs = [cfg()];
  h.onGetAll = () => undefined;
  h.process.mockReset();
  h.process.mockResolvedValue({});
});

describe('prep race in executeCollectionSync', () => {
  const runLocked = async () => {
    await S.waitForApiAccess('trakt', 'c1', 'C1', '1');
    await internals.executeCollectionSync('c1', 'trakt');
  };

  it('skips the sync and releases the lock when disabled during prep', async () => {
    h.onGetAll = () => {
      h.settings.plex.collectionConfigs = [
        cfg({ customSyncSchedule: { enabled: false } }),
      ];
    };
    await runLocked();
    expect(h.process).not.toHaveBeenCalled();
    expect(internals.apiQueues.get('trakt')?.inUse).toBe(false);
  });

  it('skips the sync when deleted during prep', async () => {
    h.onGetAll = () => {
      h.settings.plex.collectionConfigs = [];
    };
    await runLocked();
    expect(h.process).not.toHaveBeenCalled();
    expect(internals.apiQueues.get('trakt')?.inUse).toBe(false);
  });

  it('reruns under the new source when retyped during prep', async () => {
    let retyped = false;
    h.onGetAll = () => {
      if (retyped) return;
      retyped = true;
      h.settings.plex.collectionConfigs = [cfg({ type: 'mdblist' })];
    };
    await S.syncNowOnce('c1');
    await new Promise((r) => setTimeout(r, 1100));
    expect(h.process).toHaveBeenCalledTimes(1);
    expect(h.process.mock.calls[0][0][0].type).toBe('mdblist');
    expect(internals.apiQueues.get('trakt')?.inUse).toBe(false);
    expect(internals.apiQueues.get('mdblist')?.inUse).toBe(false);
  });

  it('never runs under another source lock, re-queuing under the right one', async () => {
    const heldDuringRun: string[][] = [];
    h.process.mockImplementation(async () => {
      heldDuringRun.push(
        [...internals.apiQueues].filter(([, q]) => q.inUse).map(([k]) => k)
      );
      return {};
    });
    h.settings.plex.collectionConfigs = [cfg({ type: 'mdblist' })];
    const wait = internals.waitForApiAccess.bind(S);
    let retyped = false;
    vi.spyOn(internals, 'waitForApiAccess').mockImplementation(
      async (...a: string[]) => {
        await wait(...a);
        if (!retyped) {
          retyped = true;
          h.settings.plex.collectionConfigs = [cfg({ type: 'trakt' })];
        }
      }
    );
    await S.syncNowOnce('c1');
    await new Promise((r) => setTimeout(r, 1100));
    expect(heldDuringRun).toEqual([['trakt']]);
    expect(internals.apiQueues.get('mdblist')?.inUse).toBe(false);
  });

  it('syncs the edited config when changed during prep', async () => {
    h.onGetAll = () => {
      h.settings.plex.collectionConfigs = [cfg({ name: 'Renamed' })];
    };
    await runLocked();
    expect(h.process).toHaveBeenCalledTimes(1);
    expect(h.process.mock.calls[0][0][0].name).toBe('Renamed');
    expect(internals.apiQueues.get('trakt')?.inUse).toBe(false);
  });
});

describe('immediate sync while the same collection is running', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('reruns once, however many requests arrive mid-run', async () => {
    let release: () => void = () => undefined;
    let runs = 0;
    h.process.mockImplementation(async () => {
      runs++;
      if (runs === 1) await new Promise<void>((r) => (release = r));
      return {};
    });

    const first = S.syncNowOnce('c1');
    await flush();
    await flush();
    expect(runs).toBe(1);

    await S.syncNowOnce('c1');
    await S.syncNowOnce('c1');
    release();
    await first;
    await flush();

    expect(runs).toBe(2);
    expect(internals.apiQueues.get('trakt')?.inUse).toBe(false);
  });

  it('does not rerun for a scheduled tick that lands mid-run', async () => {
    let release: () => void = () => undefined;
    h.process.mockImplementation(
      () => new Promise<void>((r) => (release = () => r()))
    );
    const first = S.syncNowOnce('c1');
    await flush();
    await flush();
    await internals.queueCollectionSync('c1');
    release();
    await first;
    await flush();
    expect(h.process).toHaveBeenCalledTimes(1);
  });

  it('does not rerun when disabled during the run', async () => {
    let release: () => void = () => undefined;
    h.process.mockImplementation(
      () => new Promise<void>((r) => (release = () => r()))
    );
    const first = S.syncNowOnce('c1');
    await flush();
    await flush();
    await S.syncNowOnce('c1');
    h.settings.plex.collectionConfigs = [
      cfg({ customSyncSchedule: { enabled: false } }),
    ];
    release();
    await first;
    await flush();
    expect(h.process).toHaveBeenCalledTimes(1);
  });
});

describe('disable while waiting on the API lock', () => {
  it('skips the sync and releases the lock', async () => {
    const exec = vi.spyOn(internals, 'executeCollectionSync');
    await S.waitForApiAccess('trakt', 'other', 'Other', '2');
    const queued = S.syncNowOnce('c1');
    await new Promise((r) => setTimeout(r, 0));
    expect(h.process).not.toHaveBeenCalled();

    h.settings.plex.collectionConfigs = [
      cfg({ customSyncSchedule: { enabled: false } }),
    ];
    S.releaseApiAccess('trakt');
    await queued;

    expect(exec).not.toHaveBeenCalled();
    expect(h.process).not.toHaveBeenCalled();
    expect(internals.apiQueues.get('trakt')?.inUse).toBe(false);
  });

  it('drops a pending rerun when disabled while waiting', async () => {
    await S.waitForApiAccess('trakt', 'other', 'Other', '2');
    const queued = S.syncNowOnce('c1');
    await new Promise((r) => setTimeout(r, 0));
    await S.syncNowOnce('c1');

    h.settings.plex.collectionConfigs = [
      cfg({ customSyncSchedule: { enabled: false } }),
    ];
    S.releaseApiAccess('trakt');
    await queued;

    const q = internals.libraryQueues.get('1') as { rerun?: Set<string> };
    expect(q.rerun?.has('c1') ?? false).toBe(false);
  });
});
