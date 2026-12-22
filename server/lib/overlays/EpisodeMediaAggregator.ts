import { AUDIO_PROFILE_RANK } from '@server/utils/mediaCapabilities';
import type {
  AggregatedMediaInfo,
  EpisodeMediaInfo,
} from './episodeMediaTypes';
import {
  bestVersionRank,
  resolutionBucket,
  UNKNOWN_RESOLUTION,
} from './episodeResolution';

// Higher is better; a tie goes to the better format, not episode order.
function audioProfileRank(token: string): number {
  const index = (AUDIO_PROFILE_RANK as readonly string[]).indexOf(token);
  return index === -1 ? -1 : AUDIO_PROFILE_RANK.length - index;
}

function majorityVote<T>(
  values: T[],
  rankFn?: (v: T) => number
): T | undefined {
  if (values.length === 0) return undefined;

  const counts = new Map<T, number>();
  for (const v of values) {
    counts.set(v, (counts.get(v) || 0) + 1);
  }

  let best: T | undefined;
  let bestCount = 0;

  for (const [value, count] of counts) {
    if (
      count > bestCount ||
      (count === bestCount &&
        rankFn &&
        best !== undefined &&
        rankFn(value) > rankFn(best))
    ) {
      best = value;
      bestCount = count;
    }
  }

  return best;
}

function booleanMajority(values: boolean[]): boolean {
  if (values.length === 0) return false;
  const trueCount = values.filter(Boolean).length;
  return trueCount >= values.length / 2;
}

function percent(count: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((count / total) * 100);
}

// Newest addedAt per show; 0/undefined treated as absent (not yet known).
export function newestEpisodeAddedAtByShow(
  episodes: EpisodeMediaInfo[]
): Map<string, number> {
  const result = new Map<string, number>();
  for (const ep of episodes) {
    if (!ep.showRatingKey || !ep.addedAt) continue;
    const current = result.get(ep.showRatingKey);
    if (current === undefined || ep.addedAt > current) {
      result.set(ep.showRatingKey, ep.addedAt);
    }
  }
  return result;
}

function normalizeAddedAt(v: number | null | undefined): number | null {
  return v ? v : null;
}

// Fresh value wins; an omitted fresh value keeps the previous one.
export function mergedAddedAt(
  ratingKey: string,
  previous: number | null | undefined,
  freshAddedAtByKey: Map<string, number | null | undefined>
): number | null {
  return freshAddedAtByKey.get(ratingKey) ?? previous ?? null;
}

// Cached row disagrees with the merged value for a still-current episode.
export function needsAddedAtResave(
  cachedEpisodes: EpisodeMediaInfo[],
  mergedAddedAtByKey: Map<string, number | null | undefined>,
  currentKeys: Set<string>
): boolean {
  return cachedEpisodes.some((c) => {
    if (!currentKeys.has(c.ratingKey)) return false;
    return (
      normalizeAddedAt(c.addedAt) !==
      normalizeAddedAt(mergedAddedAtByKey.get(c.ratingKey))
    );
  });
}

// Fresh wins, except that unknown never replaces a known cached value.
export function mergedResolution(
  ratingKey: string,
  previous: string,
  freshResolutionByKey: Map<string, string | undefined>
): string {
  const fresh = freshResolutionByKey.get(ratingKey);
  if (fresh === undefined) return previous;
  if (fresh === UNKNOWN_RESOLUTION && previous !== UNKNOWN_RESOLUTION) {
    return previous;
  }
  return fresh;
}

// Cached row disagrees with the merged value for a still-current episode.
export function needsResolutionResave(
  cachedEpisodes: EpisodeMediaInfo[],
  mergedResolutionByKey: Map<string, string | undefined>,
  currentKeys: Set<string>
): boolean {
  return cachedEpisodes.some((c) => {
    if (!currentKeys.has(c.ratingKey)) return false;
    return c.resolution !== mergedResolutionByKey.get(c.ratingKey);
  });
}

function normalizeVersionCount(v: number | null | undefined): number | null {
  return v ?? null;
}

// Fresh value wins; an omitted fresh value keeps the previous one.
export function mergedVersionCount(
  ratingKey: string,
  previous: number | null | undefined,
  freshVersionCountByKey: Map<string, number | null | undefined>
): number | null {
  return freshVersionCountByKey.get(ratingKey) ?? previous ?? null;
}

// Cached row disagrees with the merged value for a still-current episode.
export function needsVersionCountResave(
  cachedEpisodes: EpisodeMediaInfo[],
  mergedVersionCountByKey: Map<string, number | null | undefined>,
  currentKeys: Set<string>
): boolean {
  return cachedEpisodes.some((c) => {
    if (!currentKeys.has(c.ratingKey)) return false;
    return (
      normalizeVersionCount(c.versionCount) !==
      normalizeVersionCount(mergedVersionCountByKey.get(c.ratingKey))
    );
  });
}

