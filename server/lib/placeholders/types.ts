/**
 * Coming Soon feature type definitions
 */

/**
 * Options for creating placeholder files
 */
export type TvFolderId = 'tvdb' | 'tmdb';

export interface PlaceholderOptions {
  /** TMDB ID for metadata matching */
  tmdbId: number;
  /** TVDB ID for TV shows */
  tvdbId?: number;
  /** The upcoming season a TV placeholder stands for */
  seasonNumber?: number;
  /** Item title */
  title: string;
  /** Release year */
  year?: number;
  /** Media type */
  mediaType: 'movie' | 'tv';
  /** Plex library path where placeholder should be created */
  libraryPath: string;
  /** Path to downloaded trailer file */
  trailerPath: string;
  /** Folder name from Sonarr (for TV shows to match Sonarr's naming convention) */
  sonarrFolderName?: string;
  /** Movies only: append Plex's {tmdb-ID} hint to the folder name */
  tmdbFolderHint?: boolean;
  /** TV only, no Sonarr folder: append Plex's {tvdb-ID} or {tmdb-ID} hint to the show folder name */
  tvFolderId?: TvFolderId;
}

/**
 * Result of placeholder creation
 */
export interface PlaceholderResult {
  /** Full path to created placeholder file */
  placeholderPath: string;
  /** Filename created */
  filename: string;
}

/**
 * Options for downloading trailers
 */
export interface TrailerDownloadOptions {
  title: string;
  year?: number;
  outputPath: string;
  maxDuration?: number;
}
