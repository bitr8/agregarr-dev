import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  getUserWatchlist: vi.fn(),
  save: vi.fn(),
}));

vi.mock('@server/lib/settings', () => ({ getSettings: () => mocks.settings }));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/api/themoviedb', () => ({ default: class {} }));
vi.mock('@server/api/servarr/sonarr', () => ({ default: class {} }));
vi.mock('@server/api/servarr/radarr', () => ({
  default: class {
    static buildUrl = vi.fn();
    getMovies = vi.fn().mockResolvedValue([]);
    getExclusions = vi.fn().mockResolvedValue([]);
  },
}));
vi.mock('@server/api/overseerr', () => ({
  default: class {
    getUsers = vi.fn().mockResolvedValue({
      results: [
        { id: 1, displayName: 'Admin' },
        { id: 2, displayName: 'Guest' },
      ],
    });
    getUserWatchlist = mocks.getUserWatchlist;
  },
}));

import watchlistSync from './watchlistSync';

const lastSyncAt = new Date('2020-01-01');

describe('watchlist sync error reporting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settings = {
      overseerr: { hostname: 'seerr.local' },
      radarr: [{ id: 0, hostname: 'r', isDefault: true, is4k: false }],
      sonarr: [],
      save: mocks.save,
      watchlistSync: {
        enableOwner: true,
        enableUsers: true,
        radarr: { enabled: true },
        lastSyncAt,
      },
    };
  });

  const sync = () => mocks.settings.watchlistSync as Record<string, unknown>;

  it('keeps lastSyncAt and records the error when every user fails', async () => {
    mocks.getUserWatchlist.mockRejectedValue(new Error('down'));
    await watchlistSync.run();
    expect(sync().lastSyncAt).toBe(lastSyncAt);
    expect(sync().lastSyncError).toMatch(/2 user\(s\).*Admin: down/);
  });

  it('advances lastSyncAt and keeps the error on a partial failure', async () => {
    mocks.getUserWatchlist
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ results: [], total: 0 });
    await watchlistSync.run();
    expect(sync().lastSyncAt).not.toBe(lastSyncAt);
    expect(sync().lastSyncError).toMatch(/1 user\(s\)/);
  });

  it('clears the error when every user succeeds', async () => {
    mocks.getUserWatchlist.mockResolvedValue({ results: [], total: 0 });
    sync().lastSyncError = 'old';
    await watchlistSync.run();
    expect(sync().lastSyncError).toBeUndefined();
  });
});
