/**
 * Overlay element interface matching server entity
 * Uses absolute positioning (pixels) like PosterTemplate
 */
export interface OverlayElement {
  id: string;
  layerOrder: number;
  type: 'text' | 'tile' | 'variable' | 'raster' | 'svg' | 'mapped-icon';
  x: number; // Absolute pixels
  y: number; // Absolute pixels
  width: number; // Absolute pixels
  height: number; // Absolute pixels
  rotation?: number; // Rotation in degrees (0-360)
  condition?: ApplicationCondition;
  properties:
    | OverlayTextElementProps
    | OverlayTileElementProps
    | OverlayVariableElementProps
    | OverlayRasterElementProps
    | OverlaySVGElementProps
    | OverlayMappedIconElementProps;
}

export interface OverlayTextElementProps {
  text: string;
  fontSize: number;
  fontFamily: string;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  color: string;
  textAlign: 'left' | 'center' | 'right';
  maxLines?: number;
  opacity?: number; // 0-100
}

export interface ColorScale {
  field: string;
  min: number;
  max: number;
  fromColor: string;
  toColor: string;
  midColor?: string;
}

export interface OverlayTileElementProps {
  fillColor: string;
  fillOpacity: number;
  colorScale?: ColorScale;
  borderColor?: string;
  borderWidth?: number;
  borderRadius?: number; // Deprecated - use individual corners
  borderRadiusTopLeft?: number;
  borderRadiusTopRight?: number;
  borderRadiusBottomLeft?: number;
  borderRadiusBottomRight?: number;
  lockCorners?: boolean; // When true, all corners use topLeft value
}

/**
 * Segment in a variable element (for composing dynamic text)
 */
export interface OverlayVariableSegment {
  type: 'text' | 'variable';
  value?: string; // For type='text' - static text content
  field?: string; // For type='variable' - field name from context (e.g., 'seasonNumber', 'daysUntilRelease')
  format?: string; // For type='variable' with date fields - date format string (e.g., 'YYYY-MM-DD', 'MMM DD')
}

/**
 * Variable element - compose dynamic text from multiple segments
 * Example segments for "SEASON 2 IN 14 DAYS":
 * - { type: 'text', value: 'SEASON ' }
 * - { type: 'variable', field: 'seasonNumber' }
 * - { type: 'text', value: ' IN ' }
 * - { type: 'variable', field: 'daysUntilRelease' }
 * - { type: 'text', value: ' DAYS' }
 */
export interface OverlayVariableElementProps {
  segments: OverlayVariableSegment[]; // Array of text and variable segments
  fontSize: number;
  fontFamily: string;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  color: string;
  textAlign: 'left' | 'center' | 'right';
  opacity?: number; // 0-100
}

export interface OverlayRasterElementProps {
  imagePath: string;
  opacity?: number;
}

export interface OverlaySVGElementProps {
  iconType: 'service-logo' | 'custom-icon' | 'dynamic-icon';
  iconPath?: string;
  dynamicIconField?: string;
  grayscale?: boolean;
  opacity?: number;
}

/**
 * Icon mapping entry - maps a context value to an icon
 * Used by mapped-icon elements to display icons based on field values
 */
export interface IconMapping {
  value: string; // e.g., "English", "German", "4K"
  iconPath: string; // e.g., "/api/v1/posters/icons/user/flag-en.svg"
}

/**
 * Mapped Icon element - displays icons based on context field values
 * Reads a context field (single value or array), looks up each value
 * in the mappings table, and renders the corresponding icon(s)
 */
export interface OverlayMappedIconElementProps {
  field: string; // Context field (e.g., 'audioLanguages', 'resolution')
  mappings: IconMapping[]; // User-defined value → icon mappings

  // Layout configuration
  layout: 'horizontal' | 'vertical' | 'grid';
  iconSize: number; // Icon size in pixels
  spacingX: number; // Horizontal space between icons (can be negative for overlap)
  spacingY: number; // Vertical space between icons (can be negative for overlap)
  spacing?: number; // Deprecated: use spacingX/spacingY. Kept for backward compatibility.
  maxIcons?: number; // Optional limit (0 = unlimited)
  gridColumns?: number; // For grid layout (default 3)

  // Visual options
  grayscale?: boolean;
  opacity?: number; // 0-100
}

/**
 * Overlay template data - single visual design
 * One template = One visual design = One application condition
 */
export interface OverlayTemplateData {
  width: number;
  height: number;
  elements: OverlayElement[];
}

/**
 * Application condition for when to apply an overlay template
 * Uses a flat section-based structure for better UX
 *
 * Structure reads naturally:
 * - Section 1: (rule1 AND rule2 AND rule3)
 * - OR/AND (section operator)
 * - Section 2: (rule4 OR rule5)
 *
 * Example: Show overlay when (views=0 AND dateAdded<X) OR (rating>8)
 */
export interface ApplicationCondition {
  sections: ConditionSection[];
}

/**
 * A section contains rules that combine with AND or OR
 * sectionOperator determines how this section connects to the PREVIOUS section
 */
export interface ConditionSection {
  sectionOperator?: 'and' | 'or'; // How this section combines with previous section (omitted for first section)
  rules: ConditionRule[];
}

/**
 * A single condition rule (field/operator/value)
 * ruleOperator determines how this rule connects to the PREVIOUS rule in the section
 */
export interface ConditionRule {
  ruleOperator?: 'and' | 'or'; // How this rule combines with previous rule (omitted for first rule in section)
  field: string; // e.g., 'imdbRating', 'resolution', 'daysUntilRelease'
  operator:
    | 'eq' // equals
    | 'neq' // not equals
    | 'gt' // greater than
    | 'gte' // greater than or equal
    | 'lt' // less than
    | 'lte' // less than or equal
    | 'in' // value in array
    | 'contains' // string contains
    | 'notContains' // string does not contain
    | 'regex' // regex match
    | 'begins' // string begins with
    | 'ends' // string ends with
    | 'exists'; // field exists (has non-null/undefined value)
  value: string | number | boolean | (string | number)[];
}

/**
 * Context for rendering overlay dynamic fields
 * Used for live preview in the editor
 * Matches server/lib/overlays/OverlayTemplateRenderer.ts OverlayRenderContext
 */
export interface OverlayRenderContext {
  // Ratings (from IMDb API / TMDB / RT API / Plex)
  imdbRating?: number;
  tmdbRating?: number;
  tmdbVoteCount?: number;
  imdbTop250Rank?: number; // IMDb Top 250 ranking (1-250 for movies, 1-250 for TV)
  isImdbTop250?: boolean; // True if item is in IMDb Top 250 list
  rtCriticsScore?: number;
  rtAudienceScore?: number;
  rtCertifiedFresh?: boolean; // True if Rotten Tomatoes Certified Fresh
  rtVerifiedHot?: boolean; // True if Rotten Tomatoes Verified Hot (audience badge)
  plexUserRating?: number; // Plex user rating (0-10 scale where 10 = 5 stars)
  // metacriticScore?: number; // TODO: Implement Metacritic integration

  // TMDB Metadata
  title?: string;
  year?: number;
  director?: string;
  studio?: string;
  network?: string; // For TV shows
  genre?: string;
  runtime?: number;
  runtimeHHMM?: string; // Runtime formatted as "2h 16m"
  tmdbStatus?: string; // TV show status: 'Returning Series', 'Planned', 'Pilot', 'In Production', 'Ended', 'Cancelled'
  tvdbStatus?: string; // TV show status sourced from TVDB: 'RETURNING', 'AIRING', 'ENDED', 'PLANNED'

  // Plex Media Info (from actual file analysis)
  resolution?: string; // '4K', '1080p', '720p'
  width?: number; // Video width in pixels
  height?: number; // Video height in pixels
  aspectRatio?: number; // Aspect ratio (e.g., 2.35)

  versionCount?: number;
  hasMultipleVersions?: boolean;

