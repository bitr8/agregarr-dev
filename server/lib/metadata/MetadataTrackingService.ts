import { getRepository } from '@server/datasource';
import { CollectionMetadata } from '@server/entity/CollectionMetadata';
import { MediaItemMetadata } from '@server/entity/MediaItemMetadata';
import logger from '@server/logger';
import { In, IsNull, Not } from 'typeorm';

/**
 * Service for managing collection and media item metadata tracking
 * Prevents redundant uploads by tracking input hashes and Plex upload URLs
 */
class MetadataTrackingService {
  // === COLLECTION POSTER METHODS ===

  async shouldRegeneratePoster(
    collectionRatingKey: string,
    newInputHash: string
  ): Promise<boolean> {
    const repo = getRepository(CollectionMetadata);
    const metadata = await repo.findOne({
      where: { plexCollectionRatingKey: collectionRatingKey },
    });

    if (!metadata?.lastPosterInputHash) {
      logger.debug('No poster metadata found, regeneration needed', {
        label: 'MetadataTracking',
        collectionRatingKey,
      });
      return true;
    }

    const needsRegeneration = metadata.lastPosterInputHash !== newInputHash;

    logger.debug('Poster regeneration check', {
      label: 'MetadataTracking',
      collectionRatingKey,
      needsRegeneration,
      lastHash: metadata.lastPosterInputHash.substring(0, 8),
      newHash: newInputHash.substring(0, 8),
    });

    return needsRegeneration;
  }

  async shouldReapplyPoster(
    collectionRatingKey: string,
    currentPlexUrl: string | null
  ): Promise<boolean> {
    const repo = getRepository(CollectionMetadata);
    const metadata = await repo.findOne({
      where: { plexCollectionRatingKey: collectionRatingKey },
    });

    if (!metadata?.lastPosterUploadUrl) {
      logger.debug('No poster URL tracked, reapplication needed', {
        label: 'MetadataTracking',
        collectionRatingKey,
      });
      return true;
    }

    if (!currentPlexUrl) {
      logger.debug('No current Plex poster, reapplication needed', {
        label: 'MetadataTracking',
        collectionRatingKey,
      });
      return true;
    }

    // Use normalized URL comparison to handle different URL formats
    // (upload://posters/123, /library/metadata/456/thumb/123, http://...?token=xyz)
    const { posterUrlsMatch } = await import('@server/utils/posterUrlHelpers');
    const urlsMatch = posterUrlsMatch(
      metadata.lastPosterUploadUrl,
      currentPlexUrl
    );
    const needsReapplication = !urlsMatch;

    logger.debug('Poster reapplication check', {
      label: 'MetadataTracking',
      collectionRatingKey,
      needsReapplication,
      expectedUrl: metadata.lastPosterUploadUrl,
      currentUrl: currentPlexUrl,
    });

    return needsReapplication;
  }

  async recordPosterApplication(
    collectionRatingKey: string,
    inputHash: string,
    uploadUrl: string,
    options?: {
      configId?: string;
      libraryKey?: string;
      posterLocalPath?: string;
    }
  ): Promise<void> {
    const repo = getRepository(CollectionMetadata);

    let metadata = await repo.findOne({
      where: { plexCollectionRatingKey: collectionRatingKey },
    });

    if (!metadata) {
      metadata = new CollectionMetadata({
        plexCollectionRatingKey: collectionRatingKey,
        collectionConfigId: options?.configId,
        libraryKey: options?.libraryKey,
      });
    }

    metadata.lastPosterInputHash = inputHash;
    metadata.lastPosterUploadUrl = uploadUrl;
    metadata.lastPosterAppliedAt = new Date();
    // save() skips undefined, so only null clears the old file
    Object.assign(metadata, {
      posterLocalPath: options?.posterLocalPath ?? null,
    });

    await repo.save(metadata);

    logger.info('Recorded poster application', {
      label: 'MetadataTracking',
      collectionRatingKey,
      inputHash: inputHash.substring(0, 8),
      uploadUrl,
      posterLocalPath: options?.posterLocalPath,
    });
  }

