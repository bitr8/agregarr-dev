import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  settings: {
    radarr: [] as {
      id: number;
      hostname: string;
      isDefault: boolean;
      is4k: boolean;
      apiKey: string;
    }[],
  },
  buildUrl: vi.fn(),
}));

vi.mock('@server/lib/settings', () => ({ getSettings: () => mocks.settings }));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/api/overseerr', () => ({ default: class {} }));
vi.mock('@server/api/themoviedb', () => ({ default: class {} }));
vi.mock('@server/api/servarr/sonarr', () => ({ default: class {} }));
vi.mock('@server/api/servarr/radarr', () => ({
  default: class {
    static buildUrl = mocks.buildUrl;
  },
}));

import watchlistSync from './watchlistSync';

type Priv = {
  addMovieToRadarr: (...args: unknown[]) => Promise<boolean>;
  isMovieExcluded: () => Promise<boolean>;
};

describe('watchlist sync Radarr server selection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settings.radarr = [
      { id: 0, hostname: 'uhd', isDefault: false, is4k: true, apiKey: 'a' },
      { id: 1, hostname: 'hd', isDefault: true, is4k: false, apiKey: 'b' },
    ];
    vi.spyOn(
      watchlistSync as unknown as Priv,
      'isMovieExcluded'
    ).mockResolvedValue(true);
  });

  const run = (serverId?: number) =>
    (watchlistSync as unknown as Priv).addMovieToRadarr(
      { title: 'T', tmdbId: 1 },
      { radarr: { enabled: true, serverId } },
      [],
      new Set(),
      new Set()
    );

  it('uses the server with id 0 when it is selected', async () => {
    await run(0);
    expect(mocks.buildUrl.mock.calls[0][0].hostname).toBe('uhd');
  });

  it('falls back to the default server when none is selected', async () => {
    await run(undefined);
    expect(mocks.buildUrl.mock.calls[0][0].hostname).toBe('hd');
  });
});
