import {
  calculateDaysSince,
  determineReleaseDate,
  extractReleaseDates,
  isAirDateUpcoming,
  isDateInFuture,
  toServerCalendarDate,
} from '@server/utils/dateHelpers';
import { omit } from 'lodash';
import type { ReleaseDateInfo } from './OverlayContextBuilder';
import type { OverlayRenderContext } from './OverlayTemplateRenderer';

export interface RadarrReleaseDates {
  radarrDigitalRelease?: string;
  radarrPhysicalRelease?: string;
}

const dateOnly = (d: string | undefined) => d?.split('T')[0];

function homeReleaseSource(
  digital: string | undefined,
  physical: string | undefined
): ReleaseDateInfo['releaseSource'] {
  if (digital && physical) {
    return new Date(digital) < new Date(physical) ? 'digital' : 'physical';
  }
  return digital ? 'digital' : physical ? 'physical' : undefined;
}

/**
 * Movie release info from TMDB's per-country release_dates block, with the
 * per-type dates (region-preferred, global earliest as fallback) kept alongside
 * the resolved releaseDate. Shared by the live and the prefetch producers.
 */
export function movieReleaseInfoFromTmdb(
  results: Parameters<typeof extractReleaseDates>[0],
  region: string
): ReleaseDateInfo | undefined {
  const extracted = extractReleaseDates(results, region);
  const determined = determineReleaseDate(
    extracted.digitalRelease,
    extracted.physicalRelease,
    extracted.inCinemas
  );
  if (!determined) return undefined;
  return {
    releaseDate: determined.releaseDate,
    isEstimated: determined.isEstimated,
    theatricalRelease: dateOnly(extracted.inCinemas),
    digitalRelease: dateOnly(extracted.digitalRelease),
    physicalRelease: dateOnly(extracted.physicalRelease),
    releaseSource:
      homeReleaseSource(extracted.digitalRelease, extracted.physicalRelease) ??
      'estimate',
  };
}

// Radarr is the source of truth for a placeholder's date: its digital or
// physical date wins over TMDB's region-preferred guess, per type.
export function preferRadarrReleaseDate(
  info: ReleaseDateInfo | undefined,
  radarr: RadarrReleaseDates
): ReleaseDateInfo | undefined {
  const fromRadarr = determineReleaseDate(
    radarr.radarrDigitalRelease,
    radarr.radarrPhysicalRelease
  );
  if (!fromRadarr) return info;
  return {
    ...info,
    ...fromRadarr,
    digitalRelease:
      dateOnly(radarr.radarrDigitalRelease) ?? info?.digitalRelease,
    physicalRelease:
      dateOnly(radarr.radarrPhysicalRelease) ?? info?.physicalRelease,
    releaseSource: homeReleaseSource(
      radarr.radarrDigitalRelease,
      radarr.radarrPhysicalRelease
    ),
    radarrHomeRelease: fromRadarr.releaseDate,
  };
}

/** Latest aired season air_date; specials and unaired seasons ignored. */
export function latestAiredSeasonDate(
  seasons: { season_number: number; air_date?: string }[] | undefined
): string | undefined {
  let latest: string | undefined;
  for (const season of seasons ?? []) {
    if (season.season_number <= 0 || !season.air_date) continue;
    if (isDateInFuture(season.air_date)) continue;
    if (!latest || season.air_date > latest) {
      latest = season.air_date;
    }
  }
  return latest;
}

/** S01E01 air instant in a Sonarr episode list. */
export function seriesPremiereAirDate(
  episodes: {
    seasonNumber: number;
    episodeNumber: number;
    airDateUtc?: string;
  }[]
): string | undefined {
  return episodes.find((e) => e.seasonNumber === 1 && e.episodeNumber === 1)
    ?.airDateUtc;
}

/** Latest aired season-premiere instant in a Sonarr episode list; specials and undated episodes ignored. */
export function latestAiredPremiere(
  episodes: {
    seasonNumber: number;
    episodeNumber: number;
    airDateUtc?: string;
  }[]
): string | undefined {
  let latest: string | undefined;
  for (const e of episodes) {
    if (e.seasonNumber <= 0 || e.episodeNumber !== 1 || !e.airDateUtc) continue;
    if (isAirDateUpcoming(e.airDateUtc)) continue;
    if (!latest || new Date(e.airDateUtc) > new Date(latest)) {
      latest = e.airDateUtc;
    }
  }
  return latest;
}

/**
 * Derive the release-date render context (the day-count fields) from resolved
 * ReleaseDateInfo, applying the fork#35 read-time guarantee.
 *
 * fetchReleaseDateInfo already resolved the freshest available next-episode date
 * (Sonarr-first). If that date is still in the PAST at render time, the episode
 * has aired and no next episode is known, so the countdown is cleared:
 * `nextEpisodeAirDate` and `daysUntilNextEpisode` are omitted rather than
 * rendering "in N days" from a passed date or leaving a stale date in the
 * context. This makes the no-stale-countdown property hold independent of any
 * TTL, cache, or clock issue upstream of the render.
 *
 * A past `nextSeasonAirDate` is retained: some overlays legitimately show
 * "N days ago" via `daysAgoNextSeason`, so only the forward countdown clears.
 *
 * Pure and deterministic under a fixed clock (calculateDaysSince reads getNow),
 * so it is unit-testable with fake timers and shared by every consumer that
 * turns ReleaseDateInfo into render context (overlay sync + the test route),
 * which previously duplicated this logic and could diverge.
 */
