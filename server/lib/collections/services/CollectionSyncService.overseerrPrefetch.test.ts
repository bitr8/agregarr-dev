import { clearSeerrRequestCache } from '@server/lib/overlays/seerrRequests';
import { beforeEach, expect, it, vi } from 'vitest';
import { collectionSyncService } from './CollectionSyncService';

const { mockGetSettings, mockGetRequests } = vi.hoisted(() => ({
  mockGetSettings: vi.fn(() => ({} as unknown)),
  mockGetRequests: vi.fn(),
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => mockGetSettings(),
}));
vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
vi.mock('@server/api/themoviedb', () => ({ default: class {} }));

vi.mock('@server/api/overseerr', () => ({
  default: class {
    getRequests = mockGetRequests;
  },
}));

const prefetch = () =>
  (
    collectionSyncService as unknown as {
      prefetchOverseerrRequests: () => Promise<{ id: number }[]>;
    }
  ).prefetchOverseerrRequests();

const page = (ids: number[], total: number) => ({
  pageInfo: { pages: 0, pageSize: 100, results: total, page: 0 },
  results: ids.map((id) => ({ id, media: { tmdbId: id }, type: 'movie' })),
});

beforeEach(() => {
  mockGetRequests.mockReset();
  clearSeerrRequestCache();
  mockGetSettings.mockReturnValue({
    overseerr: { hostname: 'seerr', apiKey: 'key' },
  });
});

it('collects every page of requests, not just the first', async () => {
  mockGetRequests
    .mockResolvedValueOnce(
      page(
        Array.from({ length: 100 }, (_, i) => i + 1),
        130
      )
    )
    .mockResolvedValueOnce(
      page(
        Array.from({ length: 30 }, (_, i) => i + 101),
        130
      )
    );

  expect(await prefetch()).toHaveLength(130);
});

it('always reads a fresh list, even when the overlay job just cached one', async () => {
  mockGetRequests.mockResolvedValue(page([1], 1));

  await prefetch();
  await prefetch();

  expect(mockGetRequests).toHaveBeenCalledTimes(2);
});

it.each([
  ['an error', () => mockGetRequests.mockRejectedValueOnce(new Error('down'))],
  ['a web page', () => mockGetRequests.mockResolvedValueOnce('<html></html>')],
])('returns no requests on %s, as before', async (_name, arrange) => {
  arrange();
  expect(await prefetch()).toEqual([]);
});

it('returns no requests, and makes no call, when Seerr is not configured', async () => {
  mockGetSettings.mockReturnValue({});
  expect(await prefetch()).toEqual([]);
  expect(mockGetRequests).not.toHaveBeenCalled();
});
