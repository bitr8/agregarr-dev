import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import OverseerrAPI from './overseerr';

const apiWith = (get: (url: string, cfg?: never) => Promise<unknown>) => {
  const api = new OverseerrAPI({ hostname: 'seerr.local', apiKey: 'k' });
  (api as unknown as { axios: { get: typeof get } }).axios = { get };
  return api;
};

describe('OverseerrAPI.getUserWatchlist paging', () => {
  it('fetches every page', async () => {
    const sizes = [20, 20, 20, 5];
    const get = vi.fn(
      async (_url: string, cfg?: { params?: { page?: number } }) => {
        const page = cfg?.params?.page ?? 1;
        return {
          data: {
            page,
            totalPages: 4,
            totalResults: 65,
            results: Array.from({ length: sizes[page - 1] }, (_, i) => ({
              tmdbId: page * 100 + i,
            })),
          },
        };
      }
    );
    const out = await apiWith(get).getUserWatchlist(1);
    expect(out.results).toHaveLength(65);
    expect(out.total).toBe(65);
    expect(get).toHaveBeenCalledTimes(4);
  });

  it('rejects when a later page fails', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        data: { totalPages: 2, totalResults: 21, results: [{ tmdbId: 1 }] },
      })
      .mockRejectedValueOnce(new Error('boom'));
    await expect(apiWith(get).getUserWatchlist(1)).rejects.toThrow(/boom/);
  });
});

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

describe('OverseerrAPI.createRequest serverId', () => {
  const post = async (serverId?: number) => {
    const api = new OverseerrAPI({ hostname: 'seerr.local', apiKey: 'k' });
    const spy = vi.fn().mockResolvedValue({ data: {} });
    (api as unknown as { axios: { post: typeof spy } }).axios = { post: spy };
    await api.createRequest({
      mediaId: 1,
      mediaType: 'movie',
      userId: 2,
      serverId,
    });
    return spy.mock.calls[0][1] as Record<string, unknown>;
  };

  it('omits serverId when none is chosen', async () => {
    expect('serverId' in (await post(undefined))).toBe(false);
  });

  it('sends a chosen server id 0 as 0', async () => {
    expect((await post(0)).serverId).toBe(0);
  });
});