  // Video specs
  videoCodec?: string; // 'hevc', 'h264', 'av1'
  videoProfile?: string; // 'main', 'high'
  videoFrameRate?: string; // '23.976', '24', '30'
  bitDepth?: number; // 8, 10, 12
  hdr?: boolean; // HDR10/HDR10+
  dolbyVision?: boolean; // Dolby Vision
  dolbyVisionProfile?: number; // Dolby Vision Profile (5, 7, 8, etc.)
  hdr10Plus?: boolean; // HDR10+ dynamic metadata
  colorTrc?: string; // Color transfer characteristic (e.g., 'smpte2084' for HDR10, 'arib' for HLG)

  // Audio specs
  audioCodec?: string; // 'truehd', 'dts', 'aac'
  audioProfile?: string; // Best-track token: 'truehd_atmos', 'plus_atmos', 'dtsx', 'ma', ...
  audioChannels?: number; // 2, 6, 8
  audioChannelLayout?: string; // '5.1', '7.1', 'stereo' (never 'atmos')
  audioFormat?: string; // Full display title (e.g., 'English (Dolby TrueHD Atmos 7.1)')

  // Audio language info
  audioLanguage?: string; // Primary audio track language name (e.g., 'English', 'German')
  audioLanguageCode?: string; // Primary audio track language code (e.g., 'en', 'de')
  audioLanguages?: string[]; // Array of all audio track languages
  audioLanguageCodes?: string[]; // Array of all audio track language codes

  // Subtitle info
  subtitleLanguages?: string[]; // Array of all subtitle languages
  subtitleLanguageCodes?: string[]; // Array of all subtitle language codes
  hasSubtitles?: boolean; // Whether any subtitle tracks are present

  // File info
  container?: string; // 'mkv', 'mp4'
  bitrate?: number; // In kbps
  fileSize?: number; // In bytes
  filePath?: string; // Full file path

  // Playback stats
  viewCount?: number; // Number of times played
  lastPlayed?: Date; // Last playback date
  dateAdded?: Date; // Date added to Plex
  daysSinceAdded?: number; // Days since item was added to Plex
  daysSinceLastPlayed?: number; // Days since item was last played
  lastEpisodeAddedDate?: Date; // Show: date of most recently added episode
  daysSinceLastEpisodeAdded?: number; // Show: days since most recently added episode

  // Status fields (for Coming Soon / New Release)
  // PRIMARY RELEASE DATE - Smart calculated field
  // MOVIES: Earliest of Digital/Physical > Theatrical (+90 days estimate)
  // TV SHOWS: Series premiere date (NOT next episode!)
  releaseDate?: string;
  isEstimatedReleaseDate?: boolean; // releaseDate is the theatrical+90 estimate, not a published date
  daysUntilRelease?: number; // Days until releaseDate
  daysAgo?: number; // Days since releaseDate
  theatricalReleaseDate?: string; // Movies: published theatrical date
  digitalReleaseDate?: string; // Movies: published digital date
  physicalReleaseDate?: string; // Movies: published physical date
  daysSinceTheatricalRelease?: number; // Negative before the date
  daysSinceDigitalRelease?: number;
  daysSincePhysicalRelease?: number;
  daysSinceHomeRelease?: number; // Earliest of digital / physical
  releaseDateSource?: string; // digital, physical, estimate (theatrical+90) or tmdb

  // TV SHOWS - Episode/Season countdowns (separate from releaseDate)
  nextEpisodeAirDate?: string; // Raw date for ANY next episode (including mid-season)
  daysUntilNextEpisode?: number; // Calculated days until ANY next episode
  nextSeasonAirDate?: string; // Raw date for SEASON PREMIERES only (episode 1)
  daysUntilNextSeason?: number; // Calculated days until next SEASON PREMIERE only
  daysAgoNextSeason?: number; // Days since the latest season premiered
  episodesAiringToday?: number;
  todaySeasonNumber?: number;
  todayEpisodeNumber?: number;
  lastAiredEpisodeDate?: string;
  daysSinceLastAiredEpisode?: number;
  lastAiredSeasonNumber?: number;
  lastAiredEpisodeNumber?: number;
  lastAiredEpisodeCount?: number;
  nextEpisodeCount?: number;
  nextFinaleType?: string;
  nextFinaleDate?: string;
  daysUntilNextFinale?: number;
  nextFinaleSeasonNumber?: number;
  nextFinaleEpisodeNumber?: number;
  lastFinaleType?: string;
  lastFinaleDate?: string;
  daysSinceLastFinale?: number;
  nextEpisodeDownloaded?: boolean;
  nextSeasonDownloaded?: boolean;
  nextUndownloadedEpisodeDate?: string;
  daysUntilNextUndownloadedEpisode?: number;
  nextUndownloadedSeasonNumber?: number;
  nextUndownloadedEpisodeNumber?: number;
  episodeAirDate?: string;
  daysSinceEpisodeAired?: number;
  episodeFinaleType?: string;
  seasonReleaseStatus?: string;
  seasonCompletedDate?: string;
  daysSinceSeasonCompleted?: number;
  releasedEpisodeCount?: number;
  localReleasedEpisodeCount?: number;
  missingReleasedEpisodeCount?: number;
  seasonLocalStatus?: string;
  releasedSeasonCount?: number;
  completeSeasonCount?: number;
  missingReleasedSeasonCount?: number;
  partialReleasedSeasonCount?: number;

  totalSeasons?: number;
  seasonsAvailable?: number;

  // Episode information
  seasonNumber?: number;
  episodeNumber?: number;
  episodeLabel?: string; // "SERIES FINALE", "SEASON FINALE", or "EPISODE X"

  // Monitoring status
  isMonitored?: boolean;
  inRadarr?: boolean;
  inSonarr?: boolean;
  downloaded?: boolean;
  missingEpisodeCount?: number; // TV
  radarrTags?: string[]; // Array of Radarr tag names
  sonarrTags?: string[]; // Array of Sonarr tag names

  // Maintainerr integration
  daysUntilAction?: number; // Days until Maintainerr takes action (negative = overdue)

  // Seerr request status ('seerr4k*' is the same for 4K requests); absent = unknown
  seerrRequested?: boolean;
  seerrRequestStatus?: string; // pending | approved | declined | failed | completed | none
  seerrRequestedSeasons?: number[];
  seerrPendingSeasonCount?: number;
  seerrApprovedSeasonCount?: number;
  seerrMediaStatus?: string; // unknown | pending | processing | partially_available | available | deleted
  seerr4kRequested?: boolean;
  seerr4kRequestStatus?: string;
  seerr4kRequestedSeasons?: number[];
  seerr4kPendingSeasonCount?: number;
  seerr4kApprovedSeasonCount?: number;
  seerr4kMediaStatus?: string;

  // Collection membership (populated at runtime from Plex collection contents)
  collection?: string[]; // Array of collection IDs this item belongs to

  edition?: string; // Plex edition, e.g. 'Extended Cut'

  // Plex Labels (item-level tags applied in Plex)
  plexLabels?: string[]; // Array of Plex label tags on this item

  // Streaming provider (from TMDB watch/providers, flatrate only)
  streamingProvider?: string; // Top flatrate provider name by display_priority
  streamingProviderId?: number; // Top flatrate provider ID (stable, for icon mapping)

  // Episode aggregation (populated when enableEpisodeScanning is on for show libraries)
  showResolution?: string;
  showHdr?: boolean;
  showDolbyVision?: boolean;
  showDolbyVisionProfile?: number;
  showAudioCodec?: string;
  showAudioChannels?: number;
  showVideoCodec?: string;
  showBitDepth?: number;

  episodeCount?: number;
  episode4kCount?: number;
  episode4kPercent?: number;
  episodeHdCount?: number;
  episodeHdPercent?: number;
  episodeSdCount?: number;
  episodeSdPercent?: number;
  episodeUnknownResolutionCount?: number;
  episodeHdrCount?: number;
  episodeHdrPercent?: number;
  episodeDvCount?: number;
  episodeDvPercent?: number;
  episodeMultiVersionCount?: number;
  episodeMediaSource?: 'aggregated' | 'show';

