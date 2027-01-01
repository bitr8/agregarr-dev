import type { TmdbFranchiseSourceData } from '@server/lib/collections/core/types';
import { describe, expect, it, vi } from 'vitest';
import {
  applyFranchiseOverrides,
  arrangeInSavedOrder,
  normalizeFranchiseOverrides,
} from './franchiseOverrides';

const franchise = (
  franchiseId: number,
  movies: [number, string][]
): TmdbFranchiseSourceData => ({
  franchiseId,
  franchiseName: `Franchise ${franchiseId}`,
  movies: movies.map(([tmdbId, releaseDate]) => ({
    tmdbId,
    title: `Movie ${tmdbId}`,
    releaseDate,
  })),
});

const ids = (data: TmdbFranchiseSourceData | undefined) =>
  data?.movies.map((movie) => movie.tmdbId);

describe('normalizeFranchiseOverrides', () => {
  it('keeps whole positive ids, once each', () => {
    expect(
      normalizeFranchiseOverrides({
        '9888': { include: [5, '6', 5, -1, 2.5, 'x'], exclude: [7] },
      })
    ).toEqual({ '9888': { include: [5, 6], exclude: [7] } });
  });

  it('drops an id from include when it is also excluded', () => {
    expect(
      normalizeFranchiseOverrides({ '1': { include: [5, 6], exclude: [5] } })
    ).toEqual({ '1': { include: [6], exclude: [5] } });
  });

  it('drops bad franchise keys and empty entries', () => {
    expect(
      normalizeFranchiseOverrides({
        abc: { include: [5] },
        '0': { include: [5] },
        '2': { include: [], exclude: [] },
        '3': null,
        '4': { exclude: [8] },
      })
    ).toEqual({ '4': { exclude: [8] } });
  });

  it('keeps an order and a skip, even with nothing added or excluded', () => {
    expect(
      normalizeFranchiseOverrides({
        '1': { order: [3, '2', 3, 0] },
        '2': { skip: true },
        '3': { skip: 'yes', order: [] },
      })
    ).toEqual({ '1': { order: [3, 2] }, '2': { skip: true } });
  });

  it('returns undefined when nothing is left, so a cleared form removes the field', () => {
    expect(normalizeFranchiseOverrides(null)).toBeUndefined();
    expect(normalizeFranchiseOverrides([])).toBeUndefined();
    expect(normalizeFranchiseOverrides({ '1': {} })).toBeUndefined();
  });
});

describe('applyFranchiseOverrides', () => {
  const crow = franchise(9888, [
    [9495, '1994-05-11'],
    [9496, '1996-08-30'],
    [9497, '2000-01-11'],
  ]);
  const other = franchise(10, [
    [100, '2001-01-01'],
    [101, '2002-01-01'],
  ]);
  const map = new Map([
    [crow.franchiseId, crow],
    [other.franchiseId, other],
  ]);

  it('adds included movies in release order and drops excluded ones', async () => {
    const resolve = vi.fn(async (tmdbId: number) => ({
      tmdbId,
      title: 'The Crow',
      releaseDate: '1995-01-01',
    }));

    const result = await applyFranchiseOverrides(
      map,
      { '9888': { include: [1196012], exclude: [9497] } },
      resolve
    );

    expect(ids(result.get(9888))).toEqual([9495, 1196012, 9496]);
    expect(resolve).toHaveBeenCalledWith(1196012);
  });

  it('leaves franchises without overrides and the input map untouched', async () => {
    const result = await applyFranchiseOverrides(
      map,
      { '9888': { exclude: [9495] } },
      vi.fn()
    );

    expect(result.get(10)).toBe(other);
    expect(ids(map.get(9888))).toEqual([9495, 9496, 9497]);
    expect(ids(result.get(9888))).toEqual([9496, 9497]);
  });

  it('lets exclude win and skips ids TMDB already lists', async () => {
    const resolve = vi.fn();

    const result = await applyFranchiseOverrides(
      map,
      { '9888': { include: [9495, 555], exclude: [555] } },
      resolve
    );

    expect(ids(result.get(9888))).toEqual([9495, 9496, 9497]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('keeps an added movie TMDB cannot describe, sorted last', async () => {
    const result = await applyFranchiseOverrides(
      map,
      { '9888': { include: [777] } },
      async () => undefined
    );

    const movies = result.get(9888)?.movies ?? [];
    expect(movies.map((movie) => movie.tmdbId)).toEqual([
      9495, 9496, 9497, 777,
    ]);
    expect(movies[3].title).toBe('TMDB 777');
  });

  it('puts the movies in the saved order, added ones included', async () => {
    const result = await applyFranchiseOverrides(
      map,
      { '9888': { include: [1196012], order: [9497, 1196012, 9495] } },
      async (tmdbId) => ({ tmdbId, title: 'Added', releaseDate: '1995-01-01' })
    );

    expect(ids(result.get(9888))).toEqual([9497, 1196012, 9495, 9496]);
  });

  it('ignores overrides for franchises the sync did not find', async () => {
    const result = await applyFranchiseOverrides(
      map,
      { '12345': { include: [1] } },
      vi.fn()
    );

    expect([...result.keys()]).toEqual([9888, 10]);
  });
});

describe('arrangeInSavedOrder', () => {
  const movie = (tmdbId: number, releaseDate?: string) => ({
    tmdbId,
    title: `Movie ${tmdbId}`,
    releaseDate,
  });
  const order = (movies: { tmdbId: number }[]) =>
    movies.map((entry) => entry.tmdbId);

  it('leaves release order alone without a saved order', () => {
    const movies = [movie(1, '2001-01-01'), movie(2, '2002-01-01')];
    expect(arrangeInSavedOrder(movies, [])).toBe(movies);
  });

  it('slots a movie the order does not list after the last one released before it', () => {
    const movies = [
      movie(1, '1978-10-25'),
      movie(2, '1981-10-30'),
      movie(3, '2007-08-31'),
      movie(4, '2018-10-19'),
    ];
    // The user moved 2018 to the front; 2007 is new since they saved
    expect(order(arrangeInSavedOrder(movies, [4, 1, 2]))).toEqual([4, 1, 2, 3]);
    expect(order(arrangeInSavedOrder(movies, [2, 4, 1]))).toEqual([2, 4, 1, 3]);
    expect(order(arrangeInSavedOrder(movies, [4, 2]))).toEqual([1, 4, 2, 3]);
  });

  it('puts an unlisted movie without a date last and skips ids no longer present', () => {
    expect(
      order(
        arrangeInSavedOrder(
          [movie(1, '2001-01-01'), movie(2, '2002-01-01'), movie(3)],
          [99, 2, 1]
        )
      )
    ).toEqual([2, 1, 3]);
  });
});
