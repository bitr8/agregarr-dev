import type { SonarrSeries } from '@server/api/servarr/sonarr';
import { getRepository } from '@server/datasource';
import { PlaceholderItem } from '@server/entity/PlaceholderItem';
import type { Dirent } from 'fs';
import fs from 'fs/promises';
import path from 'path';

export interface ShowFileStatus {
  /** Sonarr has files for any season. */
  downloaded: boolean;
  /** Undefined when Sonarr sent no season counts. */
  latestSeasonWithFiles?: number;
}

export function latestSeasonWithFiles(
  series: Pick<SonarrSeries, 'seasons'>
): number | undefined {
  const counted = (series.seasons ?? []).filter((season) => season.statistics);
  if (counted.length === 0) return undefined;
  return Math.max(
    0,
    ...counted
      .filter((season) => (season.statistics?.episodeFileCount ?? 0) > 0)
      .map((season) => season.seasonNumber)
  );
}

/** The latest season across Sonarr instances; unknown in one that has files makes it unknown. */
export function latestAcross(
  existing: ShowFileStatus | undefined,
  next: ShowFileStatus
): number | undefined {
  const known = [existing, next].filter(
    (status): status is ShowFileStatus => !!status?.downloaded
  );
  const seasons = known.map((status) => status.latestSeasonWithFiles);
  return seasons.every((season): season is number => season !== undefined)
    ? Math.max(0, ...seasons)
    : undefined;
}

/** Whether Sonarr has the season a placeholder stands for, or a later one; any season when that isn't known. */
export function isSeasonDownloaded(
  status: ShowFileStatus | undefined,
  seasonNumber: number | undefined
): boolean {
  if (!status?.downloaded) return false;
  if (!seasonNumber || status.latestSeasonWithFiles === undefined) return true;
  return status.latestSeasonWithFiles >= seasonNumber;
}

/** The folder holding a tracked TV placeholder and its marker. */
async function recordDir(
  record: Pick<PlaceholderItem, 'configId' | 'placeholderPath'>
): Promise<string | undefined> {
  const { resolveRecordPath } = await import(
    '@server/lib/placeholders/placeholderManager'
  );
  const { rootOf } = await import(
    '@server/lib/placeholders/services/PlaceholderCleanup'
  );
  const root = rootOf(record.configId, 'tv');
  return root && path.dirname(resolveRecordPath(root, record.placeholderPath));
}

/**
 * When a season's placeholder first dropped off its list, noted in its marker and cleared once it's listed again.
 * TMDB only dates the show's first premiere. Undefined when no season was saved.
 */
export async function unlistedSince(
  record: Pick<PlaceholderItem, 'configId' | 'placeholderPath' | 'mediaType'>,
  isListed: boolean
): Promise<Date | undefined> {
  if (record.mediaType !== 'tv' || !record.placeholderPath) return undefined;
  const dir = await recordDir(record);
  if (!dir) return undefined;
  const { clearMarkerOrphaned, readPlaceholderMarker, stampMarkerOrphaned } =
    await import('@server/lib/placeholders/placeholderManager');
  const marker = await readPlaceholderMarker(dir);
  if (!marker?.seasonNumber) return undefined;
  if (isListed) {
    await clearMarkerOrphaned(dir);
    return undefined;
  }
  if (!marker.orphanedAt) await stampMarkerOrphaned(dir);
  return marker.orphanedAt ? new Date(marker.orphanedAt) : new Date();
}

/** The season saved for a show's placeholder; undefined for placeholders made before it was saved. */
export async function savedPlaceholderSeason(
  tmdbId: number
): Promise<number | undefined> {
  const { readPlaceholderMarker } = await import(
    '@server/lib/placeholders/placeholderManager'
  );
  const records = await getRepository(PlaceholderItem).find({
    where: { tmdbId, mediaType: 'tv' },
  });
  for (const record of records) {
    const dir = await recordDir(record);
    const marker = dir ? await readPlaceholderMarker(dir) : null;
    if (marker?.seasonNumber) return marker.seasonNumber;
  }
  return undefined;
}

const VIDEO_FILE = /\.(mkv|mp4|m4v|avi|ts|m2ts|mov|wmv|mpg|mpeg|webm)$/i;
const PLACEHOLDER_FILE = 'S00E00.Trailer.mp4';

/** Whether a show's folder holds more than a placeholder; unreadable counts as yes. */
export async function folderHasRealContent(showDir: string): Promise<boolean> {
  const read = async (dir: string): Promise<Dirent[]> => {
    try {
      return await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  };
  const isRealVideo = (entry: Dirent) =>
    !entry.isDirectory() &&
    VIDEO_FILE.test(entry.name) &&
    entry.name !== PLACEHOLDER_FILE;
  try {
    const entries = await read(showDir);
    return (
      entries.some(
        (entry) =>
          isRealVideo(entry) ||
          ((entry.isDirectory() || entry.isSymbolicLink()) &&
            entry.name !== 'Season 00' &&
            !/^[.@]/.test(entry.name))
      ) || (await read(path.join(showDir, 'Season 00'))).some(isRealVideo)
    );
  } catch {
    return true;
  }
}
