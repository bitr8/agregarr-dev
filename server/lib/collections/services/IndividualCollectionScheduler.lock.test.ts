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
vi.mock('@server/lib/collections/core/CollectionUtilities', () => ({
  getAdminUser: async () => {
    settings.plex.collectionConfigs = [];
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
  it('releases the lock when the config is deleted mid-sync', async () => {
    internals.apiQueues = new Map();
    settings.plex.collectionConfigs = [
      { id: 'c1', name: 'C1', type: 'trakt', libraryId: '1' },
    ];
    await S.waitForApiAccess('trakt', 'c1', 'C1', '1');
    expect(internals.apiQueues.get('trakt')?.inUse).toBe(true);

    await internals.executeCollectionSync('c1', 'trakt');

    expect(internals.apiQueues.get('trakt')?.inUse).toBe(false);
  });
});