  async getPosterLocalPath(
    collectionRatingKey: string
  ): Promise<string | null> {
    const repo = getRepository(CollectionMetadata);
    const metadata = await repo.findOne({
      where: { plexCollectionRatingKey: collectionRatingKey },
    });

    return metadata?.posterLocalPath || null;
  }

  async updatePosterLocalPath(
    collectionRatingKey: string,
    posterLocalPath: string | null,
    options?: { configId?: string; libraryKey?: string }
  ): Promise<void> {
    const repo = getRepository(CollectionMetadata);

    let metadata = await repo.findOne({
      where: { plexCollectionRatingKey: collectionRatingKey },
    });

    if (!metadata) {
      metadata = new CollectionMetadata({
        plexCollectionRatingKey: collectionRatingKey,
        collectionConfigId: options?.configId,
        libraryKey: options?.libraryKey,
      });
    }

    Object.assign(metadata, { posterLocalPath });

    await repo.save(metadata);

    logger.debug('Updated poster local path', {
      label: 'MetadataTracking',
      collectionRatingKey,
      posterLocalPath,
    });
  }

  // === WALLPAPER METHODS ===

  async shouldReapplyWallpaper(
    collectionRatingKey: string,
    newFilename: string,
    currentPlexUrl: string | null
  ): Promise<boolean> {
    const repo = getRepository(CollectionMetadata);
    const metadata = await repo.findOne({
      where: { plexCollectionRatingKey: collectionRatingKey },
    });

    // Check if filename changed (acts as input hash)
    if (!metadata || metadata.lastWallpaperFilename !== newFilename) {
      return true;
    }

    // Check if Plex URL matches
    if (!currentPlexUrl || metadata.lastWallpaperUploadUrl !== currentPlexUrl) {
      return true;
    }

    return false;
  }

  async recordWallpaperApplication(
    collectionRatingKey: string,
    filename: string,
    uploadUrl: string,
    options?: { configId?: string; libraryKey?: string }
  ): Promise<void> {
    const repo = getRepository(CollectionMetadata);

    let metadata = await repo.findOne({
      where: { plexCollectionRatingKey: collectionRatingKey },
    });

    if (!metadata) {
      metadata = new CollectionMetadata({
        plexCollectionRatingKey: collectionRatingKey,
        collectionConfigId: options?.configId,
        libraryKey: options?.libraryKey,
      });
    }

    metadata.lastWallpaperFilename = filename;
    metadata.lastWallpaperUploadUrl = uploadUrl;
    metadata.lastWallpaperAppliedAt = new Date();

    await repo.save(metadata);

    logger.info('Recorded wallpaper application', {
      label: 'MetadataTracking',
      collectionRatingKey,
      filename,
      uploadUrl,
    });
  }

  async getAppliedArtworkFilename(
    collectionRatingKey: string,
    kind: 'art' | 'theme'
  ): Promise<string | null> {
    const metadata = await getRepository(CollectionMetadata).findOne({
      where: { plexCollectionRatingKey: collectionRatingKey },
    });
    return (
      (kind === 'art'
        ? metadata?.lastWallpaperFilename
        : metadata?.lastThemeFilename) ?? null
    );
  }

  async clearArtworkRecord(
    collectionRatingKey: string,
    kind: 'art' | 'theme'
  ): Promise<void> {
    await getRepository(CollectionMetadata).update(
      { plexCollectionRatingKey: collectionRatingKey },
      kind === 'art'
        ? {
            lastWallpaperFilename: () => 'NULL',
            lastWallpaperUploadUrl: () => 'NULL',
            lastWallpaperAppliedAt: () => 'NULL',
          }
        : {
            lastThemeFilename: () => 'NULL',
            lastThemeUploadUrl: () => 'NULL',
            lastThemeAppliedAt: () => 'NULL',
          }
    );
  }

  // === THEME METHODS ===