  // Item metadata
  isPlaceholder: boolean; // true = Coming Soon item, false = real item in Plex
  mediaType: 'movie' | 'show';

  // Country/Origin
  originCountry?: string; // Primary country of origin (ISO code, e.g., "US")
  originCountries?: string[]; // All countries of origin (ISO codes)
  productionCountry?: string; // Primary production country (ISO code)
  productionCountries?: string[]; // All production countries (ISO codes)

  // Legacy/Deprecated fields
  status?: string;

  // Allow additional fields
  [key: string]:
    | string
    | number
    | boolean
    | Date
    | string[]
    | number[]
    | undefined;
}

/**
 * Fields that return single values (not arrays) - used to simplify UI for mapped icons
 * These fields show a single icon in preview instead of multiple, and hide array-related options
 */
export const SINGLE_VALUE_FIELDS = [
  'network',
  'studio',
  'originCountry',
  'productionCountry',
  'resolution',
  'audioCodec',
  'audioProfile',
  'audioLanguageCode',
  'streamingProvider',
  'streamingProviderId',
  'edition',
];

export const COLLECTION_RANK_PREFIX = 'collectionRank:';

export const isCollectionRankField = (field?: string): boolean =>
  !!field?.startsWith(COLLECTION_RANK_PREFIX);

/**
 * Check if a field is a single-value field
 * Handles both static field names and dynamic prefixes (e.g., contentRating:US)
 */
export function isSingleValueField(field: string): boolean {
  if (SINGLE_VALUE_FIELDS.includes(field)) return true;
  if (field.startsWith('contentRating:')) return true;
  return false;
}

/**
 * Available variable fields organized by category
 * Used for the variable picker in the layer panel
 */
