import path from 'path';

interface LibraryItem {
  ratingKey: string;
  editionTitle?: string;
  Guid?: { id: string }[];
}

export interface EditionRepointUpdate {
  relativePath: string;
  pendingRealRatingKey: string;
  editionRatingKey?: string;
}

const PLACEHOLDER_EDITIONS = new Set(['trailer', 'placeholder', 'coming soon']);

export function isPlaceholderEdition(editionTitle?: string): boolean {
  return PLACEHOLDER_EDITIONS.has(editionTitle?.toLowerCase().trim() ?? '');
}

/**
 * Decide the DB update when discovery sees real content for an edition
 * placeholder. Returns null when the matched item is our placeholder edition
 * and no single real item exists (download reported before Plex has the show).
 */
export function resolveEditionRepoint(
  libraryPath: string,
  markerPlaceholderPath: string,
  tmdbId: number,
  plexItem: { ratingKey: string; editionTitle?: string },
  libraryItems: LibraryItem[] = []
): EditionRepointUpdate | null {
  let realRatingKey = plexItem.ratingKey;
  if (isPlaceholderEdition(plexItem.editionTitle)) {
    const tmdbGuid = `tmdb://${tmdbId}`;
    const real = libraryItems.filter(
      (i) =>
        !isPlaceholderEdition(i.editionTitle) &&
        i.Guid?.some((g) => g.id === tmdbGuid)
    );
    if (real.length !== 1) return null;
    realRatingKey = real[0].ratingKey;
  }

  return {
    // DB rows store paths relative to the library root
    relativePath: path.relative(libraryPath, markerPlaceholderPath),
    pendingRealRatingKey: realRatingKey,
    editionRatingKey: findTrailerEditionRatingKey(libraryItems, tmdbId),
  };
}

/** The single Trailer edition carrying this TMDB id, or undefined if none or ambiguous. */
export function findTrailerEditionRatingKey(
  libraryItems: LibraryItem[] = [],
  tmdbId: number
): string | undefined {
  const tmdbGuid = `tmdb://${tmdbId}`;
  const editions = libraryItems.filter(
    (i) =>
      i.editionTitle?.toLowerCase() === 'trailer' &&
      i.Guid?.some((g) => g.id === tmdbGuid)
  );
  return editions.length === 1 ? editions[0].ratingKey : undefined;
}