  async shouldReapplyTheme(
    collectionRatingKey: string,
    newFilename: string,
    currentPlexUrl: string | null
  ): Promise<boolean> {
    const repo = getRepository(CollectionMetadata);
    const metadata = await repo.findOne({
      where: { plexCollectionRatingKey: collectionRatingKey },
    });

    if (!metadata || metadata.lastThemeFilename !== newFilename) {
      return true;
    }

    if (!currentPlexUrl || metadata.lastThemeUploadUrl !== currentPlexUrl) {
      return true;
    }

    return false;
  }

  async recordThemeApplication(
    collectionRatingKey: string,
    filename: string,
    uploadUrl: string,
    options?: { configId?: string; libraryKey?: string }
  ): Promise<void> {
    const repo = getRepository(CollectionMetadata);

    let metadata = await repo.findOne({
      where: { plexCollectionRatingKey: collectionRatingKey },
    });

    if (!metadata) {
      metadata = new CollectionMetadata({
        plexCollectionRatingKey: collectionRatingKey,
        collectionConfigId: options?.configId,
        libraryKey: options?.libraryKey,
      });
    }

    metadata.lastThemeFilename = filename;
    metadata.lastThemeUploadUrl = uploadUrl;
    metadata.lastThemeAppliedAt = new Date();

    await repo.save(metadata);

    logger.info('Recorded theme application', {
      label: 'MetadataTracking',
      collectionRatingKey,
      filename,
      uploadUrl,
    });
  }

  // === OVERLAY METHODS (for individual items) ===

  async shouldReapplyOverlay(
    itemRatingKey: string,
    newInputHash: string,
    currentPlexUrl: string | null
  ): Promise<boolean> {
    const repo = getRepository(MediaItemMetadata);
    const metadata = await repo.findOne({
      where: { plexItemRatingKey: itemRatingKey },
    });

    // Check if input hash changed
    if (!metadata || metadata.lastOverlayInputHash !== newInputHash) {
      return true;
    }

    // Check if Plex URL matches
    if (!currentPlexUrl || metadata.lastPosterUploadUrl !== currentPlexUrl) {
      return true;
    }

    return false;
  }

  async recordOverlayApplicationWithBasePoster(
    itemRatingKey: string,
    libraryKey: string,
    overlayInputHash: string,
    ourOverlayPosterUrl: string,
    basePosterInfo: {
      basePosterSource: 'tmdb' | 'plex' | 'local';
      originalPlexPosterUrl: string;
      basePosterFilename: string;
      localPosterModifiedTime?: number | null;
    },
    itemType?: string
  ): Promise<void> {
    const repo = getRepository(MediaItemMetadata);

    let metadata = await repo.findOne({
      where: { plexItemRatingKey: itemRatingKey },
    });

    if (!metadata) {
      metadata = new MediaItemMetadata({
        plexItemRatingKey: itemRatingKey,
        libraryKey: libraryKey,
      });
    }

    // Record the item kind ('movie' | 'show' | 'season' | 'episode') when the caller knows
    // it. Only set when provided so callers that don't supply it (e.g. the
    // poster-reset path) never wipe an existing value.
    if (itemType !== undefined) {
      metadata.itemType = itemType;
    }

    // Update overlay tracking
    metadata.lastOverlayInputHash = overlayInputHash;
    metadata.lastPosterUploadUrl = ourOverlayPosterUrl;
    metadata.lastOverlayAppliedAt = new Date();

    // Update base poster tracking
    metadata.basePosterSource = basePosterInfo.basePosterSource;
    metadata.originalPlexPosterUrl = basePosterInfo.originalPlexPosterUrl;
    metadata.ourOverlayPosterUrl = ourOverlayPosterUrl;
    metadata.basePosterFilename = basePosterInfo.basePosterFilename;
    metadata.localPosterModifiedTime =
      basePosterInfo.localPosterModifiedTime || undefined;

    await repo.save(metadata);

    logger.info('Recorded overlay application with base poster tracking', {
      label: 'MetadataTracking',
      itemRatingKey,
      overlayInputHash: overlayInputHash.substring(0, 8),
      basePosterSource: basePosterInfo.basePosterSource,
    });
  }

