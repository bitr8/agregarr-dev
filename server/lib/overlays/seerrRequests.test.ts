import type { OverseerrMediaRequest } from '@server/api/overseerr';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from './__fixtures__/seerrRequestList.json';

const mockGetSettings = vi.fn();
vi.mock('@server/lib/settings', () => ({
  getSettings: () => mockGetSettings(),
}));

const mockGetRequests = vi.fn();
vi.mock('@server/api/overseerr', () => ({
  default: class {
    getRequests = mockGetRequests;
  },
}));

import {
  clearSeerrRequestCache,
  fetchAllSeerrRequests,
  getSeerrRequests,
  indexSeerrRequests,
  overlaySeerrIndex,
  readsSeerrFields,
  seerrFieldsFor,
} from './seerrRequests';

const requests = fixture.results as unknown as OverseerrMediaRequest[];
const byTmdb = (tmdbId: number) =>
  requests.find((r) => r.media.tmdbId === tmdbId) as OverseerrMediaRequest;
const index = indexSeerrRequests(requests);
const forShow = (tmdbId: number, seasonNumber?: number) =>
  seerrFieldsFor(index.get(`tv:${tmdbId}`), { mediaType: 'tv', seasonNumber });
const forMovie = (tmdbId: number) =>
  seerrFieldsFor(index.get(`movie:${tmdbId}`), { mediaType: 'movie' });

const clone = (
  base: OverseerrMediaRequest,
  patch: Omit<Partial<OverseerrMediaRequest>, 'media'> & {
    media?: Partial<OverseerrMediaRequest['media']>;
  }
): OverseerrMediaRequest => ({
  ...base,
  ...patch,
  media: { ...base.media, ...patch.media },
});

