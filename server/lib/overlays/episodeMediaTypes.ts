/**
 * Backend-agnostic types for episode media scanning and aggregation.
 * Phase 1 of episode/season overlay support.
 */

export interface EpisodeMediaInfo {
  ratingKey: string;
  showRatingKey: string;
  seasonRatingKey: string;
  seasonNumber: number;
  episodeNumber: number;
  resolution: string; // '4k', '1080', '720', 'sd', 'unknown'
  hdr: boolean;
  dolbyVision: boolean;
  dolbyVisionProfile?: number;
  hdr10Plus: boolean;
  videoCodec: string;
  audioCodec: string;
  audioProfile?: string;
  audioChannels: number;
  bitDepth: number;
  mediaHash: string; // hash of Plex Media[] for change detection
  // Plex Media[] length. null/undefined mean unknown (a cached row from
  // before the column existed).
  versionCount?: number | null;
  // Whether HDR/DV/codec detail was actually extracted from a Part stream for
  // this episode (a lightweight list scan, or a full scan that hit a partial
  // getMetadataBatch failure, sets this false). Tracked per episode so a stale
  // or lightweight-only row can't mask itself as detailed.
  hasStreamDetail: boolean;
  // unix seconds. null/undefined both mean "unknown" in memory; the cache
  // layer normalises to explicit null before persisting (see saveEpisodes).
  addedAt?: number | null;
}

export interface AggregatedMediaInfo {
  resolution: string;
  hdr: boolean;
  dolbyVision: boolean;
  dolbyVisionProfile?: number;
  hdr10Plus: boolean;
  videoCodec: string;
  audioCodec: string;
  audioProfile?: string;
  audioChannels: number;
  bitDepth: number;

  episodeCount: number;
  episode4kCount: number;
  episode4kPercent: number;
  episodeHdCount: number;
  episodeHdPercent: number;
  episodeSdCount: number;
  episodeSdPercent: number;
  episodeUnknownResolutionCount: number;
  episodeHdrCount: number;
  episodeHdrPercent: number;
  episodeDvCount: number;
  episodeDvPercent: number;
  episodeMediaSource: 'aggregated' | 'show';
  // Unset when no episode has a known version count.
  episodeMultiVersionCount?: number;

  lastEpisodeAddedAt?: number; // unix seconds, from the latest lightweight scan

  // Show entries only: the non-special episodes behind this rollup, kept so
  // the rollup can be re-scoped to Sonarr-monitored seasons per item.
  showEpisodes?: EpisodeMediaInfo[];
}

export interface EpisodeMediaScanner {
  scanLibraryEpisodes(
    libraryId: string,
    needsStreamDetail: boolean
  ): Promise<EpisodeMediaInfo[]>;
}
