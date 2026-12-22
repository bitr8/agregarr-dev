import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getMovie: vi.fn(),
  getTvShow: vi.fn(),
}));

vi.mock('@server/api/imdbRatings', () => ({ default: class {} }));
vi.mock('@server/api/rottentomatoes', () => ({ default: class {} }));
vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getMovie = mocks.getMovie;
    getTvShow = mocks.getTvShow;
  },
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import type { MissingItem } from '@server/lib/collections/core/types';
import type { CollectionConfig } from '@server/lib/settings';
import {
  buildPlaceholderFilterConfig,
  MissingItemFilterService,
} from './MissingItemFilterService';

const movies = [1, 2, 3, 4, 5].map((tmdbId) => ({
  tmdbId,
  title: `Movie ${tmdbId}`,
  year: 2020,
  mediaType: 'movie',
})) as MissingItem[];

// tmdbId -> runtime (undefined/null/0 = unknown)
const runtimes: Record<number, number | null | undefined> = {
  1: 12,
  2: 40,
  3: 41,
  4: null,
  5: 0,
};

function makeConfig(overrides: Partial<CollectionConfig>): CollectionConfig {
  return {
    id: 'c',
    name: 'C',
    type: 'tmdb',
    subtype: 'popular',
    libraryId: '1',
    libraryName: 'Movies',
    searchMissingMovies: true,
    searchMissingTV: true,
    ...overrides,
  } as CollectionConfig;
}

describe('minimumRuntime', () => {
  beforeEach(() => {
    mocks.getMovie.mockReset();
    mocks.getTvShow.mockReset();
    mocks.getMovie.mockImplementation(async ({ movieId }) => ({
      runtime: runtimes[movieId],
      genres: [{ id: 99 }],
    }));
    mocks.getTvShow.mockResolvedValue({ genres: [], episode_run_time: [5] });
  });

  async function run(
    overrides: Partial<CollectionConfig>,
    items: MissingItem[] = movies
  ) {
    return new MissingItemFilterService().filterMissingItems(
      items,
      makeConfig(overrides),
      'test'
    );
  }

  it.each([
    ['unset', {}],
    ['explicit 0', { minimumRuntime: 0 }],
  ])('%s makes no TMDB call and drops nothing', async (_n, cfg) => {
    const res = await run(cfg);
    expect(res.filteredItems.map((i) => i.tmdbId)).toEqual([1, 2, 3, 4, 5]);
    expect(res.shortRuntimeItems).toEqual([]);
    expect(mocks.getMovie).not.toHaveBeenCalled();
  });

  it('skips movies below the minimum and keeps those at or above it', async () => {
    const res = await run({ minimumRuntime: 41 });
    expect(res.shortRuntimeItems).toEqual(['Movie 1', 'Movie 2']);
    expect(res.filteredItems.map((i) => i.tmdbId)).toEqual([3, 4, 5]);
  });

  it('keeps movies whose runtime is unknown (null or 0)', async () => {
    const res = await run({ minimumRuntime: 90 });
    expect(res.filteredItems.map((i) => i.tmdbId)).toEqual([4, 5]);
  });

  it('keeps the movie when the TMDB fetch fails', async () => {
    mocks.getMovie.mockRejectedValue(new Error('boom'));
    const res = await run({ minimumRuntime: 90 });
    expect(res.filteredItems).toHaveLength(5);
    expect(res.shortRuntimeItems).toEqual([]);
  });

  it('makes one TMDB attempt per movie when the fetch fails and the genre filter is on', async () => {
    mocks.getMovie
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ runtime: 5, genres: [] });
    const res = await run(
      {
        minimumRuntime: 90,
        filterSettings: { genres: { mode: 'exclude', values: [1234] } },
      } as Partial<CollectionConfig>,
      [movies[0]]
    );
    expect(mocks.getMovie).toHaveBeenCalledTimes(1);
    expect(res.filteredItems).toHaveLength(1);
    expect(res.shortRuntimeItems).toEqual([]);
  });

  it('does not touch TV shows', async () => {
    const tv = [
      { tmdbId: 9, title: 'Show 9', year: 2020, mediaType: 'tv' },
    ] as MissingItem[];
    const res = await run({ minimumRuntime: 90 }, tv);
    expect(res.filteredItems).toHaveLength(1);
    expect(mocks.getMovie).not.toHaveBeenCalled();
    expect(mocks.getTvShow).not.toHaveBeenCalled();
  });

  it('fetches TMDB details once per movie when genre and runtime filters are both set', async () => {
    const res = await run({
      minimumRuntime: 41,
      filterSettings: { genres: { mode: 'exclude', values: [1234] } },
    } as Partial<CollectionConfig>);
    expect(res.filteredItems.map((i) => i.tmdbId)).toEqual([3, 4, 5]);
    expect(mocks.getMovie).toHaveBeenCalledTimes(movies.length);
  });

  it('is not applied to placeholder filtering', () => {
    expect(
      buildPlaceholderFilterConfig(makeConfig({ minimumRuntime: 90 }))
        .minimumRuntime
    ).toBe(0);
  });
});
