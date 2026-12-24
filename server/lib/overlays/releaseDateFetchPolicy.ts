import {
  SEASON_PREMIERE_FIELDS,
  SEASON_RELEASE_DATE_FIELDS,
} from './releaseDateContext';
import { SONARR_EPISODE_SUMMARY_FIELDS } from './sonarrEpisodeSummary';

/**
 * Context fields whose values are produced by fetchReleaseDateInfo (TMDB, with a
 * Sonarr fallback for TV). If a library's enabled overlays require any of these,
 * a transient failure of that fetch must skip the item rather than re-render
 * without the field - which would strip a date-driven overlay (fork#35).
 */
export const RELEASE_DATE_CONTEXT_FIELDS = [
  'releaseDate',
  'isEstimatedReleaseDate',
  'theatricalReleaseDate',
  'digitalReleaseDate',
  'physicalReleaseDate',
  'daysSinceTheatricalRelease',
  'daysSinceDigitalRelease',
  'daysSincePhysicalRelease',
  'daysSinceHomeRelease',
  'releaseDateSource',
  'daysUntilRelease',
  'daysAgo',
  'nextEpisodeAirDate',
  'daysUntilNextEpisode',
  'nextSeasonAirDate',
  'daysUntilNextSeason',
  'daysAgoNextSeason',
  // For show-level items these come only from fetchReleaseDateInfo, so a
  // "Next: S{seasonNumber}E{episodeNumber}" overlay still strips on a transient
  // failure without them. Matches the pre-existing "needs release-date" check.
  'seasonNumber',
  'episodeNumber',
] as const;

/**
 * Decide whether a transient release-date fetch failure should skip overlay
 * application for an item.
 *
 * Mirrors the scoping of the IMDb `criticalApiFailed` guard: skip only when the
 * library's overlays actually depend on a release-date field (or when the
 * required-field set is unknown, staying conservative). Skipping on every
 * date-API blip would invert fork#35 - a genuinely date-less show would never
 * clear a stale countdown, and unrelated base-poster / quality-badge updates
 * would be blocked for that item on any TMDB hiccup.
 *
 * @param requiredFields - The library's required context fields, or undefined
 *   when not yet computed (treated as "could need it").
 */
export function shouldSkipOnReleaseDateFetchFailure(
  requiredFields: Set<string> | undefined
): boolean {
  if (!requiredFields) {
    return true;
  }
  return [
    ...RELEASE_DATE_CONTEXT_FIELDS,
    ...SONARR_EPISODE_SUMMARY_FIELDS,
  ].some((field) => requiredFields.has(field));
}

/** Whether Sonarr's premiere list should source daysAgoNextSeason and a show's or season's releaseDate; undefined fields = could need it. */
export function usesSonarrPremiere(
  requiredFields: ReadonlySet<string> | undefined
): boolean {
  return (
    !requiredFields ||
    ['daysAgoNextSeason', 'releaseDate', 'daysUntilRelease', 'daysAgo'].some(
      (field) => requiredFields.has(field)
    )
  );
}

/** Whether a library reads any Sonarr episode-list field; undefined fields = could need it. */
export function usesSonarrEpisodeSummary(
  requiredFields: ReadonlySet<string> | undefined
): boolean {
  return (
    !requiredFields ||
    SONARR_EPISODE_SUMMARY_FIELDS.some((field) => requiredFields.has(field))
  );
}

const SONARR_NEXT_EPISODE_FIELDS = [
  'nextEpisodeDownloaded',
  'nextSeasonDownloaded',
  'nextEpisodeAirDate',
  'daysUntilNextEpisode',
  'nextSeasonAirDate',
  'daysUntilNextSeason',
  'daysAgoNextSeason',
  'seasonNumber',
  'episodeNumber',
  'releaseDate',
  'daysUntilRelease',
  'daysAgo',
];

/** Whether a library reads a field resolved from Sonarr's next-episode lookup; undefined fields = could need it. */
export function usesSonarrNextEpisode(
  requiredFields: ReadonlySet<string> | undefined
): boolean {
  return (
    !requiredFields ||
    SONARR_NEXT_EPISODE_FIELDS.some((field) => requiredFields.has(field))
  );
}

const DOWNLOADED_FLAGS = ['nextEpisodeDownloaded', 'nextSeasonDownloaded'];

/** Whether the per-show episode list is needed; the downloaded flags alone only need it for shows with an upcoming episode. */
export function needsSonarrEpisodeList(
  requiredFields: ReadonlySet<string> | undefined,
  hasUpcomingEpisode: boolean
): boolean {
  if (!requiredFields) return true;
  const used = SONARR_EPISODE_SUMMARY_FIELDS.filter((f) =>
    requiredFields.has(f)
  );
  if (used.length === 0) return false;
  return !used.every((f) => DOWNLOADED_FLAGS.includes(f)) || hasUpcomingEpisode;
}

/** The date fields a real season's templates read from its show's lookups, which they gate; undefined when they read none. */
export function ownSeasonDateFields(
  templateFields: ReadonlySet<string>
): Set<string> | undefined {
  const fields = [...SEASON_RELEASE_DATE_FIELDS, ...DOWNLOADED_FLAGS].filter(
    (field) => templateFields.has(field)
  );
  return fields.length > 0 ? new Set(fields) : undefined;
}

/** Whether a season reads nothing but its premiere, which TMDB can answer without Sonarr. */
export function readsOnlySeasonPremiere(fields: ReadonlySet<string>): boolean {
  const premiereFields: readonly string[] = SEASON_PREMIERE_FIELDS;
  return [...fields].every((field) => premiereFields.includes(field));
}
