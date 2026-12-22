import type { OverlayRenderContext } from './overlayRenderContext';

/**
 * Shared sample overlay context factory. Single source of truth for all preview locations:
 * - server/routes/overlayTemplates.ts (single + combined preview)
 * - src/components/OverlayEditor/types.ts (frontend fallback)
 *
 * When adding new OverlayRenderContext fields, add them here first.
 */

const BASE_CONTEXT: Partial<OverlayRenderContext> = {
  // Ratings
  imdbTop250Rank: 42,
  isImdbTop250: true,
  rtCertifiedFresh: true,
  rtVerifiedHot: true,
  plexUserRating: 8,

  // TMDB Metadata
  director: 'Christopher Nolan',
  network: 'HBO',
  genre: 'Action',
  runtime: 148,
  runtimeHHMM: '2h 28m',
  tmdbStatus: 'RETURNING',
  tvdbStatus: 'RETURNING',

  // Plex Media Info
  versionCount: 2,
  hasMultipleVersions: true,
  resolution: '4K',
  width: 3840,
  height: 2160,
  aspectRatio: 2.39,

  // Video specs
  videoCodec: 'hevc',
  videoProfile: 'main 10',
  videoFrameRate: '23.976',
  bitDepth: 10,
  hdr: true,
  dolbyVision: true,
  dolbyVisionProfile: 8,
  hdr10Plus: true,
  colorTrc: 'smpte2084',

  // Audio specs
  audioCodec: 'truehd',
  audioProfile: 'truehd_atmos',
  audioChannels: 8,
  audioChannelLayout: '7.1',
  audioFormat: 'English (Dolby TrueHD Atmos 7.1)',

  // Audio language
  audioLanguage: 'English',
  audioLanguageCode: 'en',
  audioLanguages: ['English', 'German'],
  audioLanguageCodes: ['en', 'de'],

  // Subtitles
  subtitleLanguages: ['English', 'German', 'French'],
  subtitleLanguageCodes: ['en', 'de', 'fr'],
  hasSubtitles: true,

  // File info
  container: 'mkv',
  bitrate: 25000,
  fileSize: 45000000000,
  filePath: '/media/movies/Sample Movie (2024)/Sample Movie (2024).mkv',

  // Playback stats
  viewCount: 3,
  lastPlayed: new Date('2024-12-01'),
  dateAdded: new Date('2024-11-15'),

  // Status fields
  releaseDate: '2024-12-25',
  isEstimatedReleaseDate: false,
  theatricalReleaseDate: '2024-10-25',
  digitalReleaseDate: '2024-12-25',
  physicalReleaseDate: '2025-01-14',
  daysSinceTheatricalRelease: 61,
  daysSinceDigitalRelease: 0,
  daysSincePhysicalRelease: -20,
  daysSinceHomeRelease: 0,
  releaseDateSource: 'digital',
  daysUntilRelease: 14,
  daysAgo: 3,
  nextEpisodeAirDate: '2025-01-15',
  daysUntilNextEpisode: 32,
  nextSeasonAirDate: '2025-03-01',
  daysUntilNextSeason: 23,

  // Episode information
  seasonNumber: 2,
  episodeNumber: 5,

  // Monitoring status
  isMonitored: true,
  inRadarr: true,
  inSonarr: true,
  hasFile: true,
  downloaded: true,

  // Maintainerr integration
  daysUntilAction: 5,

  // Seerr request status
  seerrRequested: true,
  seerrRequestStatus: 'approved',
  seerrRequestedSeasons: [1, 2],
  seerrPendingSeasonCount: 0,
  seerrApprovedSeasonCount: 1,
  seerrMediaStatus: 'processing',
  seerr4kRequested: false,
  seerr4kRequestStatus: 'none',
  seerr4kRequestedSeasons: [],
  seerr4kPendingSeasonCount: 0,
  seerr4kApprovedSeasonCount: 0,
  seerr4kMediaStatus: 'unknown',

  // Streaming provider
  streamingProvider: 'Netflix',
  streamingProviderId: 8,

  // Edition
  edition: 'Extended Cut',

  // Plex labels
  plexLabels: ['4K DV', 'HDR'],

  // Content ratings
  'contentRating:US': 'TV-MA',
  'contentRating:GB': '15',
  'contentRating:AU': 'MA15+',
};

const EPISODE_AGGREGATION_FIELDS: Partial<OverlayRenderContext> = {
  showResolution: '1080',
  showHdr: false,
  showDolbyVision: false,
  showDolbyVisionProfile: undefined,
  showAudioCodec: 'aac',
  showAudioChannels: 6,
  showVideoCodec: 'h264',
  showBitDepth: 8,
  episodeCount: 24,
  episode4kCount: 18,
  episode4kPercent: 75,
  episodeHdCount: 6,
  episodeHdPercent: 25,
  episodeSdCount: 0,
  episodeSdPercent: 0,
  episodeUnknownResolutionCount: 0,
  episodeHdrCount: 16,
  episodeHdrPercent: 67,
  episodeDvCount: 12,
  episodeDvPercent: 50,
  episodeMultiVersionCount: 3,
  episodeMediaSource: 'aggregated' as const,
};

