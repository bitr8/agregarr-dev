import { beforeEach, describe, expect, it, vi } from 'vitest';

const info = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn());
const sync = vi.hoisted(() => ({ running: false, pending: false }));

vi.mock('@server/logger', () => ({
  default: { info, debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    plex: {
      collectionConfigs: ['a', 'b'].map((id, i) => ({
        id,
        libraryId: '1',
        sortOrderHome: i + 1,
        randomizeHomeOrder: true,
      })),
      hubConfigs: [],
    },
    save,
  }),
}));
vi.mock('@server/lib/collectionsSync', () => ({ default: sync }));
vi.mock('@server/lib/collections/plex/HubSyncService', () => ({
  HubSyncService: class {
    syncUnifiedOrdering = vi.fn();
  },
}));
vi.mock('@server/lib/collections/core/CollectionUtilities', () => ({
  getAdminUser: async () => ({ plexToken: 'token' }),
}));
vi.mock('@server/api/plexapi', () => ({ default: class {} }));

import randomizeHomeOrder from './randomizeHomeOrder';

describe('randomizeHomeOrder.run', () => {
  beforeEach(() => {
    info.mockClear();
    save.mockClear();
    sync.running = false;
    sync.pending = false;
  });

  it('runs when invoked from the collections sync that is still marked running', async () => {
    sync.running = true;
    await randomizeHomeOrder.run({ fromCollectionsSync: true });
    expect(info).toHaveBeenCalledWith(
      'Starting Randomize Home Order',
      expect.anything()
    );
  });

  it('still skips the scheduled job while a collections sync is running', async () => {
    sync.running = true;
    await randomizeHomeOrder.run();
    expect(info).not.toHaveBeenCalledWith(
      'Starting Randomize Home Order',
      expect.anything()
    );
  });

  it('writes nothing while a collections sync is pending', async () => {
    sync.pending = true;
    await randomizeHomeOrder.run();
    expect(save).not.toHaveBeenCalled();
  });
});