describe('seerrFieldsFor, from real request records', () => {
  it('reads a partly available show from its seasons', () => {
    expect(forShow(127366)).toMatchObject({
      seerrRequested: true,
      seerrRequestStatus: 'approved',
      seerrRequestedSeasons: [1, 2],
      seerrPendingSeasonCount: 0,
      seerrApprovedSeasonCount: 1,
      seerrMediaStatus: 'available',
    });
  });

  it('gives each season poster its own season status', () => {
    expect(forShow(127366, 1)).toMatchObject({
      seerrRequestStatus: 'completed',
      seerrRequestedSeasons: [1],
      seerrApprovedSeasonCount: 0,
    });
    expect(forShow(127366, 2)).toMatchObject({
      seerrRequestStatus: 'approved',
      seerrApprovedSeasonCount: 1,
    });
  });

  it('says nothing was requested for a season the request does not cover', () => {
    const fields = forShow(127366, 3);
    expect(fields.seerrRequested).toBe(false);
    expect(fields.seerrRequestStatus).toBe('none');
    expect(fields.seerrRequestedSeasons).toEqual([]);
    expect(fields.seerrMediaStatus).toBeUndefined();
    expect(fields.seerr4kMediaStatus).toBeUndefined();
  });

  it('reads a movie from the request status and the media status', () => {
    expect(forMovie(1090869)).toMatchObject({
      seerrRequested: true,
      seerrRequestStatus: 'approved',
      seerrRequestedSeasons: [],
      seerrMediaStatus: 'processing',
    });
    expect(forMovie(1381273).seerrRequestStatus).toBe('completed');
  });

  it('returns the empty answer for a title nobody requested', () => {
    expect(forMovie(1)).toEqual({
      seerrRequested: false,
      seerrRequestStatus: 'none',
      seerrRequestedSeasons: [],
      seerrPendingSeasonCount: 0,
      seerrApprovedSeasonCount: 0,
      seerr4kRequested: false,
      seerr4kRequestStatus: 'none',
      seerr4kRequestedSeasons: [],
      seerr4kPendingSeasonCount: 0,
      seerr4kApprovedSeasonCount: 0,
    });
  });

  it('reads media status 6 and 7 as deleted, as the request list only holds deleted media', () => {
    expect(forShow(94664).seerrMediaStatus).toBe('deleted');
    const six = clone(byTmdb(94664), { media: { status: 6 } });
    expect(seerrFieldsFor([six], { mediaType: 'tv' }).seerrMediaStatus).toBe(
      'deleted'
    );
  });

  it('reports both media statuses when only a 4K request matched', () => {
    const fourKOnly = clone(byTmdb(1090869), {
      is4k: true,
      media: { status: 5, status4k: 3 },
    });
    expect(seerrFieldsFor([fourKOnly], { mediaType: 'movie' })).toMatchObject({
      seerrRequested: false,
      seerrMediaStatus: 'available',
      seerr4kRequested: true,
      seerr4kMediaStatus: 'processing',
    });
  });

  it('gives a season covered only by a 4K request both media statuses', () => {
    const fourK = clone(byTmdb(127366), {
      is4k: true,
      seasons: [{ seasonNumber: 3, status: 2 }],
      media: { status: 5, status4k: 3 },
    });
    expect(
      seerrFieldsFor([byTmdb(127366), fourK], {
        mediaType: 'tv',
        seasonNumber: 3,
      })
    ).toMatchObject({
      seerrRequested: false,
      seerr4kRequested: true,
      seerrMediaStatus: 'available',
      seerr4kMediaStatus: 'processing',
    });
  });

  it('takes each media status from the first covering request that has one', () => {
    const show = byTmdb(127366);
    const first = clone(show, { id: 920 });
    delete (first.media as { status4k?: number }).status4k;
    const second = clone(show, {
      id: 921,
      is4k: true,
      media: { status4k: 5 },
    });

    expect(seerrFieldsFor([first, second], { mediaType: 'tv' })).toMatchObject({
      seerrMediaStatus: 'available',
      seerr4kMediaStatus: 'available',
    });
  });

  it('decides a TV season from the request when it was declined or failed', () => {
    const show = byTmdb(127366);
    const statusOf = (status: number, seasons: [number, number][]) =>
      seerrFieldsFor(
        [
          clone(show, {
            status,
            seasons: seasons.map(([seasonNumber, s]) => ({
              seasonNumber,
              status: s,
            })),
          }),
        ],
        { mediaType: 'tv' }
      );

    expect(statusOf(3, [[1, 2]])).toMatchObject({
      seerrRequestStatus: 'declined',
      seerrRequestedSeasons: [],
    });
    expect(statusOf(4, [[2, 2]])).toMatchObject({
      seerrRequestStatus: 'failed',
      seerrApprovedSeasonCount: 0,
    });
    expect(
      statusOf(2, [
        [1, 5],
        [2, 2],
      ])
    ).toMatchObject({
      seerrRequestStatus: 'approved',
      seerrRequestedSeasons: [1, 2],
      seerrApprovedSeasonCount: 1,
    });
    expect(statusOf(3, [[1, 5]]).seerrRequestStatus).toBe('completed');
  });
});

