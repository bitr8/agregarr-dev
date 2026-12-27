import { describe, expect, it } from 'vitest';
import {
  addIncludedMovies,
  countFranchiseChanges,
  parseMovieIds,
  removeIncludedMovie,
  setMovieExcluded,
} from './franchiseOverrides';

describe('parseMovieIds', () => {
  it('reads ids and themoviedb.org links, once each', () => {
    expect(
      parseMovieIds(
        '1196012, https://www.themoviedb.org/movie/9495-the-crow\n603 603'
      )
    ).toEqual({ ids: [1196012, 9495, 603], imdbIds: [], invalid: [] });
  });

  it('reports what it could not read', () => {
    expect(parseMovieIds('abc, https://www.themoviedb.org/tv/1399, 0')).toEqual(
      {
        ids: [],
        imdbIds: [],
        invalid: ['abc', 'https://www.themoviedb.org/tv/1399', '0'],
      }
    );
  });

  it('reads IMDb ids and imdb.com title links, once each', () => {
    expect(
      parseMovieIds(
        'tt0087800 https://www.imdb.com/title/tt0111686/?ref_=fn_al_tt_1, https://m.imdb.com/de/title/TT0087800/ 377'
      )
    ).toEqual({
      ids: [377],
      imdbIds: ['tt0087800', 'tt0111686'],
      invalid: [],
    });
  });

  it('does not take an IMDb name or list link for a movie', () => {
    expect(
      parseMovieIds(
        'https://www.imdb.com/name/nm0000127/ https://www.imdb.com/list/ls000000001/'
      ).invalid
    ).toHaveLength(2);
  });
});

describe('franchise override edits', () => {
  it('unticking saves the movie to the exclude list, ticking removes it again', () => {
    const excluded = setMovieExcluded(undefined, 9888, 9497, true);
    expect(excluded).toEqual({ '9888': { exclude: [9497] } });
    expect(setMovieExcluded(excluded, 9888, 9497, false)).toBeUndefined();
  });

  it('adding a movie takes it off the exclude list', () => {
    const excluded = setMovieExcluded(undefined, 9888, 5, true);
    expect(addIncludedMovies(excluded, 9888, [5, 6])).toEqual({
      '9888': { include: [5, 6] },
    });
  });

  it('removing an added movie leaves the other franchises alone', () => {
    const start = {
      '9888': { include: [5], exclude: [7] },
      '10': { exclude: [100] },
    };
    expect(removeIncludedMovie(start, 9888, 5)).toEqual({
      '9888': { exclude: [7] },
      '10': { exclude: [100] },
    });
    expect(start['9888'].include).toEqual([5]);
  });

  it('counts the changes on one franchise', () => {
    expect(
      countFranchiseChanges({ '9888': { include: [1], exclude: [2, 3] } }, 9888)
    ).toBe(3);
    expect(countFranchiseChanges(null, 9888)).toBe(0);
  });
});
