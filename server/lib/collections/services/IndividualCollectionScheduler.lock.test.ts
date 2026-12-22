import { describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({
  plex: { collectionConfigs: [] as Record<string, unknown>[] },
  setCollectionSyncError: vi.fn(),
}));

vi.mock('@server/api/plexapi', () => ({ default: class {} }));
vi.mock('./CollectionSyncService', () => ({ collectionSyncService: {} }));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', async () => {
  const actual = await vi.importActual<object>('@server/lib/settings');
  return { ...actual, getSettings: () => settings };
});
const midSync = vi.hoisted(() => ({ edit: (): void => undefined }));
vi.mock('@server/lib/collections/core/CollectionUtilities', () => ({
  getAdminUser: async () => {
    midSync.edit();
    return null;
  },
}));

import { IndividualCollectionScheduler as S } from './IndividualCollectionScheduler';

type Internals = {
  executeCollectionSync: (id: string, apiType: string) => Promise<void>;
  apiQueues: Map<string, { inUse: boolean }>;
};
const internals = S as unknown as Internals;

describe('IndividualCollectionScheduler API lock', () => {
  const run = async (edit: () => void) => {
    internals.apiQueues = new Map();
    settings.plex.collectionConfigs = [
      { id: 'c1', name: 'C1', type: 'trakt', libraryId: '1' },
    ];
    midSync.edit = edit;
    await S.waitForApiAccess('trakt', 'c1', 'C1', '1');
    expect(internals.apiQueues.get('trakt')?.inUse).toBe(true);
    await internals.executeCollectionSync('c1', 'trakt');
  };

  it('releases the lock when the config is deleted mid-sync', async () => {
    await run(() => {
      settings.plex.collectionConfigs = [];
    });
    expect(internals.apiQueues.get('trakt')?.inUse).toBe(false);
  });

  it('releases the held lock, not the new type, when retyped mid-sync', async () => {
    await run(() => {
      settings.plex.collectionConfigs[0].type = 'mdblist';
    });
    expect(internals.apiQueues.get('trakt')?.inUse).toBe(false);
    expect(internals.apiQueues.get('mdblist')).toBeUndefined();
  });
});