describe('combining more than one request', () => {
  const movie = byTmdb(1090869);
  const status = (codes: number[]) =>
    seerrFieldsFor(
      codes.map((code, i) => clone(movie, { id: 900 + i, status: code })),
      { mediaType: 'movie' }
    ).seerrRequestStatus;

  it('ranks pending over approved over failed over completed over declined', () => {
    expect(status([3, 5, 4, 2, 1])).toBe('pending');
    expect(status([3, 5, 4, 2])).toBe('approved');
    expect(status([3, 5, 4])).toBe('failed');
    expect(status([3, 5])).toBe('completed');
    expect(status([3])).toBe('declined');
  });

  it('combines per season across requests and leaves declined seasons out', () => {
    const show = byTmdb(127366);
    const first = clone(show, {
      id: 901,
      seasons: [
        { seasonNumber: 1, status: 3 },
        { seasonNumber: 3, status: 3 },
      ],
    });
    const second = clone(show, {
      id: 902,
      seasons: [
        { seasonNumber: 1, status: 5 },
        { seasonNumber: 2, status: 1 },
      ],
    });

    expect(seerrFieldsFor([first, second], { mediaType: 'tv' })).toMatchObject({
      seerrRequestStatus: 'pending',
      seerrRequestedSeasons: [1, 2],
      seerrPendingSeasonCount: 1,
      seerrApprovedSeasonCount: 0,
    });
  });

  it('reports a request that was only declined as requested but not by any season', () => {
    const declined = clone(byTmdb(127366), {
      seasons: [{ seasonNumber: 1, status: 3 }],
      status: 3,
    });
    expect(seerrFieldsFor([declined], { mediaType: 'tv' })).toMatchObject({
      seerrRequested: true,
      seerrRequestStatus: 'declined',
      seerrRequestedSeasons: [],
    });
  });

  it('uses the request status for a TV request with no seasons listed', () => {
    const bare = clone(byTmdb(127366), { seasons: [], status: 1 });
    expect(seerrFieldsFor([bare], { mediaType: 'tv' })).toMatchObject({
      seerrRequestStatus: 'pending',
      seerrRequestedSeasons: [],
      seerrPendingSeasonCount: 0,
    });
    expect(
      seerrFieldsFor([bare], { mediaType: 'tv', seasonNumber: 2 })
        .seerrRequestStatus
    ).toBe('pending');
  });

  it('keeps 4K requests apart from normal ones', () => {
    const withMedia = clone(byTmdb(1090869), { media: { status4k: 2 } });
    const fourK = clone(withMedia, { id: 910, is4k: true, status: 1 });
    const fields = seerrFieldsFor([withMedia, fourK], {
      mediaType: 'movie',
    });

    expect(fields).toMatchObject({
      seerrRequestStatus: 'approved',
      seerrMediaStatus: 'processing',
      seerr4kRequested: true,
      seerr4kRequestStatus: 'pending',
      seerr4kMediaStatus: 'pending',
    });
  });
});

describe('readsSeerrFields', () => {
  it('is true for any seerr field, false otherwise', () => {
    expect(readsSeerrFields(new Set(['title', 'seerr4kRequested']))).toBe(true);
    expect(readsSeerrFields(new Set(['seerrRequestStatus']))).toBe(true);
    expect(readsSeerrFields(new Set(['title', 'daysUntilAction']))).toBe(false);
  });
});

const skipOf = (arg?: { skip: number }) => arg?.skip ?? 0;
const row = (id: number) =>
  clone(byTmdb(1090869), { id, media: { tmdbId: 1000 + id } });