export const AVAILABLE_VARIABLES = {
  ratings: [
    { field: 'imdbRating', label: 'IMDb Rating', example: '8.7' },
    { field: 'tmdbRating', label: 'TMDB Rating', example: '8.4' },
    { field: 'tmdbVoteCount', label: 'TMDB Vote Count', example: '1250' },
    { field: 'imdbTop250Rank', label: 'IMDb Top 250 Rank', example: '42' },
    { field: 'isImdbTop250', label: 'Is IMDb Top 250', example: 'true' },
    { field: 'rtCriticsScore', label: 'RT Critics Score', example: '88' },
    { field: 'rtAudienceScore', label: 'RT Audience Score', example: '85' },
    { field: 'rtCertifiedFresh', label: 'RT Certified Fresh', example: 'true' },
    { field: 'rtVerifiedHot', label: 'RT Verified Hot', example: 'true' },
    { field: 'plexUserRating', label: 'Plex User Rating', example: '8' },
    // { field: 'metacriticScore', label: 'Metacritic Score', example: '73' }, // TODO: Implement Metacritic integration
  ],
  metadata: [
    { field: 'title', label: 'Title', example: 'The Matrix' },
    { field: 'year', label: 'Year', example: '1999' },
    { field: 'director', label: 'Director', example: 'Lana Wachowski' },
    { field: 'studio', label: 'Studio', example: 'Warner Bros.' },
    { field: 'network', label: 'Network (TV)', example: 'AMC' },
    {
      field: 'streamingProvider',
      label: 'Streaming Provider',
      example: 'Netflix',
    },
    { field: 'genre', label: 'Genre', example: 'Sci-Fi' },
    { field: 'runtime', label: 'Runtime (min)', example: '136' },
    { field: 'runtimeHHMM', label: 'Runtime (HHMM)', example: '2h 16m' },
    {
      field: 'tmdbStatus',
      label: 'TMDB Status (TV)',
      example: 'RETURNING',
    },
    {
      field: 'tvdbStatus',
      label: 'TVDB Status (TV)',
      example: 'RETURNING',
    },
  ],
  video: [
    { field: 'versionCount', label: 'Versions', example: '2' },
    { field: 'resolution', label: 'Resolution', example: '4K' },
    { field: 'width', label: 'Width (px)', example: '3840' },
    { field: 'height', label: 'Height (px)', example: '2160' },
    { field: 'aspectRatio', label: 'Aspect Ratio', example: '2.35' },
    { field: 'videoCodec', label: 'Video Codec', example: 'hevc' },
    { field: 'videoProfile', label: 'Video Profile', example: 'main' },
    { field: 'videoFrameRate', label: 'Frame Rate', example: '23.976' },
    { field: 'bitDepth', label: 'Bit Depth', example: '10' },
    { field: 'hdr', label: 'HDR', example: 'true' },
    { field: 'dolbyVision', label: 'Dolby Vision', example: 'true' },
    {
      field: 'dolbyVisionProfile',
      label: 'Dolby Vision Profile',
      example: '7',
    },
    {
      field: 'colorTrc',
      label: 'Color Transfer',
      example: 'smpte2084',
    },
  ],
  audio: [
    {
      field: 'audioFormat',
      label: 'Audio Format',
      example: 'Dolby TrueHD Atmos 7.1',
    },
    { field: 'audioCodec', label: 'Audio Codec', example: 'truehd' },
    {
      field: 'audioProfile',
      label: 'Audio Profile',
      example: 'truehd_atmos',
    },
    { field: 'audioChannels', label: 'Audio Channels', example: '8' },
    { field: 'audioChannelLayout', label: 'Channel Layout', example: '7.1' },
  ],
  language: [
    {
      field: 'audioLanguage',
      label: 'Audio Language (Primary)',
      example: 'English',
    },
    {
      field: 'audioLanguageCode',
      label: 'Audio Language Code (Primary)',
      example: 'en',
    },
    {
      field: 'audioLanguages',
      label: 'Audio Languages (All)',
      example: 'English, German',
    },
    {
      field: 'audioLanguageCodes',
      label: 'Audio Language Codes (All)',
      example: 'en, de',
    },
    {
      field: 'subtitleLanguages',
      label: 'Subtitle Languages',
      example: 'English, German, French',
    },
    {
      field: 'subtitleLanguageCodes',
      label: 'Subtitle Language Codes',
      example: 'en, de, fr',
    },
    { field: 'hasSubtitles', label: 'Has Subtitles', example: 'true' },
  ],
  file: [
    { field: 'container', label: 'Container', example: 'mkv' },
    { field: 'bitrate', label: 'Bitrate (kbps)', example: '15000' },
    { field: 'fileSize', label: 'File Size (bytes)', example: '4500000000' },
    { field: 'filePath', label: 'File Path', example: '/movies/Inception.mkv' },
    { field: 'edition', label: 'Edition', example: 'Extended Cut' },
  ],
  playback: [
    { field: 'viewCount', label: 'View Count', example: '5' },
    { field: 'lastPlayed', label: 'Last Played', example: '2024-01-15' },
    { field: 'dateAdded', label: 'Date Added', example: '2024-01-01' },
    { field: 'daysSinceAdded', label: 'Days Since Added', example: '14' },
    {
      field: 'daysSinceLastPlayed',
      label: 'Days Since Last Played',
      example: '7',
    },
  ],
  collection: [
    { field: 'collectionRank', label: 'Collection Rank', example: '3' },
  ],
  'coming-soon': [
    { field: 'releaseDate', label: 'Release Date', example: 'JAN 15' },
    {
      field: 'isEstimatedReleaseDate',
      label: 'Release Date Is Estimated',
      example: 'false',
    },
    {
      field: 'theatricalReleaseDate',
      label: 'Theatrical Release Date (Movies)',
      example: 'OCT 25',
    },
    {
      field: 'digitalReleaseDate',
      label: 'Digital Release Date (Movies)',
      example: 'DEC 25',
    },
    {
      field: 'physicalReleaseDate',
      label: 'Physical Release Date (Movies)',
      example: 'JAN 14',
    },
    {
      field: 'daysSinceTheatricalRelease',
      label: 'Days Since Theatrical Release (Movies, negative before the date)',
      example: '61',
    },
    {
      field: 'daysSinceDigitalRelease',
      label: 'Days Since Digital Release (Movies, negative before the date)',
      example: '0',
    },
    {
      field: 'daysSincePhysicalRelease',
      label: 'Days Since Physical Release (Movies, negative before the date)',
      example: '-20',
    },
    {
      field: 'daysSinceHomeRelease',
      label:
        'Days Since Home Release (Digital or Physical, negative before the date)',
      example: '0',
    },
    {
      field: 'releaseDateSource',
      label: 'Release Date Source (digital/physical/estimate)',
      example: 'digital',
    },
    { field: 'daysUntilRelease', label: 'Days Until Release', example: '14' },
    {
      field: 'daysAgo',
      label: 'Days Since Release (incl. release day)',
      example: '3',
    },
    {
      field: 'nextEpisodeAirDate',
      label: 'Next Episode Air Date (TV)',
      example: 'JAN 22',
    },
    {
      field: 'daysUntilNextEpisode',
      label: 'Days Until Next Episode (TV)',
      example: '7',
    },
    {
      field: 'nextSeasonAirDate',
      label: 'Next Season Premiere Date (TV)',
      example: 'FEB 05',
    },
    {
      field: 'daysUntilNextSeason',
      label: 'Days Until Next Season (TV)',
      example: '45',
    },
    {
      field: 'daysAgoNextSeason',
      label: 'Days Since Next Season Premiered (TV)',
      example: '7',
    },
    {
      field: 'episodesAiringToday',
      label: 'Episodes Airing Today (TV)',
      example: '1',
    },
    {
      field: 'todaySeasonNumber',
      label: "Today's Season Number (TV)",
      example: '4',
    },
    {
      field: 'todayEpisodeNumber',
      label: "Today's Episode Number (TV)",
      example: '1',
    },
    {
      field: 'lastAiredEpisodeDate',
      label: 'Last Aired Episode Date (TV)',
      example: 'NOV 23',
    },
    {
      field: 'daysSinceLastAiredEpisode',
      label: 'Days Since Last Episode Aired (TV)',
      example: '0',
    },
    {
      field: 'lastAiredSeasonNumber',
      label: 'Last Aired Season Number (TV)',
      example: '4',
    },
    {
      field: 'lastAiredEpisodeNumber',
      label: 'Last Aired Episode Number (TV)',
      example: '1',
    },
    {
      field: 'lastAiredEpisodeCount',
      label: 'Episodes on Last Air Day (TV)',
      example: '8',
    },
    {
      field: 'nextEpisodeCount',
      label: 'Episodes on Next Air Day (TV)',
      example: '8',
    },
    {
      field: 'nextFinaleType',
      label: 'Next Finale Type (TV)',
      example: 'season',
    },
    {
      field: 'nextFinaleDate',
      label: 'Next Finale Date (TV)',
      example: 'NOV 28',
    },
    {
      field: 'daysUntilNextFinale',
      label: 'Days Until Next Finale (TV)',
      example: '6',
    },
    {
      field: 'nextFinaleSeasonNumber',
      label: 'Next Finale Season Number (TV)',
      example: '2',
    },
    {
      field: 'nextFinaleEpisodeNumber',
      label: 'Next Finale Episode Number (TV)',
      example: '10',
    },
    {
      field: 'lastFinaleType',
      label: 'Last Finale Type (TV)',
      example: 'series',
    },
    {
      field: 'lastFinaleDate',
      label: 'Last Finale Date (TV)',
      example: 'APR 14',
    },
    {
      field: 'daysSinceLastFinale',
      label: 'Days Since Last Finale (TV)',
      example: '220',
    },
    {
      field: 'nextEpisodeDownloaded',
      label: 'Next Episode Already Downloaded (TV) - Show Poster',
      example: 'false',
    },
    {
      field: 'nextSeasonDownloaded',
      label: 'Next Season Premiere Already Downloaded (TV) - Show Poster',
      example: 'false',
    },
    {
      field: 'nextUndownloadedEpisodeDate',
      label: 'Next Undownloaded Episode Date (TV)',
      example: 'DEC 07',
    },
    {
      field: 'daysUntilNextUndownloadedEpisode',
      label: 'Days Until Next Undownloaded Episode (TV)',
      example: '11',
    },
    {
      field: 'nextUndownloadedSeasonNumber',
      label: 'Next Undownloaded Season Number (TV)',
      example: '1',
    },
    {
      field: 'nextUndownloadedEpisodeNumber',
      label: 'Next Undownloaded Episode Number (TV)',
      example: '3',
    },
    {
      field: 'episodeAirDate',
      label: 'Episode Air Date (TV) - Episode',
      example: 'NOV 23',
    },
    {
      field: 'daysSinceEpisodeAired',
      label: 'Days Since Episode Aired (TV) - Episode',
      example: '0',
    },
    {
      field: 'episodeFinaleType',
      label: 'Episode Finale Type (TV) - Episode',
      example: 'season',
    },
    {
      field: 'seasonReleaseStatus',
      label: 'Season Release Status (TV) - Season Poster',
      example: 'complete',
    },
    {
      field: 'seasonCompletedDate',
      label: 'Season Completed Date (TV) - Season Poster',
      example: 'MAR 20',
    },
    {
      field: 'daysSinceSeasonCompleted',
      label: 'Days Since Season Completed (TV) - Season Poster',
      example: '12',
    },
    {
      field: 'releasedEpisodeCount',
      label: 'Released Episodes (TV) - Season Poster',
      example: '10',
    },
    {
      field: 'localReleasedEpisodeCount',
      label: 'Released Episodes on File (TV) - Season Poster',
      example: '7',
    },
    {
      field: 'missingReleasedEpisodeCount',
      label: 'Released Episodes Missing (TV)',
      example: '3',
    },
    {
      field: 'seasonLocalStatus',
      label: 'Season Local Status (TV) - Season Poster',
      example: 'partial',
    },
    {
      field: 'releasedSeasonCount',
      label: 'Released Seasons (TV) - Show Poster',
      example: '4',
    },
    {
      field: 'completeSeasonCount',
      label: 'Complete Seasons (TV) - Show Poster',
      example: '3',
    },
    {
      field: 'missingReleasedSeasonCount',
      label: 'Released Seasons Missing (TV) - Show Poster',
      example: '1',
    },
    {
      field: 'partialReleasedSeasonCount',
      label: 'Partly Downloaded Released Seasons (TV) - Show Poster',
      example: '1',
    },
    { field: 'totalSeasons', label: 'Total Seasons (TV)', example: '5' },
    { field: 'seasonsAvailable', label: 'Seasons in Plex (TV)', example: '2' },
    { field: 'seasonNumber', label: 'Season Number', example: '5' },
    { field: 'episodeNumber', label: 'Episode Number', example: '16' },
  ],
  status: [
    {
      field: 'isPlaceholder',
      label: 'Is Placeholder (Coming Soon)',
      example: 'true',
    },
    { field: 'isMonitored', label: 'Is Monitored', example: 'true' },
    { field: 'inRadarr', label: 'In Radarr', example: 'true' },
    { field: 'inSonarr', label: 'In Sonarr', example: 'true' },
    { field: 'downloaded', label: 'Downloaded', example: 'true' },
    {
      field: 'missingEpisodeCount',
      label: 'Missing Episode Count (TV)',
      example: '3',
    },
    { field: 'radarrTags', label: 'Radarr Tags', example: 'english-audio' },
    { field: 'sonarrTags', label: 'Sonarr Tags', example: 'german-audio' },
    {
      field: 'daysUntilAction',
      label: 'Days Until Maintainerr Action',
      example: '5',
    },
  ],
  'episode-media': [
    { field: 'episodeCount', label: 'Episode Count', example: '24' },
    { field: 'episode4kCount', label: '4K Episode Count', example: '18' },
    { field: 'episode4kPercent', label: '4K Episode %', example: '75' },
    { field: 'episodeHdCount', label: 'HD Episode Count', example: '6' },
    { field: 'episodeHdPercent', label: 'HD Episode %', example: '25' },
    { field: 'episodeSdCount', label: 'SD Episode Count', example: '0' },
    { field: 'episodeSdPercent', label: 'SD Episode %', example: '0' },
    {
      field: 'episodeUnknownResolutionCount',
      label: 'Unknown Resolution Episode Count',
      example: '0',
    },
    { field: 'episodeHdrCount', label: 'HDR Episode Count', example: '16' },
    { field: 'episodeHdrPercent', label: 'HDR Episode %', example: '67' },
    { field: 'episodeDvCount', label: 'DV Episode Count', example: '12' },
    { field: 'episodeDvPercent', label: 'DV Episode %', example: '50' },
    {
      field: 'episodeMultiVersionCount',
      label: 'Multi-Version Episode Count',
      example: '3',
    },
    {
      field: 'episodeMediaSource',
      label: 'Media Source',
      example: 'aggregated',
    },
    {
      field: 'lastEpisodeAddedDate',
      label: 'Last Episode Added Date',
      example: '2024-01-01',
    },
    {
      field: 'daysSinceLastEpisodeAdded',
      label: 'Days Since Last Episode Added',
      example: '3',
    },
  ],
  seerr: [
    {
      field: 'seerrRequested',
      label: 'Seerr Requested',
      example: 'true',
    },
    {
      field: 'seerrRequestStatus',
      label: 'Seerr Request Status',
      example: 'approved',
    },
    {
      field: 'seerrRequestedSeasons',
      label: 'Seerr Requested Seasons (TV)',
      example: '1, 2',
    },
    {
      field: 'seerrPendingSeasonCount',
      label: 'Seerr Pending Season Count (TV)',
      example: '0',
    },
    {
      field: 'seerrApprovedSeasonCount',
      label: 'Seerr Approved Season Count (TV)',
      example: '1',
    },
    {
      field: 'seerrMediaStatus',
      label: 'Seerr Media Status',
      example: 'processing',
    },
    {
      field: 'seerr4kRequested',
      label: 'Seerr 4K Requested',
      example: 'false',
    },
    {
      field: 'seerr4kRequestStatus',
      label: 'Seerr 4K Request Status',
      example: 'none',
    },
    {
      field: 'seerr4kRequestedSeasons',
      label: 'Seerr 4K Requested Seasons (TV)',
      example: '',
    },
    {
      field: 'seerr4kPendingSeasonCount',
      label: 'Seerr 4K Pending Season Count (TV)',
      example: '0',
    },
    {
      field: 'seerr4kApprovedSeasonCount',
      label: 'Seerr 4K Approved Season Count (TV)',
      example: '0',
    },
    {
      field: 'seerr4kMediaStatus',
      label: 'Seerr 4K Media Status',
      example: 'unknown',
    },
  ],
  'show-raw': [
    {
      field: 'showResolution',
      label: 'Show Resolution (Raw)',
      example: '1080',
    },
    { field: 'showHdr', label: 'Show HDR (Raw)', example: 'false' },
    { field: 'showDolbyVision', label: 'Show DV (Raw)', example: 'false' },
    {
      field: 'showDolbyVisionProfile',
      label: 'Show DV Profile (Raw)',
      example: '7',
    },
    {
      field: 'showAudioCodec',
      label: 'Show Audio Codec (Raw)',
      example: 'aac',
    },
    {
      field: 'showAudioChannels',
      label: 'Show Audio Channels (Raw)',
      example: '6',
    },
    {
      field: 'showVideoCodec',
      label: 'Show Video Codec (Raw)',
      example: 'h264',
    },
    { field: 'showBitDepth', label: 'Show Bit Depth (Raw)', example: '8' },
  ],
};

