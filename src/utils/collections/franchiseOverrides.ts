import type { FranchiseOverrides } from '@app/types/collections';

// A TMDB id or themoviedb.org movie link, or an IMDb id or imdb.com title link, per comma, space or line
export const parseMovieIds = (
  text: string
): { ids: number[]; imdbIds: string[]; invalid: string[] } => {
  const ids: number[] = [];
  const imdbIds: string[] = [];
  const invalid: string[] = [];
  for (const token of text.split(/[\s,]+/).filter(Boolean)) {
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
  return { ids, imdbIds, invalid };
};

type Entry = { include: number[]; exclude: number[] };

const update = (
  overrides: FranchiseOverrides | null | undefined,
  franchiseId: number,
  change: (entry: Entry) => Entry
): FranchiseOverrides | undefined => {
  const key = String(franchiseId);
  const current = overrides?.[key];
  const next = change({
    include: [...(current?.include ?? [])],
    exclude: [...(current?.exclude ?? [])],
  });
  const result: FranchiseOverrides = { ...(overrides ?? {}) };
  if (next.include.length === 0 && next.exclude.length === 0) {
    delete result[key];
  } else {
    result[key] = {
      ...(next.include.length > 0 && { include: next.include }),
      ...(next.exclude.length > 0 && { exclude: next.exclude }),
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
  update(overrides, franchiseId, ({ include, exclude }) => ({
    include: without(include, [tmdbId]),
    exclude,
  }));

export const countFranchiseChanges = (
  overrides: FranchiseOverrides | null | undefined,
  franchiseId: number
): number => {
  const entry = overrides?.[String(franchiseId)];
  return (entry?.include?.length ?? 0) + (entry?.exclude?.length ?? 0);
};