export function deriveReleaseDateContext(
  info: ReleaseDateInfo
): Partial<OverlayRenderContext> {
  let daysUntilRelease: number | undefined;
  let daysAgo: number | undefined;
  let daysUntilNextEpisode: number | undefined;
  let daysUntilNextSeason: number | undefined;
  let daysAgoNextSeason: number | undefined;

  // releaseDate is a coarse "released / releases in N days" marker, effectively
  // always a bare TMDB date, and it never clears an overlay (it only flips
  // between daysUntil and daysAgo), so calendar-day granularity is intentional
  // here. toServerCalendarDate keeps it correct if it ever carries a time.
  if (info.releaseDate) {
    const daysSince = calculateDaysSince(
      toServerCalendarDate(info.releaseDate)
    );
    if (daysSince < 0) {
      daysUntilRelease = -daysSince;
    } else {
      daysAgo = daysSince;
    }
  }

  // fork#35 read-time guarantee: clear a next-episode countdown that is no
  // longer upcoming (a datetime past its airing instant, or a bare date past its
  // calendar day). Sonarr-first upstream already had its chance to supply a
  // fresher date, so this means the episode aired and nothing next is known.
  let nextEpisodeAirDate = info.nextEpisodeAirDate;
  if (nextEpisodeAirDate) {
    if (isAirDateUpcoming(nextEpisodeAirDate)) {
      // Day-granular count (Math.max keeps an airing-today date a canonical 0,
      // not negative zero).
      daysUntilNextEpisode = Math.max(
        0,
        -calculateDaysSince(toServerCalendarDate(nextEpisodeAirDate))
      );
    } else {
      nextEpisodeAirDate = undefined;
    }
  }

  // Symmetric with nextEpisode: a season premiere past its airing instant flips
  // to "days ago" rather than reporting "premieres today" for the rest of the
  // local day. The day-granular counts still use the tz calendar date.
  let pastSeasonAirDate: string | undefined;
  if (info.nextSeasonAirDate) {
    if (isAirDateUpcoming(info.nextSeasonAirDate)) {
      daysUntilNextSeason = Math.max(
        0,
        -calculateDaysSince(toServerCalendarDate(info.nextSeasonAirDate))
      );
    } else {
      pastSeasonAirDate = info.nextSeasonAirDate;
    }
  }

  // nextSeasonAirDate only holds a premiere until the pointer advances; lastSeasonAirDate outlives it.
  // A Sonarr premiere list replaces TMDB's bare dates but not a Sonarr instant that aired since the fetch.
  const lastAiredSeasonDate = [
    info.lastSeasonFromSonarr && !pastSeasonAirDate?.includes('T')
      ? undefined
      : pastSeasonAirDate,
    info.lastSeasonAirDate,
  ]
    .filter((d): d is string => !!d)
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime())
    .pop();
  if (lastAiredSeasonDate) {
    daysAgoNextSeason = calculateDaysSince(
      toServerCalendarDate(lastAiredSeasonDate)
    );
  }

  const daysSinceDate = (d: string | undefined) =>
    d ? calculateDaysSince(toServerCalendarDate(d)) : undefined;
  const homeDates = info.radarrHomeRelease
    ? [info.radarrHomeRelease]
    : [info.digitalRelease, info.physicalRelease]
        .filter((d): d is string => !!d)
        .sort();

  return {
    releaseDate: info.releaseDate,
    theatricalReleaseDate: info.theatricalRelease,
    digitalReleaseDate: info.digitalRelease,
    physicalReleaseDate: info.physicalRelease,
    daysSinceTheatricalRelease: daysSinceDate(info.theatricalRelease),
    daysSinceDigitalRelease: daysSinceDate(info.digitalRelease),
    daysSincePhysicalRelease: daysSinceDate(info.physicalRelease),
    daysSinceHomeRelease: daysSinceDate(homeDates[0]),
    releaseDateSource: info.releaseSource,
    // Only alongside a date; an estimate flag with nothing to qualify would let
    // a template render "estimated" over an empty field.
    isEstimatedReleaseDate: info.releaseDate ? info.isEstimated : undefined,
    daysUntilRelease,
    daysAgo,
    nextEpisodeAirDate,
    daysUntilNextEpisode,
    nextSeasonAirDate: info.nextSeasonAirDate,
    daysUntilNextSeason,
    daysAgoNextSeason,
    seasonNumber: info.seasonNumber,
    episodeNumber: info.episodeNumber,
  };
}

/** A whole-show placeholder's Specials season takes its show's dates but keeps its own season number. */
export function standInReleaseDateContext(
  info: ReleaseDateInfo
): Partial<OverlayRenderContext> {
  return omit(deriveReleaseDateContext(info), [
    'seasonNumber',
    'episodeNumber',
  ]);
}
