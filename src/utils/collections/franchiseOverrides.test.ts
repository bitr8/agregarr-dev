import { describe, expect, it } from 'vitest';
import {
  addIncludedMovies,
  arrangeFranchiseMovies,
  countFranchiseChanges,
  movedMovieIds,
  parseMovieIds,
  removeIncludedMovie,
  setFranchiseOrder,
  setFranchiseSkipped,
  setMovieExcluded,
} from './franchiseOverrides';

describe('parseMovieIds', () => {
  it('reads ids and themoviedb.org links, once each', () => {
    expect(
      parseMovieIds(
        '1196012, https://www.themoviedb.org/movie/9495-the-crow\n603 603'
      )
    ).toEqual({
      ids: [1196012, 9495, 603],
      imdbIds: [],
      collectionIds: [],
      invalid: [],
    });
  });

  it('reports what it could not read', () => {
    expect(parseMovieIds('abc, https://www.themoviedb.org/tv/1399, 0')).toEqual(
      {
        ids: [],
        imdbIds: [],
        collectionIds: [],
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
      collectionIds: [],
      invalid: [],
    });
  });

  it('reads themoviedb.org collection links, once each, apart from movie ids', () => {
    expect(
      parseMovieIds(
        'https://www.themoviedb.org/collection/126209-rob-zombie-s-halloween-collection themoviedb.org/collection/126209 2082'
      )
    ).toEqual({
      ids: [2082],
      imdbIds: [],
      collectionIds: [126209],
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

  it('removing an added movie takes it out of the saved order too', () => {
    expect(
      removeIncludedMovie(
        { '9888': { include: [5], order: [5, 1, 2] } },
        9888,
        5
      )
    ).toEqual({ '9888': { order: [1, 2] } });
  });

  it('counts the changes on one franchise', () => {
    expect(
      countFranchiseChanges({ '9888': { include: [1], exclude: [2, 3] } }, 9888)
    ).toBe(3);
    expect(
      countFranchiseChanges({ '9888': { order: [3, 1, 2], skip: true } }, 9888)
    ).toBe(2);
    expect(countFranchiseChanges(null, 9888)).toBe(0);
  });

  it('keeps the order and the skip through other edits, and clears them', () => {
    const ordered = setFranchiseOrder(undefined, 9888, [3, 1, 2]);
    const skipped = setFranchiseSkipped(ordered, 9888, true);
    const edited = setMovieExcluded(skipped, 9888, 2, true);
    expect(edited).toEqual({
      '9888': { exclude: [2], order: [3, 1, 2], skip: true },
    });
    const cleared = setFranchiseSkipped(
      setFranchiseOrder(setMovieExcluded(edited, 9888, 2, false), 9888, []),
      9888,
      false
    );
    expect(cleared).toBeUndefined();
  });
});

describe('arrangeFranchiseMovies', () => {
  const movies = [
    { id: 4, releaseDate: '2018-10-19' },
    { id: 1, releaseDate: '1978-10-25' },
    { id: 9 },
    { id: 3, releaseDate: '2007-08-31' },
    { id: 2, releaseDate: '1981-10-30' },
  ];
  const ids = (list: { id: number }[]) => list.map((movie) => movie.id);

  it('uses release order, undated last, without a saved order', () => {
    expect(ids(arrangeFranchiseMovies(movies))).toEqual([1, 2, 3, 4, 9]);
  });

  it('follows the saved order and slots unlisted movies in by release date', () => {
    expect(ids(arrangeFranchiseMovies(movies, [4, 1, 2]))).toEqual([
      4, 1, 2, 3, 9,
    ]);
    expect(ids(arrangeFranchiseMovies(movies, [4, 2]))).toEqual([
      1, 4, 2, 3, 9,
    ]);
  });
});

describe('movedMovieIds', () => {
  const films = [
    { id: 1, releaseDate: '1978-10-25' },
    { id: 2, releaseDate: '1981-10-30' },
    { id: 3, releaseDate: '1982-10-22' },
    { id: 4, releaseDate: '2007-08-31' },
  ];
  const pick = (...ids: number[]) =>
    ids.map((id) => films.find((film) => film.id === id) ?? films[0]);

  it('marks nothing in release order', () => {
    expect(Array.from(movedMovieIds(films))).toEqual([]);
  });

  it('marks only the movie that was dragged', () => {
    expect(Array.from(movedMovieIds(pick(4, 1, 2, 3)))).toEqual([4]);
    expect(Array.from(movedMovieIds(pick(1, 3, 2, 4))).length).toBe(1);
    expect(Array.from(movedMovieIds(pick(2, 3, 4, 1)))).toEqual([1]);
  });
});