/**
 * Condition fields organized by category for the conditions dropdown
 * Different organization than AVAILABLE_VARIABLES - optimized for condition selection
 */
export const CONDITION_FIELD_CATEGORIES = {
  'TMDB Data': [
    { field: 'title', label: 'Title', example: 'The Matrix' },
    { field: 'year', label: 'Year', example: '1999' },
    { field: 'director', label: 'Director', example: 'Lana Wachowski' },
    { field: 'studio', label: 'Studio', example: 'Warner Bros.' },
    { field: 'network', label: 'Network (TV)', example: 'AMC' },
    {
      field: 'streamingProvider',
      label: 'Streaming Provider',
      example: 'Netflix',
    },
    {
      field: 'streamingProviderId',
      label: 'Streaming Provider ID',
      example: '8',
    },
    { field: 'genre', label: 'Genre', example: 'Sci-Fi' },
    { field: 'runtime', label: 'Runtime (min)', example: '136' },
    { field: 'runtimeHHMM', label: 'Runtime (HHMM)', example: '2h 16m' },
    {
      field: 'tmdbStatus',
      label: 'TMDB Status (TV)',
      example: 'RETURNING',
    },
    {
      field: 'tvdbStatus',
      label: 'TVDB Status (TV)',
      example: 'RETURNING',
    },
  ],
  'Plex Data': [
    { field: 'versionCount', label: 'Versions', example: '2' },
    {
      field: 'hasMultipleVersions',
      label: 'Has Multiple Versions',
      example: 'true',
    },
    { field: 'resolution', label: 'Resolution', example: '4K' },
    { field: 'width', label: 'Width (px)', example: '3840' },
    { field: 'height', label: 'Height (px)', example: '2160' },
    { field: 'aspectRatio', label: 'Aspect Ratio', example: '2.35' },
    { field: 'videoCodec', label: 'Video Codec', example: 'hevc' },
    { field: 'videoProfile', label: 'Video Profile', example: 'main' },
    { field: 'videoFrameRate', label: 'Frame Rate', example: '23.976' },
    { field: 'bitDepth', label: 'Bit Depth', example: '10' },
    { field: 'hdr', label: 'HDR', example: 'true' },
    { field: 'dolbyVision', label: 'Dolby Vision', example: 'true' },
    { field: 'hdr10Plus', label: 'HDR10+', example: 'true' },
    {
      field: 'dolbyVisionProfile',
      label: 'Dolby Vision Profile',
      example: '7',
    },
    {
      field: 'colorTrc',
      label: 'Color Transfer',
      example: 'smpte2084',
    },
    {
      field: 'audioFormat',
      label: 'Audio Format',
      example: 'Dolby TrueHD Atmos 7.1',
    },
    { field: 'audioCodec', label: 'Audio Codec', example: 'truehd' },
    {
      field: 'audioProfile',
      label: 'Audio Profile',
      example: 'truehd_atmos',
    },
    { field: 'audioChannels', label: 'Audio Channels', example: '8' },
    { field: 'audioChannelLayout', label: 'Channel Layout', example: '7.1' },
    {
      field: 'audioLanguage',
      label: 'Audio Language (Primary)',
      example: 'English',
    },
    {
      field: 'audioLanguageCode',
      label: 'Audio Language Code (Primary)',
      example: 'en',
    },
    {
      field: 'audioLanguages',
      label: 'Audio Languages (All)',
      example: 'English, German',
    },
    {
      field: 'audioLanguageCodes',
      label: 'Audio Language Codes (All)',
      example: 'en, de',
    },
    {
      field: 'subtitleLanguages',
      label: 'Subtitle Languages',
      example: 'English, German, French',
    },
    {
      field: 'subtitleLanguageCodes',
      label: 'Subtitle Language Codes',
      example: 'en, de, fr',
    },
    { field: 'hasSubtitles', label: 'Has Subtitles', example: 'true' },
    { field: 'container', label: 'Container', example: 'mkv' },
    { field: 'bitrate', label: 'Bitrate (kbps)', example: '15000' },
    { field: 'fileSize', label: 'File Size (bytes)', example: '4500000000' },
    { field: 'filePath', label: 'File Path', example: '/movies/Inception.mkv' },
    { field: 'edition', label: 'Edition', example: 'Extended Cut' },
    { field: 'viewCount', label: 'View Count', example: '5' },
    { field: 'daysSinceAdded', label: 'Days Since Added', example: '14' },
    {
      field: 'daysSinceLastPlayed',
      label: 'Days Since Last Played',
      example: '7',
    },
  ],
  Ratings: [
    { field: 'imdbRating', label: 'IMDb Rating', example: '8.7' },
    { field: 'tmdbRating', label: 'TMDB Rating', example: '8.4' },
    { field: 'tmdbVoteCount', label: 'TMDB Vote Count', example: '1250' },
    { field: 'imdbTop250Rank', label: 'IMDb Top 250 Rank', example: '42' },
    { field: 'isImdbTop250', label: 'Is IMDb Top 250', example: 'true' },
    { field: 'rtCriticsScore', label: 'RT Critics Score', example: '88' },
    { field: 'rtAudienceScore', label: 'RT Audience Score', example: '85' },
    { field: 'rtCertifiedFresh', label: 'RT Certified Fresh', example: 'true' },
    { field: 'rtVerifiedHot', label: 'RT Verified Hot', example: 'true' },
    { field: 'plexUserRating', label: 'Plex User Rating', example: '8' },
    // { field: 'metacriticScore', label: 'Metacritic Score', example: '73' }, // TODO: Implement Metacritic integration
  ],
  Collections: [
    {
      field: 'collection',
      label: 'Collection',
      example: 'IMDb Top 250',
    },
  ],
  Status: [
    { field: 'mediaType', label: 'Media Type (movie/show)', example: 'movie' },
    {
      field: 'isPlaceholder',
      label: 'Is Placeholder (Coming Soon)',
      example: 'true',
    },
    { field: 'daysUntilRelease', label: 'Days Until Release', example: '14' },
    {
      field: 'isEstimatedReleaseDate',
      label: 'Release Date Is Estimated',
      example: 'false',
    },
    {
      field: 'theatricalReleaseDate',
      label: 'Theatrical Release Date (Movies)',
      example: 'OCT 25',
    },
    {
      field: 'digitalReleaseDate',
      label: 'Digital Release Date (Movies)',
      example: 'DEC 25',
    },
    {
      field: 'physicalReleaseDate',
      label: 'Physical Release Date (Movies)',
      example: 'JAN 14',
    },
    {
      field: 'daysSinceTheatricalRelease',
      label: 'Days Since Theatrical Release (Movies), negative before the date',
      example: '61',
    },
    {
      field: 'daysSinceDigitalRelease',
      label: 'Days Since Digital Release (Movies), negative before the date',
      example: '0',
    },
    {
      field: 'daysSincePhysicalRelease',
      label: 'Days Since Physical Release (Movies), negative before the date',
      example: '-20',
    },
    {
      field: 'daysSinceHomeRelease',
      label:
        'Days Since Home Release (Digital or Physical), negative before the date',
      example: '0',
    },
    {
      field: 'releaseDateSource',
      label: 'Release Date Source (digital/physical/estimate)',
      example: 'digital',
    },
    {
      field: 'daysAgo',
      label: 'Days Since Release (incl. release day)',
      example: '3',
    },
    {
      field: 'nextEpisodeAirDate',
      label: 'Next Episode Air Date (TV)',
      example: 'JAN 22',
    },
    {
      field: 'daysUntilNextEpisode',
      label: 'Days Until Next Episode (TV)',
      example: '7',
    },
    {
      field: 'nextSeasonAirDate',
      label: 'Next Season Premiere Date (TV)',
      example: 'FEB 05',
    },
    {
      field: 'daysUntilNextSeason',
      label: 'Days Until Next Season (TV)',
      example: '45',
    },
    {
      field: 'daysAgoNextSeason',
      label: 'Days Since Next Season Premiered (TV)',
      example: '7',
    },
    {
      field: 'episodesAiringToday',
      label: 'Episodes Airing Today (TV)',
      example: '1',
    },
    {
      field: 'todaySeasonNumber',
      label: "Today's Season Number (TV)",
      example: '4',
    },
    {
      field: 'todayEpisodeNumber',
      label: "Today's Episode Number (TV)",
      example: '1',
    },
    {
      field: 'lastAiredEpisodeDate',
      label: 'Last Aired Episode Date (TV)',
      example: 'NOV 23',
    },
    {
      field: 'daysSinceLastAiredEpisode',
      label: 'Days Since Last Episode Aired (TV)',
      example: '0',
    },
    {
      field: 'lastAiredSeasonNumber',
      label: 'Last Aired Season Number (TV)',
      example: '4',
    },
    {
      field: 'lastAiredEpisodeNumber',
      label: 'Last Aired Episode Number (TV)',
      example: '1',
    },
    {
      field: 'lastAiredEpisodeCount',
      label: 'Episodes on Last Air Day (TV)',
      example: '8',
    },
    {
      field: 'nextEpisodeCount',
      label: 'Episodes on Next Air Day (TV)',
      example: '8',
    },
    {
      field: 'nextFinaleType',
      label: 'Next Finale Type (TV)',
      example: 'season',
    },
    {
      field: 'nextFinaleDate',
      label: 'Next Finale Date (TV)',
      example: 'NOV 28',
    },
    {
      field: 'daysUntilNextFinale',
      label: 'Days Until Next Finale (TV)',
      example: '6',
    },
    {
      field: 'nextFinaleSeasonNumber',
      label: 'Next Finale Season Number (TV)',
      example: '2',
    },
    {
      field: 'nextFinaleEpisodeNumber',
      label: 'Next Finale Episode Number (TV)',
      example: '10',
    },
    {
      field: 'lastFinaleType',
      label: 'Last Finale Type (TV)',
      example: 'series',
    },
    {
      field: 'lastFinaleDate',
      label: 'Last Finale Date (TV)',
      example: 'APR 14',
    },
    {
      field: 'daysSinceLastFinale',
      label: 'Days Since Last Finale (TV)',
      example: '220',
    },
    {
      field: 'nextEpisodeDownloaded',
      label: 'Next Episode Already Downloaded (TV) - Show Poster',
      example: 'false',
    },
    {
      field: 'nextSeasonDownloaded',
      label: 'Next Season Premiere Already Downloaded (TV) - Show Poster',
      example: 'false',
    },
    {
      field: 'nextUndownloadedEpisodeDate',
      label: 'Next Undownloaded Episode Date (TV)',
      example: 'DEC 07',
    },
    {
      field: 'daysUntilNextUndownloadedEpisode',
      label: 'Days Until Next Undownloaded Episode (TV)',
      example: '11',
    },
    {
      field: 'nextUndownloadedSeasonNumber',
      label: 'Next Undownloaded Season Number (TV)',
      example: '1',
    },
    {
      field: 'nextUndownloadedEpisodeNumber',
      label: 'Next Undownloaded Episode Number (TV)',
      example: '3',
    },
    {
      field: 'episodeAirDate',
      label: 'Episode Air Date (TV) - Episode',
      example: 'NOV 23',
    },
    {
      field: 'daysSinceEpisodeAired',
      label: 'Days Since Episode Aired (TV) - Episode',
      example: '0',
    },
    {
      field: 'episodeFinaleType',
      label: 'Episode Finale Type (TV) - Episode',
      example: 'season',
    },
    {
      field: 'seasonReleaseStatus',
      label: 'Season Release Status (TV) - Season Poster',
      example: 'complete',
    },
    {
      field: 'seasonCompletedDate',
      label: 'Season Completed Date (TV) - Season Poster',
      example: 'MAR 20',
    },
    {
      field: 'daysSinceSeasonCompleted',
      label: 'Days Since Season Completed (TV) - Season Poster',
      example: '12',
    },
    {
      field: 'releasedEpisodeCount',
      label: 'Released Episodes (TV) - Season Poster',
      example: '10',
    },
    {
      field: 'localReleasedEpisodeCount',
      label: 'Released Episodes on File (TV) - Season Poster',
      example: '7',
    },
    {
      field: 'missingReleasedEpisodeCount',
      label: 'Released Episodes Missing (TV)',
      example: '3',
    },
    {
      field: 'seasonLocalStatus',
      label: 'Season Local Status (TV) - Season Poster',
      example: 'partial',
    },
    {
      field: 'releasedSeasonCount',
      label: 'Released Seasons (TV) - Show Poster',
      example: '4',
    },
    {
      field: 'completeSeasonCount',
      label: 'Complete Seasons (TV) - Show Poster',
      example: '3',
    },
    {
      field: 'missingReleasedSeasonCount',
      label: 'Released Seasons Missing (TV) - Show Poster',
      example: '1',
    },
    {
      field: 'partialReleasedSeasonCount',
      label: 'Partly Downloaded Released Seasons (TV) - Show Poster',
      example: '1',
    },
    { field: 'totalSeasons', label: 'Total Seasons (TV)', example: '5' },
    { field: 'seasonsAvailable', label: 'Seasons in Plex (TV)', example: '2' },
    { field: 'seasonNumber', label: 'Season Number', example: '5' },
    { field: 'episodeNumber', label: 'Episode Number', example: '16' },
    { field: 'isMonitored', label: 'Is Monitored', example: 'true' },
    { field: 'inRadarr', label: 'In Radarr', example: 'true' },
    { field: 'inSonarr', label: 'In Sonarr', example: 'true' },
    { field: 'downloaded', label: 'Downloaded', example: 'true' },
    {
      field: 'missingEpisodeCount',
      label: 'Missing Episode Count (TV)',
      example: '3',
    },
    { field: 'radarrTags', label: 'Radarr Tags', example: 'english-audio' },
    { field: 'sonarrTags', label: 'Sonarr Tags', example: 'german-audio' },
    { field: 'plexLabels', label: 'Plex Label', example: '4K DV' },
    {
      field: 'daysUntilAction',
      label: 'Days Until Maintainerr Action',
      example: '5',
    },
  ],
  'Episode Media': [
    { field: 'episodeCount', label: 'Episode Count', example: '24' },
    { field: 'episode4kCount', label: '4K Episode Count', example: '18' },
    { field: 'episode4kPercent', label: '4K Episode %', example: '75' },
    { field: 'episodeHdCount', label: 'HD Episode Count', example: '6' },
    { field: 'episodeHdPercent', label: 'HD Episode %', example: '25' },
    { field: 'episodeSdCount', label: 'SD Episode Count', example: '0' },
    { field: 'episodeSdPercent', label: 'SD Episode %', example: '0' },
    {
      field: 'episodeUnknownResolutionCount',
      label: 'Unknown Resolution Episode Count',
      example: '0',
    },
    { field: 'episodeHdrCount', label: 'HDR Episode Count', example: '16' },
    { field: 'episodeHdrPercent', label: 'HDR Episode %', example: '67' },
    { field: 'episodeDvCount', label: 'DV Episode Count', example: '12' },
    { field: 'episodeDvPercent', label: 'DV Episode %', example: '50' },
    {
      field: 'episodeMultiVersionCount',
      label: 'Multi-Version Episode Count',
      example: '3',
    },
    {
      field: 'episodeMediaSource',
      label: 'Media Source (aggregated/show)',
      example: 'aggregated',
    },
    {
      field: 'daysSinceLastEpisodeAdded',
      label: 'Days Since Last Episode Added',
      example: '3',
    },
    {
      field: 'showResolution',
      label: 'Show Resolution (Raw)',
      example: '1080',
    },
    { field: 'showHdr', label: 'Show HDR (Raw)', example: 'false' },
    { field: 'showDolbyVision', label: 'Show DV (Raw)', example: 'false' },
    {
      field: 'showDolbyVisionProfile',
      label: 'Show DV Profile (Raw)',
      example: '7',
    },
    {
      field: 'showAudioCodec',
      label: 'Show Audio Codec (Raw)',
      example: 'aac',
    },
    { field: 'showAudioChannels', label: 'Show Channels (Raw)', example: '6' },
    {
      field: 'showVideoCodec',
      label: 'Show Video Codec (Raw)',
      example: 'h264',
    },
    { field: 'showBitDepth', label: 'Show Bit Depth (Raw)', example: '8' },
  ],
  Seerr: [
    {
      field: 'seerrRequested',
      label: 'Seerr Requested',
      example: 'true',
    },
    {
      field: 'seerrRequestStatus',
      label: 'Seerr Request Status',
      example: 'approved',
    },
    {
      field: 'seerrRequestedSeasons',
      label: 'Seerr Requested Seasons (TV)',
      example: '1, 2',
    },
    {
      field: 'seerrPendingSeasonCount',
      label: 'Seerr Pending Season Count (TV)',
      example: '0',
    },
    {
      field: 'seerrApprovedSeasonCount',
      label: 'Seerr Approved Season Count (TV)',
      example: '1',
    },
    {
      field: 'seerrMediaStatus',
      label: 'Seerr Media Status',
      example: 'processing',
    },
    {
      field: 'seerr4kRequested',
      label: 'Seerr 4K Requested',
      example: 'false',
    },
    {
      field: 'seerr4kRequestStatus',
      label: 'Seerr 4K Request Status',
      example: 'none',
    },
    {
      field: 'seerr4kRequestedSeasons',
      label: 'Seerr 4K Requested Seasons (TV)',
      example: '',
    },
    {
      field: 'seerr4kPendingSeasonCount',
      label: 'Seerr 4K Pending Season Count (TV)',
      example: '0',
    },
    {
      field: 'seerr4kApprovedSeasonCount',
      label: 'Seerr 4K Approved Season Count (TV)',
      example: '0',
    },
    {
      field: 'seerr4kMediaStatus',
      label: 'Seerr 4K Media Status',
      example: 'unknown',
    },
  ],
};

