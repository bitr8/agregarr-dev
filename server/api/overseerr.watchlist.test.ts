import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import OverseerrAPI from './overseerr';

const apiWith = (get: () => Promise<unknown>) => {
  const api = new OverseerrAPI({ hostname: 'seerr.local', apiKey: 'k' });
  (api as unknown as { axios: { get: typeof get } }).axios = { get };
  return api;
};

describe('OverseerrAPI.getUserWatchlist', () => {
  it('returns the watchlist on success', async () => {
    const api = apiWith(async () => ({
      data: { results: [{ tmdbId: 1 }], totalResults: 1 },
    }));
    await expect(api.getUserWatchlist(1)).resolves.toEqual({
      results: [{ tmdbId: 1 }],
      total: 1,
    });
  });

  it('rejects instead of reporting an empty watchlist when the fetch fails', async () => {
    const api = apiWith(async () => {
      throw new Error('connect ECONNREFUSED');
    });
    await expect(api.getUserWatchlist(1)).rejects.toThrow(/ECONNREFUSED/);
  });
});
