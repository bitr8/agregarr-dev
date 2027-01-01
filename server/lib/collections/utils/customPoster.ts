import type PlexAPI from '@server/api/plexapi';
import { getRepository } from '@server/datasource';
import { CollectionMetadata } from '@server/entity/CollectionMetadata';
import { extractErrorMessage } from '@server/lib/collections/core/CollectionUtilities';
import logger from '@server/logger';

export interface CustomPosterOptions {
  customPoster?: string | Record<string, string>;
  libraryKey: string;
  configId?: string;
  collectionName?: string;
  logLabel: string;
}

/**
 * Upload a collection's custom poster unless Plex still shows the one we last uploaded.
 * Never throws: a failed upload is logged and the sync carries on.
 */
export async function applyCustomPoster(
  plexClient: PlexAPI,
  collectionRatingKey: string,
  options: CustomPosterOptions
): Promise<void> {
  const { customPoster, collectionName, logLabel } = options;
  if (!customPoster) {
    return;
  }

  let posterFilename: string | undefined;

  if (typeof customPoster === 'string') {
    // Legacy single poster
    posterFilename = customPoster;
  } else {
    // Per-library poster mapping - get poster for current library
    posterFilename = customPoster[options.libraryKey];
  }

  if (!posterFilename) {
    return;
  }

  try {
    // Get full path to poster file
    const { getPosterPath } = await import('@server/lib/posterStorage');
    const posterPath = getPosterPath(posterFilename);

    // Check if poster needs reapplication using metadata tracking
    const metadataService = (
      await import('@server/lib/metadata/MetadataTrackingService')
    ).default;

    let shouldUploadPoster = true;

    try {
      const currentPosterUrl = await plexClient.getCurrentPosterUrl(
        collectionRatingKey
      );

      // Check if same poster file and URL matches (using filename as "input hash" for custom posters)
      const repo = getRepository(CollectionMetadata);
      const metadata = await repo.findOne({
        where: { plexCollectionRatingKey: collectionRatingKey },
      });

      if (
        metadata?.lastPosterInputHash === posterFilename &&
        metadata?.lastPosterUploadUrl === currentPosterUrl
      ) {
        logger.debug('Custom poster unchanged, skipping reupload', {
          label: logLabel,
          collectionName,
          posterFilename,
        });
        shouldUploadPoster = false;
      }
    } catch (metaError) {
      logger.warn('Metadata check failed, proceeding with upload', {
        label: 'MetadataTracking',
        error:
          metaError instanceof Error ? metaError.message : String(metaError),
      });
      // Fall through to upload
    }

    if (shouldUploadPoster) {
      await plexClient.updateCollectionPoster(collectionRatingKey, posterPath);

      // Get new Plex URL after upload and record metadata
      try {
        const newPlexPosterUrl = await plexClient.getCurrentPosterUrl(
          collectionRatingKey
        );

        if (newPlexPosterUrl) {
          await metadataService.recordPosterApplication(
            collectionRatingKey,
            posterFilename, // Use filename as "input hash" for custom posters
            newPlexPosterUrl,
            {
              configId: options.configId,
              libraryKey: options.libraryKey,
              posterLocalPath: posterFilename, // Track the local file path
            }
          );
        }
      } catch (metaError) {
        logger.error('Failed to record poster metadata, upload succeeded', {
          label: 'MetadataTracking',
          error:
            metaError instanceof Error ? metaError.message : String(metaError),
        });
      }
    }

    logger.debug(
      `Successfully uploaded poster for collection ${collectionName}`,
      {
        label: logLabel,
        collectionRatingKey,
        posterFilename,
      }
    );
  } catch (error) {
    logger.warn(`Failed to upload poster for collection ${collectionName}`, {
      label: logLabel,
      collectionRatingKey,
      posterFilename,
      error: extractErrorMessage(error),
    });
    // Don't fail the entire collection sync if poster upload fails
  }
}
