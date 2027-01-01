import type { TmdbFranchiseSourceData } from '@server/lib/collections/core/types';

// Per-collection member changes on a multi-collection config, keyed by the group's id
export interface CollectionMemberOverrides {
  include?: number[];
  exclude?: number[];
  order?: number[]; // the user's arrangement, by TMDB id
  skip?: boolean; // never build this collection
}

export type FranchiseOverrides = Record<string, CollectionMemberOverrides>;

type FranchiseMovie = TmdbFranchiseSourceData['movies'][number];

const toIdList = (value: unknown): number[] => {
  if (!Array.isArray(value)) return [];
  const ids = value
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0);
  return [...new Set(ids)];
};

// Drops bad ids, ids listed in both lists, and empty entries; undefined when nothing is left
export const normalizeFranchiseOverrides = (
  raw: unknown
): FranchiseOverrides | undefined => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const result: FranchiseOverrides = {};
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    const franchiseId = Number(key);
    if (!Number.isInteger(franchiseId) || franchiseId <= 0) continue;
    if (!entry || typeof entry !== 'object') continue;
    const exclude = toIdList((entry as CollectionMemberOverrides).exclude);
    const include = toIdList(
      (entry as CollectionMemberOverrides).include
    ).filter((id) => !exclude.includes(id));
    const order = toIdList((entry as CollectionMemberOverrides).order);
    const skip = (entry as CollectionMemberOverrides).skip === true;
    if (
      include.length === 0 &&
      exclude.length === 0 &&
      order.length === 0 &&
      !skip
    ) {
      continue;
    }
    result[String(franchiseId)] = {
      ...(include.length > 0 && { include }),
      ...(exclude.length > 0 && { exclude }),
      ...(order.length > 0 && { order }),
      ...(skip && { skip }),
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

const byReleaseDate = (a: FranchiseMovie, b: FranchiseMovie): number => {
  const dateA = a.releaseDate || '';
  const dateB = b.releaseDate || '';
  if (!dateA && !dateB) return 0;
  if (!dateA) return 1;
  if (!dateB) return -1;
  return dateA.localeCompare(dateB);
};

/**
 * Movies in the user's saved order. One the order doesn't list (a sequel TMDB added
 * since) goes after the last movie released on or before it, so it lands where
 * release order would put it. Expects the movies in release order.
 */
export const arrangeInSavedOrder = (
  movies: FranchiseMovie[],
  order: readonly number[]
): FranchiseMovie[] => {
  if (order.length === 0) return movies;
  const position = new Map(order.map((id, index) => [id, index]));
  const result = movies
    .filter((movie) => position.has(Number(movie.tmdbId)))
    .sort(
      (a, b) =>
        (position.get(Number(a.tmdbId)) ?? 0) -
        (position.get(Number(b.tmdbId)) ?? 0)
    );
  for (const movie of movies) {
    if (position.has(Number(movie.tmdbId))) continue;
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
 * TMDB's parts plus the user's added movies, minus the excluded ones. Exclude wins.
 * Returns a new map; franchises without overrides are passed through unchanged.
 */
export const applyFranchiseOverrides = async (
  franchiseMap: ReadonlyMap<number, TmdbFranchiseSourceData>,
  overrides: FranchiseOverrides | undefined,
  resolveMovie: (tmdbId: number) => Promise<FranchiseMovie | undefined>
): Promise<Map<number, TmdbFranchiseSourceData>> => {
  const result = new Map(franchiseMap);
  if (!overrides) return result;

  for (const [franchiseId, franchiseData] of franchiseMap) {
    const override = overrides[String(franchiseId)];
    if (!override) continue;
    const exclude = new Set(toIdList(override.exclude));
    const movies = franchiseData.movies.filter(
      (movie) => !exclude.has(Number(movie.tmdbId))
    );
    const present = new Set(movies.map((movie) => Number(movie.tmdbId)));

    for (const tmdbId of toIdList(override.include)) {
      if (exclude.has(tmdbId) || present.has(tmdbId)) continue;
      // An id TMDB can't describe right now still belongs; Plex matching only needs the id
      const movie = (await resolveMovie(tmdbId)) ?? {
        tmdbId,
        title: `TMDB ${tmdbId}`,
      };
      movies.push({ ...movie, tmdbId });
      present.add(tmdbId);
    }

    movies.sort(byReleaseDate);
    result.set(franchiseId, {
      ...franchiseData,
      movies: arrangeInSavedOrder(movies, toIdList(override.order)),
    });
  }

  return result;
};
