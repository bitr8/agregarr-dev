import type { TmdbFranchiseSourceData } from '@server/lib/collections/core/types';
import { describe, expect, it, vi } from 'vitest';
import {
  applyFranchiseOverrides,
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

  it('ignores overrides for franchises the sync did not find', async () => {
    const result = await applyFranchiseOverrides(
      map,
      { '12345': { include: [1] } },
      vi.fn()
    );

    expect([...result.keys()]).toEqual([9888, 10]);
  });
});