type EpisodeIdentity = Pick<
  EpisodeMediaInfo,
  'showRatingKey' | 'seasonRatingKey' | 'seasonNumber' | 'episodeNumber'
>;

const sameIdentity = (a: EpisodeIdentity, b: EpisodeIdentity): boolean =>
  a.showRatingKey === b.showRatingKey &&
  a.seasonRatingKey === b.seasonRatingKey &&
  a.seasonNumber === b.seasonNumber &&
  a.episodeNumber === b.episodeNumber;

// Plex omitted the parent keys; keep what the cache already knows.
const hasParents = (fresh: EpisodeIdentity): boolean =>
  !!fresh.showRatingKey && !!fresh.seasonRatingKey;

// Plex owns where an episode sits; a cached row only owns its stream detail.
export function withFreshIdentity(
  ep: EpisodeMediaInfo,
  fresh: EpisodeIdentity | undefined
): EpisodeMediaInfo {
  if (!fresh || !hasParents(fresh)) return ep;
  return {
    ...ep,
    showRatingKey: fresh.showRatingKey,
    seasonRatingKey: fresh.seasonRatingKey,
    seasonNumber: fresh.seasonNumber,
    episodeNumber: fresh.episodeNumber,
  };
}

// Cached row sits under a different show/season/number than Plex now reports.
export function needsIdentityResave(
  cachedEpisodes: EpisodeMediaInfo[],
  freshByKey: Map<string, EpisodeIdentity>,
  currentKeys: Set<string>
): boolean {
  return cachedEpisodes.some((c) => {
    if (!currentKeys.has(c.ratingKey)) return false;
    const fresh = freshByKey.get(c.ratingKey);
    return !!fresh && hasParents(fresh) && !sameIdentity(c, fresh);
  });
}

function multiVersionCount(episodes: EpisodeMediaInfo[]): number | undefined {
  const known = episodes.filter((ep) => ep.versionCount != null);
  if (known.length === 0) return undefined;
  return known.filter((ep) => (ep.versionCount as number) > 1).length;
}

export class EpisodeMediaAggregator {
  aggregateByShow(
    episodes: EpisodeMediaInfo[],
    retainShowEpisodes = false
  ): Map<string, AggregatedMediaInfo> {
    const byShow = new Map<string, EpisodeMediaInfo[]>();

    for (const ep of episodes) {
      if (!ep.showRatingKey) continue;
      const list = byShow.get(ep.showRatingKey) || [];
      list.push(ep);
      byShow.set(ep.showRatingKey, list);
    }

    const result = new Map<string, AggregatedMediaInfo>();

    for (const [showKey, showEpisodes] of byShow) {
      // Exclude Season 0 (specials) unless the show has ONLY specials
      const nonSpecials = showEpisodes.filter((ep) => ep.seasonNumber !== 0);
      const epsToAggregate =
        nonSpecials.length > 0 ? nonSpecials : showEpisodes;

      const agg = this.aggregate(epsToAggregate);
      agg.episodeMultiVersionCount =
        nonSpecials.length > 0 ? multiVersionCount(nonSpecials) : undefined;
      if (retainShowEpisodes && nonSpecials.length > 0) {
        agg.showEpisodes = nonSpecials;
      }
      result.set(showKey, agg);
    }

    // Full `episodes`, specials included on purpose: a new special is still
    // a newly-added episode for "last added", unlike the quality rollup above.
    for (const [showKey, lastEpisodeAddedAt] of newestEpisodeAddedAtByShow(
      episodes
    )) {
      const agg = result.get(showKey);
      if (agg) {
        agg.lastEpisodeAddedAt = lastEpisodeAddedAt;
      }
    }

    return result;
  }

  // Show and season rating keys never collide, so one map serves both targets.
  aggregateByShowAndSeason(
    episodes: EpisodeMediaInfo[],
    retainShowEpisodes = false
  ): Map<string, AggregatedMediaInfo> {
    return new Map([
      ...this.aggregateByShow(episodes, retainShowEpisodes),
      ...this.aggregateBySeason(episodes),
    ]);
  }

