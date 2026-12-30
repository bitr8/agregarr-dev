import type { FranchiseOverrides } from '@app/types/collections';

// A TMDB id or themoviedb.org movie link, an IMDb id or imdb.com title link,
// or a themoviedb.org collection link for all its movies, per comma, space or line
export const parseMovieIds = (
  text: string
): {
  ids: number[];
  imdbIds: string[];
  collectionIds: number[];
  invalid: string[];
} => {
  const ids: number[] = [];
  const imdbIds: string[] = [];
  const collectionIds: number[] = [];
  const invalid: string[] = [];
  for (const token of text.split(/[\s,]+/).filter(Boolean)) {
    const collectionId = Number(
      /themoviedb\.org\/collection\/(\d+)/i.exec(token)?.[1]
    );
    if (collectionId > 0) {
      if (!collectionIds.includes(collectionId)) {
        collectionIds.push(collectionId);
      }
      continue;
    }
    const imdbId =
      /^(?:\S*imdb\.com\/(?:[a-z-]+\/)?title\/)?(tt\d+)(?:[/?#]\S*)?$/i
        .exec(token)?.[1]
        ?.toLowerCase();
    if (imdbId) {
      if (!imdbIds.includes(imdbId)) imdbIds.push(imdbId);
      continue;
    }
    const match = /^\d+$/.test(token)
      ? token
      : /themoviedb\.org\/movie\/(\d+)/i.exec(token)?.[1];
    const id = Number(match);
    if (match && Number.isInteger(id) && id > 0) {
      if (!ids.includes(id)) ids.push(id);
    } else {
      invalid.push(token);
    }
  }
  return { ids, imdbIds, collectionIds, invalid };
};

type Entry = {
  include: number[];
  exclude: number[];
  order: number[];
  skip: boolean;
};

const update = (
  overrides: FranchiseOverrides | null | undefined,
  franchiseId: number,
  change: (entry: Entry) => Partial<Entry>
): FranchiseOverrides | undefined => {
  const key = String(franchiseId);
  const current = overrides?.[key];
  const before: Entry = {
    include: [...(current?.include ?? [])],
    exclude: [...(current?.exclude ?? [])],
    order: [...(current?.order ?? [])],
    skip: current?.skip === true,
  };
  const next = { ...before, ...change(before) };
  const result: FranchiseOverrides = { ...(overrides ?? {}) };
  if (
    next.include.length === 0 &&
    next.exclude.length === 0 &&
    next.order.length === 0 &&
    !next.skip
  ) {
    delete result[key];
  } else {
    result[key] = {
      ...(next.include.length > 0 && { include: next.include }),
      ...(next.exclude.length > 0 && { exclude: next.exclude }),
      ...(next.order.length > 0 && { order: next.order }),
      ...(next.skip && { skip: true }),
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

const without = (list: number[], ids: number[]) =>
  list.filter((id) => !ids.includes(id));

// Unticking saves the id to the exclude list, so the next sync doesn't add it back
export const setMovieExcluded = (
  overrides: FranchiseOverrides | null | undefined,
  franchiseId: number,
  tmdbId: number,
  excluded: boolean
): FranchiseOverrides | undefined =>
  update(overrides, franchiseId, ({ include, exclude }) => ({
    include: without(include, [tmdbId]),
    exclude: excluded
      ? [...without(exclude, [tmdbId]), tmdbId]
      : without(exclude, [tmdbId]),
  }));

export const addIncludedMovies = (
  overrides: FranchiseOverrides | null | undefined,
  franchiseId: number,
  tmdbIds: number[]
): FranchiseOverrides | undefined =>
  update(overrides, franchiseId, ({ include, exclude }) => ({
    include: [...without(include, tmdbIds), ...tmdbIds],
    exclude: without(exclude, tmdbIds),
  }));

export const removeIncludedMovie = (
  overrides: FranchiseOverrides | null | undefined,
  franchiseId: number,
  tmdbId: number
): FranchiseOverrides | undefined =>
  update(overrides, franchiseId, ({ include, order }) => ({
    include: without(include, [tmdbId]),
    // Added again later, it goes by release date, not its old spot
    order: without(order, [tmdbId]),
  }));

// An empty order means release order
export const setFranchiseOrder = (
  overrides: FranchiseOverrides | null | undefined,
  franchiseId: number,
  order: number[]
): FranchiseOverrides | undefined =>
  update(overrides, franchiseId, () => ({ order: [...order] }));

export const setFranchiseSkipped = (
  overrides: FranchiseOverrides | null | undefined,
  franchiseId: number,
  skip: boolean
): FranchiseOverrides | undefined =>
  update(overrides, franchiseId, () => ({ skip }));

// Each added or excluded movie counts, and a saved order or a skip counts once
export const countFranchiseChanges = (
  overrides: FranchiseOverrides | null | undefined,
  franchiseId: number
): number => {
  const entry = overrides?.[String(franchiseId)];
  return (
    (entry?.include?.length ?? 0) +
    (entry?.exclude?.length ?? 0) +
    (entry?.order?.length ? 1 : 0) +
    (entry?.skip ? 1 : 0)
  );
};

const byReleaseDate = (
  a: { releaseDate?: string },
  b: { releaseDate?: string }
): number => {
  if (!a.releaseDate && !b.releaseDate) return 0;
  if (!a.releaseDate) return 1;
  if (!b.releaseDate) return -1;
  return a.releaseDate.localeCompare(b.releaseDate);
};

/**
 * The order the sync gives a franchise's movies (the server's arrangeInSavedOrder):
 * release order, or the saved order with any unlisted movie after the last one
 * released on or before it.
 */
export const arrangeFranchiseMovies = <
  T extends { id: number; releaseDate?: string }
>(
  movies: readonly T[],
  order: readonly number[] = []
): T[] => {
  const byDate = [...movies].sort(byReleaseDate);
  if (order.length === 0) return byDate;
  const position = new Map(order.map((id, index) => [id, index]));
  const result = byDate
    .filter((movie) => position.has(movie.id))
    .sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
  for (const movie of byDate) {
    if (position.has(movie.id)) continue;
    const date = movie.releaseDate;
    let at = date ? 0 : result.length;
    if (date) {
      result.forEach((placed, index) => {
        if (placed.releaseDate && placed.releaseDate <= date) at = index + 1;
      });
    }
    result.splice(at, 0, movie);
  }
  return result;
};

/**
 * The movies you moved: the ones outside the longest run of the arrangement still
 * in release order, so dragging one movie marks that movie, not the ones it passed.
 */
export const movedMovieIds = <T extends { id: number; releaseDate?: string }>(
  arranged: readonly T[]
): Set<number> => {
  const rank = new Map(
    [...arranged].sort(byReleaseDate).map((movie, index) => [movie.id, index])
  );
  const ranks = arranged.map((movie) => rank.get(movie.id) ?? 0);
  const runLength = ranks.map(() => 1);
  const previous = ranks.map(() => -1);
  let end = -1;
  ranks.forEach((value, i) => {
    for (let j = 0; j < i; j++) {
      if (ranks[j] < value && runLength[j] + 1 > runLength[i]) {
        runLength[i] = runLength[j] + 1;
        previous[i] = j;
      }
    }
    if (end < 0 || runLength[i] > runLength[end]) end = i;
  });
  const inRun = new Set<number>();
  for (let i = end; i >= 0; i = previous[i]) inRun.add(arranged[i].id);
  return new Set(
    arranged.filter((movie) => !inRun.has(movie.id)).map((movie) => movie.id)
  );
};