const page = (ids: number[], total: number) => ({
  pageInfo: { pages: 0, pageSize: 100, results: total, page: 0 },
  results: ids.map(row),
});
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('fetchAllSeerrRequests', () => {
  const client = { getRequests: mockGetRequests } as never;
  beforeEach(() => mockGetRequests.mockReset());

  it('reads every page up to the reported total and drops repeats', async () => {
    mockGetRequests
      .mockResolvedValueOnce(page(range(1, 100), 250))
      .mockResolvedValueOnce(page(range(100, 199), 250))
      .mockResolvedValueOnce(page(range(200, 250), 250));

    const result = await fetchAllSeerrRequests(client);

    expect(result.status).toBe('ok');
    expect(result.status === 'ok' && result.requests).toHaveLength(250);
    expect(mockGetRequests.mock.calls.map((c) => c[0])).toEqual([
      { take: 1000, skip: 0, filter: 'all' },
      { take: 1000, skip: 100, filter: 'all' },
      { take: 1000, skip: 200, filter: 'all' },
    ]);
  });

  it('is unreachable when a page comes back empty before the total', async () => {
    mockGetRequests
      .mockResolvedValueOnce(page(range(1, 100), 250))
      .mockResolvedValueOnce(page([], 250));

    expect((await fetchAllSeerrRequests(client)).status).toBe('unreachable');
  });

  it('is unreachable when a short page ends the list early', async () => {
    mockGetRequests
      .mockResolvedValueOnce(page(range(1, 100), 150))
      .mockResolvedValueOnce(page(range(101, 120), 150))
      .mockResolvedValueOnce(page([], 150));

    expect((await fetchAllSeerrRequests(client)).status).toBe('unreachable');
  });

  it('accepts an empty list when the total is zero', async () => {
    mockGetRequests.mockResolvedValueOnce(page([], 0));
    expect(await fetchAllSeerrRequests(client)).toEqual({
      status: 'ok',
      requests: [],
    });
  });

  it('is unreachable when Seerr answers 200 with a web page', async () => {
    mockGetRequests.mockResolvedValue('<!doctype html><html></html>');
    expect(await fetchAllSeerrRequests(client)).toEqual({
      status: 'unreachable',
      hint: 'probably a wrong URL base',
    });
  });

  it.each([
    ['an error object', { error: 'nope' }],
    ['no pageInfo', { results: [] }],
    ['no results array', { pageInfo: { results: 0 } }],
    ['null', null],
  ])('is unreachable on %s', async (_name, body) => {
    mockGetRequests.mockResolvedValue(body);
    expect((await fetchAllSeerrRequests(client)).status).toBe('unreachable');
  });

  it('is unreachable, with a hint, when a request throws', async () => {
    mockGetRequests.mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 401'), {
        response: { status: 401 },
      })
    );
    expect(await fetchAllSeerrRequests(client)).toEqual({
      status: 'unreachable',
      hint: 'check the Seerr API key',
    });
  });

  it('reads a list far past 100 pages', async () => {
    const total = 10_050;
    mockGetRequests.mockImplementation((arg?: { skip: number }) =>
      Promise.resolve(
        page(range(skipOf(arg) + 1, Math.min(skipOf(arg) + 100, total)), total)
      )
    );

    const result = await fetchAllSeerrRequests(client);

    expect(result.status === 'ok' && result.requests).toHaveLength(total);
    expect(mockGetRequests).toHaveBeenCalledTimes(101);
  });

  it('completes against a server that serves fewer rows than asked for', async () => {
    mockGetRequests.mockImplementation((arg?: { skip: number }) =>
      Promise.resolve(page(range(skipOf(arg) + 1, skipOf(arg) + 50), 500))
    );

    const result = await fetchAllSeerrRequests(client);

    expect(result.status === 'ok' && result.requests).toHaveLength(500);
    expect(mockGetRequests).toHaveBeenCalledTimes(10);
  });

  it('reads up to 1000 requests in one call', async () => {
    mockGetRequests.mockResolvedValueOnce(page(range(1, 500), 500));

    const result = await fetchAllSeerrRequests(client);

    expect(result.status === 'ok' && result.requests).toHaveLength(500);
    expect(mockGetRequests).toHaveBeenCalledTimes(1);
  });

  it('completes when a server serves a big first page and then smaller ones', async () => {
    mockGetRequests
      .mockResolvedValueOnce(page(range(1, 500), 1000))
      .mockImplementation((arg?: { skip: number }) =>
        Promise.resolve(page(range(skipOf(arg) + 1, skipOf(arg) + 100), 1000))
      );

    const result = await fetchAllSeerrRequests(client);

    expect(result.status === 'ok' && result.requests).toHaveLength(1000);
    expect(mockGetRequests).toHaveBeenCalledTimes(6);
  });

  it('gives up at the absolute page ceiling', async () => {
    let next = 1;
    mockGetRequests.mockImplementation(() => {
      const ids = range(next, next + 99);
      next += 100;
      return Promise.resolve(page(ids, 1_000_000));
    });

    expect((await fetchAllSeerrRequests(client)).status).toBe('unreachable');
    expect(mockGetRequests).toHaveBeenCalledTimes(1000);
  });

  it('stops a list that reports far fewer rows than it serves', async () => {
    mockGetRequests.mockImplementation((arg?: { skip: number }) =>
      Promise.resolve(page(range(skipOf(arg) + 1, skipOf(arg) + 100), 150))
    );
    // 150 reported: two pages cover it, the cap is 4 so nothing runs away
    const result = await fetchAllSeerrRequests(client);
    expect(result.status).toBe('ok');
    expect(mockGetRequests.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('restarts when a request is deleted between pages, and returns the new list', async () => {
    mockGetRequests
      .mockResolvedValueOnce(page(range(102, 201).reverse(), 201))
      .mockResolvedValueOnce(page(range(1, 100).reverse(), 200))
      .mockResolvedValueOnce(page(range(101, 200).reverse(), 200))
      .mockResolvedValueOnce(page(range(1, 100).reverse(), 200));

    const result = await fetchAllSeerrRequests(client);

    expect(result.status).toBe('ok');
    const ids = (result.status === 'ok' ? result.requests : [])
      .map((r) => r.id)
      .sort((a, b) => a - b);
    expect(ids).toEqual(range(1, 200));
    expect(mockGetRequests.mock.calls.map((c) => c[0].skip)).toEqual([
      0, 100, 0, 100,
    ]);
  });

  it('is unreachable when the total keeps changing', async () => {
    let total = 300;
    mockGetRequests.mockImplementation((arg?: { skip: number }) => {
      const skip = skipOf(arg);
      total += skip === 0 ? 0 : 1;
      return Promise.resolve(page(range(skip + 1, skip + 100), total));
    });

    expect(await fetchAllSeerrRequests(client)).toEqual({
      status: 'unreachable',
      hint: 'the request list changed while it was read',
    });
  });
});

describe('overlaySeerrIndex', () => {
  it.each([
    ['no TMDB ID', { ...row(2), media: { status: 3 } }],
    ['no media', { ...row(2), media: undefined }],
  ])('is unreachable when one request has %s', (_name, bad) => {
    expect(
      overlaySeerrIndex({
        status: 'ok',
        requests: [row(1), bad as unknown as OverseerrMediaRequest],
      })
    ).toEqual({
      status: 'unreachable',
      hint: 'some requests came back without a TMDB ID',
    });
  });

  it('indexes a complete list and passes a failed one through', () => {
    const indexed = overlaySeerrIndex({ status: 'ok', requests: [row(1)] });
    expect(indexed.status === 'ok' && [...indexed.index.keys()]).toEqual([
      'movie:1001',
    ]);
    expect(overlaySeerrIndex({ status: 'unavailable' })).toEqual({
      status: 'unavailable',
    });
  });
});

describe('getSeerrRequests', () => {
  const configured = { overseerr: { hostname: 'seerr', apiKey: 'key' } };

  beforeEach(() => {
    mockGetRequests.mockReset();
    mockGetRequests.mockResolvedValue(page([1, 2], 2));
    mockGetSettings.mockReturnValue(configured);
    clearSeerrRequestCache();
    vi.useRealTimers();
  });

  it('is unavailable, with no call, when Seerr is not configured', async () => {
    mockGetSettings.mockReturnValue({ overseerr: { hostname: 'seerr' } });
    expect(await getSeerrRequests()).toEqual({ status: 'unavailable' });
    expect(mockGetRequests).not.toHaveBeenCalled();
  });

  it('shares one fetch between concurrent and later callers', async () => {
    const [a, b] = await Promise.all([getSeerrRequests(), getSeerrRequests()]);
    await getSeerrRequests();

    expect(a).toBe(b);
    expect(mockGetRequests).toHaveBeenCalledTimes(1);
  });

  it('refreshes on demand and again after ten minutes', async () => {
    vi.useFakeTimers();
    await getSeerrRequests();
    await getSeerrRequests({ refresh: true });
    expect(mockGetRequests).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(9 * 60_000);
    await getSeerrRequests();
    expect(mockGetRequests).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(2 * 60_000);
    await getSeerrRequests();
    expect(mockGetRequests).toHaveBeenCalledTimes(3);
  });

  it('does not keep a failure for the next caller', async () => {
    mockGetRequests.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    expect((await getSeerrRequests()).status).toBe('unreachable');
    expect((await getSeerrRequests()).status).toBe('ok');
    expect(mockGetRequests).toHaveBeenCalledTimes(2);
  });

  it('fetches again when the Seerr settings change', async () => {
    await getSeerrRequests();
    mockGetSettings.mockReturnValue({
      overseerr: { hostname: 'moved', apiKey: 'key' },
    });
    await getSeerrRequests();
    expect(mockGetRequests).toHaveBeenCalledTimes(2);
  });
});