  aggregateBySeason(
    episodes: EpisodeMediaInfo[]
  ): Map<string, AggregatedMediaInfo> {
    const bySeason = new Map<string, EpisodeMediaInfo[]>();

    for (const ep of episodes) {
      if (!ep.seasonRatingKey) continue;
      const list = bySeason.get(ep.seasonRatingKey) || [];
      list.push(ep);
      bySeason.set(ep.seasonRatingKey, list);
    }

    const result = new Map<string, AggregatedMediaInfo>();
    for (const [seasonKey, seasonEpisodes] of bySeason) {
      const agg = this.aggregate(seasonEpisodes);
      agg.episodeMultiVersionCount = seasonEpisodes.some(
        (ep) => ep.seasonNumber === 0
      )
        ? undefined
        : multiVersionCount(seasonEpisodes);
      result.set(seasonKey, agg);
    }
    return result;
  }

  // Undefined when no episode sits in a monitored season, so the caller keeps
  // the whole-series rollup rather than drawing an empty one.
  scopeToSeasons(
    showAgg: AggregatedMediaInfo,
    seasonNumbers: number[]
  ): AggregatedMediaInfo | undefined {
    if (!showAgg.showEpisodes) return undefined;
    const wanted = new Set(seasonNumbers);
    const scoped = showAgg.showEpisodes.filter((ep) =>
      wanted.has(ep.seasonNumber)
    );
    if (scoped.length === 0) return undefined;
    const agg = this.aggregate(scoped);
    agg.episodeMultiVersionCount = multiVersionCount(scoped);
    agg.lastEpisodeAddedAt = showAgg.lastEpisodeAddedAt;
    return agg;
  }

  private aggregate(episodes: EpisodeMediaInfo[]): AggregatedMediaInfo {
    if (episodes.length === 0) {
      return {
        resolution: 'sd',
        hdr: false,
        dolbyVision: false,
        hdr10Plus: false,
        videoCodec: '',
        audioCodec: '',
        audioChannels: 2,
        bitDepth: 8,
        episodeCount: 0,
        episode4kCount: 0,
        episode4kPercent: 0,
        episodeHdCount: 0,
        episodeHdPercent: 0,
        episodeSdCount: 0,
        episodeSdPercent: 0,
        episodeUnknownResolutionCount: 0,
        episodeHdrCount: 0,
        episodeHdrPercent: 0,
        episodeDvCount: 0,
        episodeDvPercent: 0,
        episodeMediaSource: 'aggregated',
      };
    }

    const count = episodes.length;
    const fourKCount = episodes.filter(
      (ep) => ep.resolution.toLowerCase() === '4k'
    ).length;
    const bucketCount = (bucket: string) =>
      episodes.filter((ep) => resolutionBucket(ep.resolution) === bucket)
        .length;
    const hdCount = bucketCount('hd');
    const sdCount = bucketCount('sd');
    const unknownCount = bucketCount('unknown');
    const hdrCount = episodes.filter((ep) => ep.hdr).length;
    const dvCount = episodes.filter((ep) => ep.dolbyVision).length;

    const dvEpisodes = episodes.filter((ep) => ep.dolbyVision);
    const dvProfiles = dvEpisodes
      .map((ep) => ep.dolbyVisionProfile)
      .filter((p): p is number => p !== undefined);

    return {
      resolution:
        majorityVote(
          episodes.map((ep) =>
            ep.resolution === UNKNOWN_RESOLUTION ? 'sd' : ep.resolution
          ),
          (r) => (r.toLowerCase() === 'sd' ? 0.5 : bestVersionRank(r))
        ) || 'sd',
      hdr: booleanMajority(episodes.map((ep) => ep.hdr)),
      dolbyVision: booleanMajority(episodes.map((ep) => ep.dolbyVision)),
      dolbyVisionProfile: majorityVote(dvProfiles),
      hdr10Plus: booleanMajority(episodes.map((ep) => ep.hdr10Plus)),
      videoCodec: majorityVote(episodes.map((ep) => ep.videoCodec)) || '',
      audioCodec: majorityVote(episodes.map((ep) => ep.audioCodec)) || '',
      audioProfile: majorityVote(
        episodes
          .map((ep) => ep.audioProfile)
          .filter((p): p is string => p != null),
        audioProfileRank
      ),
      audioChannels: majorityVote(episodes.map((ep) => ep.audioChannels)) || 2,
      bitDepth: majorityVote(episodes.map((ep) => ep.bitDepth)) || 8,
      episodeCount: count,
      episode4kCount: fourKCount,
      episode4kPercent: percent(fourKCount, count),
      episodeHdCount: hdCount,
      episodeHdPercent: percent(hdCount, count),
      episodeSdCount: sdCount,
      episodeSdPercent: percent(sdCount, count),
      episodeUnknownResolutionCount: unknownCount,
      episodeHdrCount: hdrCount,
      episodeHdrPercent: percent(hdrCount, count),
      episodeDvCount: dvCount,
      episodeDvPercent: percent(dvCount, count),
      episodeMediaSource: 'aggregated',
    };
  }
}