export function createSampleOverlayContext(
  mediaType: 'movie' | 'show',
  tmdbOverrides?: {
    title?: string;
    year?: number;
    imdbRating?: number;
    tmdbRating?: number;
    tmdbVoteCount?: number;
    rtCriticsScore?: number;
    rtAudienceScore?: number;
    studio?: string;
    streamingProvider?: string;
    streamingProviderId?: number;
  }
): OverlayRenderContext {
  const context: OverlayRenderContext = {
    ...BASE_CONTEXT,
    title: tmdbOverrides?.title || 'Sample Movie',
    year: tmdbOverrides?.year || 2024,
    imdbRating: tmdbOverrides?.imdbRating || 8.5,
    tmdbRating: tmdbOverrides?.tmdbRating ?? 8.4,
    tmdbVoteCount: tmdbOverrides?.tmdbVoteCount ?? 1250,
    rtCriticsScore: tmdbOverrides?.rtCriticsScore || 92,
    rtAudienceScore: tmdbOverrides?.rtAudienceScore || 88,
    studio: tmdbOverrides?.studio || 'Warner Bros.',
    mediaType,
    isPlaceholder: false,
  };

  if (tmdbOverrides?.streamingProvider !== undefined) {
    context.streamingProvider = tmdbOverrides.streamingProvider;
  }
  if (tmdbOverrides?.streamingProviderId !== undefined) {
    context.streamingProviderId = tmdbOverrides.streamingProviderId;
  }

  const daysBetween = (from: Date) =>
    Math.floor((Date.now() - from.getTime()) / 86400000);
  context.daysSinceAdded = daysBetween(context.dateAdded as Date);
  context.daysSinceLastPlayed = daysBetween(context.lastPlayed as Date);

  if (mediaType === 'show') {
    Object.assign(context, EPISODE_AGGREGATION_FIELDS);
    Object.assign(context, {
      seerr4kRequested: true,
      seerr4kRequestStatus: 'approved',
      seerr4kRequestedSeasons: [1],
      seerr4kApprovedSeasonCount: 1,
      seerr4kMediaStatus: 'processing',
    });
    // Computed per call (not in the static object above) so the preview's
    // "3 days ago" stays true to "now" rather than drifting with server uptime.
    context.lastEpisodeAddedDate = new Date(Date.now() - 3 * 86400000);
    context.daysSinceLastEpisodeAdded = 3;
    context.totalSeasons = 5;
    context.seasonsAvailable = 3;
    context.seasonsLeavingCount = 2;
    context.missingEpisodeCount = 0;
    // S2E5 airs later today, S2E4 aired a week ago, season finale four weeks out.
    context.episodesAiringToday = 1;
    context.todaySeasonNumber = 2;
    context.todayEpisodeNumber = 5;
    context.lastAiredEpisodeDate = new Date(
      Date.now() - 7 * 86400000
    ).toISOString();
    context.daysSinceLastAiredEpisode = 7;
    context.lastAiredSeasonNumber = 2;
    context.lastAiredEpisodeNumber = 4;
    context.lastAiredEpisodeCount = 1;
    context.nextEpisodeCount = 1;
    context.nextFinaleType = 'season';
    context.nextFinaleDate = new Date(Date.now() + 28 * 86400000).toISOString();
    context.daysUntilNextFinale = 28;
    context.nextFinaleSeasonNumber = 2;
    context.nextFinaleEpisodeNumber = 10;
    context.lastFinaleType = 'season';
    context.lastFinaleDate = new Date(
      Date.now() - 300 * 86400000
    ).toISOString();
    context.daysSinceLastFinale = 300;
    context.nextEpisodeDownloaded = false;
    context.nextSeasonDownloaded = false;
    context.nextUndownloadedEpisodeDate = new Date(
      Date.now() + 7 * 86400000
    ).toISOString();
    context.daysUntilNextUndownloadedEpisode = 7;
    context.nextUndownloadedSeasonNumber = 2;
    context.nextUndownloadedEpisodeNumber = 6;
    context.episodeAirDate = new Date(Date.now() - 7 * 86400000).toISOString();
    context.daysSinceEpisodeAired = 7;
    context.episodeFinaleType = 'season';
    context.seasonReleaseStatus = 'complete';
    context.seasonCompletedDate = new Date(
      Date.now() - 12 * 86400000
    ).toISOString();
    context.daysSinceSeasonCompleted = 12;
    context.releasedEpisodeCount = 10;
    context.localReleasedEpisodeCount = 7;
    context.missingReleasedEpisodeCount = 3;
    context.seasonLocalStatus = 'partial';
    context.releasedSeasonCount = 4;
    context.completeSeasonCount = 3;
    context.missingReleasedSeasonCount = 1;
    context.partialReleasedSeasonCount = 1;
    // Only movies get a theatrical+90 estimate, so deriveReleaseDateContext
    // leaves this undefined for shows. Previewing it as false would let a
    // condition match here and never match live.
    context.isEstimatedReleaseDate = undefined;
    context.theatricalReleaseDate = undefined;
    context.digitalReleaseDate = undefined;
    context.physicalReleaseDate = undefined;
    context.daysSinceTheatricalRelease = undefined;
    context.daysSinceDigitalRelease = undefined;
    context.daysSincePhysicalRelease = undefined;
    context.daysSinceHomeRelease = undefined;
    context.releaseDateSource = undefined;
    context.edition = undefined;
  }

  return context;
}