  async recordBasePosterReset(
    itemRatingKey: string,
    libraryKey: string,
    basePosterInfo: {
      basePosterSource: 'tmdb' | 'plex' | 'local';
      originalPlexPosterUrl: string;
      basePosterFilename: string;
      localPosterModifiedTime?: number | null;
    },
    itemType?: string
  ): Promise<void> {
    const repo = getRepository(MediaItemMetadata);
    let metadata = await repo.findOne({
      where: { plexItemRatingKey: itemRatingKey },
    });

    if (!metadata) {
      metadata = new MediaItemMetadata({
        plexItemRatingKey: itemRatingKey,
        libraryKey,
      });
    }

    metadata.libraryKey = libraryKey;
    if (itemType !== undefined) metadata.itemType = itemType;

    // A reset row still tracks its reusable clean base, but it must not claim
    // that the currently selected Plex artwork is an Agregarr overlay.
    Object.assign(metadata, {
      lastOverlayInputHash: null,
      lastPosterUploadUrl: null,
      lastOverlayAppliedAt: null,
      ourOverlayPosterUrl: null,
    });
    metadata.basePosterSource = basePosterInfo.basePosterSource;
    metadata.originalPlexPosterUrl = basePosterInfo.originalPlexPosterUrl;
    metadata.basePosterFilename = basePosterInfo.basePosterFilename;
    metadata.localPosterModifiedTime =
      basePosterInfo.localPosterModifiedTime || undefined;

    await repo.save(metadata);

    logger.info('Recorded clean base poster reset', {
      label: 'MetadataTracking',
      itemRatingKey,
      basePosterSource: basePosterInfo.basePosterSource,
    });
  }

  async getItemMetadata(
    itemRatingKey: string
  ): Promise<MediaItemMetadata | null> {
    const repo = getRepository(MediaItemMetadata);
    return await repo.findOne({
      where: { plexItemRatingKey: itemRatingKey },
    });
  }

  /**
   * All tracked season overlay rows for a library. Used by the season
   * cleanup lifecycle to find rows whose season has departed its Maintainerr
   * collection (or Plex) and restore/clear them.
   */
  async getOverlaidSeasonMetadata(
    libraryKey: string
  ): Promise<MediaItemMetadata[]> {
    const repo = getRepository(MediaItemMetadata);
    return await repo.find({
      where: { libraryKey, itemType: 'season' },
    });
  }

  /** Child artwork tracked for a library, used by the user-facing reset job. */
  async getOverlaidChildMetadata(
    libraryKey: string
  ): Promise<MediaItemMetadata[]> {
    const repo = getRepository(MediaItemMetadata);
    return repo.find({
      where: {
        libraryKey,
        itemType: In(['season', 'episode']),
        ourOverlayPosterUrl: Not(IsNull()),
      },
    });
  }

  /**
   * Every library key that still has a tracked season overlay row.
   *
   * The overlay job only visits libraries whose config has an enabled overlay, so
   * a library whose config was deleted - or whose overlays were all switched off -
   * would never be visited again, and its season countdown posters would stay on
   * Plex forever. The job unions this list with its active configs so cleanup
   * stays reachable for exactly those libraries.
   */
  async getLibraryKeysWithSeasonOverlays(): Promise<string[]> {
    const repo = getRepository(MediaItemMetadata);
    // Season rows are few (one per season carrying a countdown), so dedupe in
    // memory rather than putting a raw DISTINCT on the overlay job's critical
    // path.
    const rows = await repo.find({ where: { itemType: 'season' } });
    return Array.from(new Set(rows.map((row) => row.libraryKey)));
  }

  /**
   * Delete a single tracked metadata row by its Plex rating key. Used by the
   * season cleanup lifecycle after a base poster is restored or the item is
   * confirmed gone from Plex.
   */
  async deleteItemMetadata(itemRatingKey: string): Promise<void> {
    const repo = getRepository(MediaItemMetadata);
    await repo.delete({ plexItemRatingKey: itemRatingKey });
  }
}

export default new MetadataTrackingService();