/**
 * Get template type based on condition field
 * Used for auto-categorization when creating new templates
 */
export function getTemplateTypeFromConditionField(field: string): string {
  // Check each category
  for (const [category, fields] of Object.entries(CONDITION_FIELD_CATEGORIES)) {
    if (fields.some((f) => f.field === field)) {
      switch (category) {
        case 'TMDB Data':
          return 'metadata';
        case 'Plex Data':
          return 'technical';
        case 'Ratings':
          return 'rating';
        case 'Collections':
          return 'status';
        case 'Status':
          return 'status';
        case 'Seerr':
          return 'status';
        case 'Episode Media':
          return 'technical';
      }
    }
  }
  return 'generic';
}

/**
 * Preview poster info from API
 */
export interface PreviewPosterInfo {
  id: string;
  type: 'movie' | 'tv';
  tmdbId: number;
  filename: string;
  url: string;
}

/**
 * Full overlay template with metadata (as returned from API)
 */
export interface OverlayTemplate {
  id: number;
  name: string;
  description?: string;
  type: 'rating' | 'metadata' | 'technical' | 'status' | 'generic';
  templateData: OverlayTemplateData;
  isDefault: boolean;
  applicationCondition?: ApplicationCondition;
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Sample preview context for testing overlay templates (fallback if API fails)
 */
export const SAMPLE_PREVIEW_CONTEXTS: {
  movie: OverlayRenderContext;
  tv: OverlayRenderContext;
} = {
  movie: {
    title: 'The Matrix',
    year: 1999,
    imdbRating: 8.7,
    tmdbRating: 8.7,
    tmdbVoteCount: 28674,
    imdbTop250Rank: 19,
    isImdbTop250: true,
    rtCriticsScore: 88,
    rtAudienceScore: 85,
    rtCertifiedFresh: true,
    rtVerifiedHot: true,
    plexUserRating: 8,
    // metacriticScore: 73, // TODO: Implement Metacritic integration
    director: 'Lana Wachowski',
    studio: 'Warner Bros.',
    genre: 'Sci-Fi',
    resolution: '4K',
    width: 3840,
    height: 2160,
    aspectRatio: 2.35,
    videoCodec: 'hevc',
    videoProfile: 'main',
    videoFrameRate: '23.976',
    bitDepth: 10,
    hdr: true,
    dolbyVision: true,
    dolbyVisionProfile: 7,
    hdr10Plus: true,
    colorTrc: 'smpte2084',
    audioFormat: 'English (Dolby TrueHD Atmos 7.1)',
    audioCodec: 'truehd',
    audioProfile: 'truehd_atmos',
    audioChannels: 8,
    audioChannelLayout: '7.1',
    audioLanguage: 'English',
    audioLanguageCode: 'en',
    audioLanguages: ['English', 'German'],
    audioLanguageCodes: ['en', 'de'],
    subtitleLanguages: ['English', 'German', 'French'],
    subtitleLanguageCodes: ['en', 'de', 'fr'],
    hasSubtitles: true,
    container: 'mkv',
    bitrate: 15000,
    fileSize: 4500000000,
    versionCount: 2,
    hasMultipleVersions: true,
    viewCount: 5,
    daysSinceAdded: 14,
    daysSinceLastPlayed: 3,
    releaseDate: '2025-02-15', // Primary release date (digital)
    isEstimatedReleaseDate: false,
    theatricalReleaseDate: '2024-11-20',
    digitalReleaseDate: '2025-02-15',
    physicalReleaseDate: '2025-03-04',
    daysSinceTheatricalRelease: 73,
    daysSinceDigitalRelease: -14,
    daysSincePhysicalRelease: -31,
    daysSinceHomeRelease: -14,
    releaseDateSource: 'digital',
    daysUntilRelease: 14,
    runtime: 136,
    runtimeHHMM: '2h 16m',
    isMonitored: true,
    inRadarr: true,
    downloaded: false,
    daysUntilAction: 5,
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
    streamingProvider: 'Netflix',
    streamingProviderId: 8,
    edition: 'Extended Cut',
    plexLabels: ['4K DV', 'HDR'],
    isPlaceholder: true,
    mediaType: 'movie',
    'contentRating:US': 'R',
    'contentRating:GB': '15',
    'contentRating:AU': 'MA15+',
    'contentRating:NZ': 'R16',
    'contentRating:DE': '16',
  },
  tv: {
    title: 'Breaking Bad',
    year: 2008,
    imdbRating: 9.5,
    tmdbRating: 8.9,
    tmdbVoteCount: 16842,
    imdbTop250Rank: 2,
    isImdbTop250: true,
    rtCriticsScore: 96,
    rtAudienceScore: 98,
    // rtCertifiedFresh not included - TV shows don't have Certified Fresh in RT API
    rtVerifiedHot: true,
    plexUserRating: 10,
    // metacriticScore: 96, // TODO: Implement Metacritic integration
    totalSeasons: 5,
    seasonsAvailable: 1,
    seasonNumber: 5,
    episodeNumber: 16,
    network: 'AMC',
    genre: 'Drama',
    runtime: 47,
    runtimeHHMM: '47m',
    tmdbStatus: 'ENDED',
    tvdbStatus: 'ENDED',
    resolution: '1080p',
    width: 1920,
    height: 1080,
    aspectRatio: 1.78,
    videoCodec: 'h264',
    videoProfile: 'high',
    videoFrameRate: '23.976',
    bitDepth: 8,
    hdr10Plus: true,
    audioFormat: 'English (DTS-HD MA 5.1)',
    audioCodec: 'dts',
    audioProfile: 'ma',
    audioChannels: 6,
    audioChannelLayout: '5.1',
    audioLanguage: 'English',
    audioLanguageCode: 'en',
    audioLanguages: ['English'],
    audioLanguageCodes: ['en'],
    subtitleLanguages: ['English', 'Spanish'],
    subtitleLanguageCodes: ['en', 'es'],
    hasSubtitles: true,
    container: 'mkv',
    bitrate: 8000,
    fileSize: 3000000000,
    viewCount: 12,
    daysSinceAdded: 120,
    daysSinceLastPlayed: 7,
    // Getter, not a literal: SAMPLE_PREVIEW_CONTEXTS is a module-level
    // constant, so a plain `new Date(...)` here would freeze at page load
    // and drift against daysSinceLastEpisodeAdded: 3 over time.
    get lastEpisodeAddedDate() {
      return new Date(Date.now() - 3 * 86400000);
    },
    daysSinceLastEpisodeAdded: 3,
    releaseDate: '2008-01-20', // Series premiere (NOT next episode)
    nextEpisodeAirDate: '2025-01-22', // Next episode (any episode, including mid-season)
    daysUntilNextEpisode: 7, // Days until next episode
    nextSeasonAirDate: '2025-02-05', // Next SEASON premiere (episode 1 only)
    daysUntilNextSeason: 45, // Days until next season
    daysAgoNextSeason: undefined, // Not set when season hasn't aired yet
    episodesAiringToday: 1,
    todaySeasonNumber: 2,
    todayEpisodeNumber: 5,
    lastAiredEpisodeDate: '2025-01-08T01:00:00Z',
    daysSinceLastAiredEpisode: 7,
    lastAiredSeasonNumber: 2,
    lastAiredEpisodeNumber: 4,
    lastAiredEpisodeCount: 1,
    nextEpisodeCount: 1,
    nextFinaleType: 'season',
    nextFinaleDate: '2025-02-12T01:00:00Z',
    daysUntilNextFinale: 28,
    nextFinaleSeasonNumber: 2,
    nextFinaleEpisodeNumber: 10,
    lastFinaleType: 'season',
    lastFinaleDate: '2024-03-20T01:00:00Z',
    daysSinceLastFinale: 300,
    nextEpisodeDownloaded: false,
    nextSeasonDownloaded: false,
    nextUndownloadedEpisodeDate: '2025-02-19T01:00:00Z',
    daysUntilNextUndownloadedEpisode: 11,
    nextUndownloadedSeasonNumber: 1,
    nextUndownloadedEpisodeNumber: 3,
    episodeAirDate: '2025-01-22T01:00:00Z',
    daysSinceEpisodeAired: 0,
    episodeFinaleType: 'season',
    seasonReleaseStatus: 'complete',
    seasonCompletedDate: '2024-03-20T01:00:00Z',
    daysSinceSeasonCompleted: 12,
    releasedEpisodeCount: 10,
    localReleasedEpisodeCount: 7,
    missingReleasedEpisodeCount: 3,
    seasonLocalStatus: 'partial',
    releasedSeasonCount: 4,
    completeSeasonCount: 3,
    missingReleasedSeasonCount: 1,
    partialReleasedSeasonCount: 1,
    daysAgo: 0,
    isMonitored: true,
    inSonarr: true,
    downloaded: true,
    missingEpisodeCount: 0,
    daysUntilAction: 12,
    seerrRequested: true,
    seerrRequestStatus: 'approved',
    seerrRequestedSeasons: [1, 2],
    seerrPendingSeasonCount: 0,
    seerrApprovedSeasonCount: 1,
    seerrMediaStatus: 'processing',
    seerr4kRequested: true,
    seerr4kRequestStatus: 'approved',
    seerr4kRequestedSeasons: [1],
    seerr4kPendingSeasonCount: 0,
    seerr4kApprovedSeasonCount: 1,
    seerr4kMediaStatus: 'processing',
    streamingProvider: 'Disney Plus',
    streamingProviderId: 337,
    plexLabels: ['Kids'],
    isPlaceholder: false,
    mediaType: 'show',
    'contentRating:US': 'TV-MA',
    'contentRating:GB': '18',
    'contentRating:AU': 'MA15+',
    'contentRating:NZ': 'R18',
    'contentRating:DE': '16',
    // Episode aggregation fields
    showResolution: '1080',
    showHdr: false,
    showDolbyVision: false,
    showAudioCodec: 'aac',
    showAudioChannels: 6,
    showVideoCodec: 'h264',
    showBitDepth: 8,
    episodeCount: 62,
    episode4kCount: 0,
    episode4kPercent: 0,
    episodeHdCount: 62,
    episodeHdPercent: 100,
    episodeSdCount: 0,
    episodeSdPercent: 0,
    episodeUnknownResolutionCount: 0,
    episodeHdrCount: 0,
    episodeHdrPercent: 0,
    episodeDvCount: 0,
    episodeDvPercent: 0,
    episodeMultiVersionCount: 3,
    hasMultipleVersions: true,
    episodeMediaSource: 'aggregated',
  },
};
