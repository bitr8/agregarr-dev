import type PlexAPI from '@server/api/plexapi';
import type { PlexLibraryItem } from '@server/api/plexapi';
import type { SonarrSeries } from '@server/api/servarr/sonarr';
import {
  calculateMissingEpisodeCount,
  checkMonitoringStatus,
} from '@server/lib/overlays/OverlayContextBuilder';
import {
  isSeasonDownloaded,
  latestSeasonWithFiles,
  savedPlaceholderSeason,
} from '@server/lib/placeholders/helpers/placeholderSeason';
import { placeholderContextService } from '@server/lib/placeholders/services/PlaceholderContextService';

export const PLACEHOLDER_SEASON_SKIP_MESSAGE =
  'Placeholder season has no poster of its own';

type SeasonLike = Pick<PlexLibraryItem, 'ratingKey'> & { thumb?: unknown };

export function hasOwnSeasonPoster(season: SeasonLike): boolean {
  return (
    typeof season.thumb === 'string' &&
    season.thumb.startsWith(`/library/metadata/${season.ratingKey}/`)
  );
}

export function shouldSkipPlaceholderSeason(
  season: SeasonLike,
  parentIsPlaceholder: boolean
): boolean {
  return parentIsPlaceholder && !hasOwnSeasonPoster(season);
}

/** A placeholder show's Specials season is a placeholder too; Plex can't tell from the season alone. */
export async function isPlaceholderSpecialsSeason(
  item: Pick<
    PlexLibraryItem,
    'type' | 'index' | 'leafCount' | 'parentRatingKey'
  >,
  isPlaceholderShow: (showRatingKey: string) => Promise<boolean>
): Promise<boolean> {
  return (
    item.type === 'season' &&
    item.index === 0 &&
    // A placeholder's Specials holds only the trailer
    (item.leafCount ?? 0) <= 1 &&
    !!item.parentRatingKey &&
    isPlaceholderShow(item.parentRatingKey)
  );
}

export function findPlaceholderShowKeys(
  shows: PlexLibraryItem[],
  seasons: PlexLibraryItem[]
): Set<string> {
  const seasonIndexes = new Map<string, number[]>();
  for (const season of seasons) {
    if (!season.parentRatingKey) continue;
    const list = seasonIndexes.get(season.parentRatingKey) ?? [];
    list.push(season.index as number);
    seasonIndexes.set(season.parentRatingKey, list);
  }

  const keys = new Set<string>();
  for (const show of shows) {
    if (show.type !== 'show') continue;
    const indexes = seasonIndexes.get(show.ratingKey);
    const onlySpecials = !!indexes && indexes.every((index) => index === 0);
    if (onlySpecials || placeholderContextService.isPlaceholderItem(show)) {
      keys.add(show.ratingKey);
    }
  }
  return keys;
}

export async function partitionPlaceholderSeasons<
  T extends SeasonLike & { parentRatingKey?: string }
>(
  seasons: T[],
  isPlaceholderShow: (showRatingKey: string) => boolean | Promise<boolean>
): Promise<{ kept: T[]; skipped: T[] }> {
  const verdicts = new Map<string, Promise<boolean>>();
  const kept: T[] = [];
  const skipped: T[] = [];

  for (const season of seasons) {
    const parentKey = season.parentRatingKey;
    if (!parentKey || hasOwnSeasonPoster(season)) {
      kept.push(season);
      continue;
    }
    if (!verdicts.has(parentKey)) {
      verdicts.set(parentKey, Promise.resolve(isPlaceholderShow(parentKey)));
    }
    const parentIsPlaceholder = await verdicts.get(parentKey);
    (shouldSkipPlaceholderSeason(season, !!parentIsPlaceholder)
      ? skipped
      : kept
    ).push(season);
  }

  return { kept, skipped };
}

/** One metadata call per parent show per resolver; failures keep the season. */
export function plexPlaceholderShowResolver(
  plexApi: Pick<PlexAPI, 'getMetadata'>
): (showRatingKey: string) => Promise<boolean> {
  const verdicts = new Map<string, Promise<boolean>>();
  return (showRatingKey) => {
    let verdict = verdicts.get(showRatingKey);
    if (!verdict) {
      verdict = (async () => {
        try {
          const show = await plexApi.getMetadata(showRatingKey, {
            includeChildren: true,
          });
          return placeholderContextService.isPlaceholderItem(show);
        } catch {
          return false;
        }
      })();
      verdicts.set(showRatingKey, verdict);
    }
    return verdict;
  };
}

/** A placeholder's Sonarr status for the season it waits for, so older seasons kept elsewhere don't count. */
export async function placeholderSonarrStatus(
  tmdbId: number,
  seasons: SonarrSeries['seasons'] | undefined
): Promise<{ hasFile?: boolean; missingEpisodeCount?: number }> {
  const season = await savedPlaceholderSeason(tmdbId).catch(() => undefined);
  if (!season || !seasons) return {};
  return {
    hasFile: isSeasonDownloaded(
      {
        downloaded: true,
        latestSeasonWithFiles: latestSeasonWithFiles({ seasons }),
      },
      season
    ),
    missingEpisodeCount: calculateMissingEpisodeCount(
      seasons.filter((s) => s.seasonNumber >= season)
    ),
  };
}

/** The show poster's verdict: the placeholder check, overridden when Sonarr has a file. */
export function showPosterPlaceholderResolver(
  plexApi: Pick<PlexAPI, 'getMetadata'>,
  sonarrCache?: Map<string, SonarrSeries[]>,
  placeholderShowKeys?: ReadonlySet<string>
): (showRatingKey: string) => Promise<boolean> {
  return async (showRatingKey) => {
    if (placeholderShowKeys && !placeholderShowKeys.has(showRatingKey)) {
      return false;
    }
    try {
      const show = await plexApi.getMetadata(showRatingKey, {
        includeChildren: true,
      });
      if (!placeholderContextService.isPlaceholderItem(show)) return false;
      const tmdbGuid = show.Guid?.find((g) => g.id?.startsWith('tmdb://'));
      if (!tmdbGuid) return true;
      const tmdbId = Number(tmdbGuid.id.slice('tmdb://'.length));
      const { hasFile, sonarrSeasons } = await checkMonitoringStatus(
        tmdbId,
        'show',
        undefined,
        sonarrCache
      );
      if (!hasFile) return true;
      const own = await placeholderSonarrStatus(tmdbId, sonarrSeasons);
      return own.hasFile === false;
    } catch {
      return false;
    }
  };
}
