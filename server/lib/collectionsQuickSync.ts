import PlexAPI, { type PlexLibraryItem } from '@server/api/plexapi';
import { placeholdersEnabled } from '@server/constants/placeholders';
import { getRepository } from '@server/datasource';
import { CollectionMissingItems } from '@server/entity/CollectionMissingItems';
import { ComingSoonItem } from '@server/entity/ComingSoonItem';
import type { GhostDeletion } from '@server/lib/placeholders/services/PlaceholderCleanup';
import type { CollectionConfig } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';

/**
 * Match between a recently added Plex item and a stored missing item
 */
interface MissingItemMatch {
  plexItem: PlexLibraryItem;
  missingItem: CollectionMissingItems;
}

interface SwapTarget {
  config: CollectionConfig;
  collectionRatingKey: string;
}

export interface ItemQuickSyncResult {
  libraryId: string;
  title: string;
  itemsMatched: number;
  collectionsUpdated: number;
  itemsAdded: number;
  placeholdersDeleted: number;
}

/**
 * Collections Quick Sync Job
 * Efficiently adds recently downloaded items to collections without full sync
 *
 * Process:
 * 1. Get items recently added to Plex (since last run)
 * 2. Match against stored missing items from previous full sync
 * 3. Add matched items to collections at correct position
 * 4. Cleanup old missing items data (>30 days)
 */
class CollectionsQuickSync {
  public running = false;
  private cancelled = false;
  private currentStage = '';
  public lastCompletedSummary: {
    itemsMatched: number;
    collectionsUpdated: number;
    itemsAdded: number;
    placeholdersDeleted: number;
  } | null = null;

  /**
   * Get current status for UI display
   */
  public get status() {
    return {
      running: this.running,
      cancelled: this.cancelled,
      currentStage: this.currentStage,
    };
  }

  /**
   * Cancel the currently running job
   */
  public cancel(): void {
    this.cancelled = true;
    logger.info('Collections Quick Sync cancellation requested', {
      label: 'Collections Quick Sync',
    });
  }

  /**
   * Set current stage for progress tracking
   */
  private setStage(stage: string): void {
    this.currentStage = stage;
    logger.debug(stage, { label: 'Collections Quick Sync' });
  }

  /**
   * Get Plex client with admin token
   */
  private async getPlexClient(): Promise<PlexAPI> {
    const { getAdminUser } = await import(
      '@server/lib/collections/core/CollectionUtilities'
    );
    const localAdmin = await getAdminUser();

    if (!localAdmin?.plexToken) {
      throw new Error('No local admin Plex token found');
    }

    const settings = getSettings().load();
    return new PlexAPI({
      plexToken: localAdmin.plexToken,
      plexSettings: settings.plex,
    });
  }

  /**
   * Main job execution
   */
  public async run(): Promise<void> {
    this.lastCompletedSummary = null;

    if (this.running) {
      logger.warn('Collections Quick Sync is already running', {
        label: 'Collections Quick Sync',
      });
      return;
    }

    // Skip if full collections sync is running to prevent conflicts
    const collectionsSync = (await import('@server/lib/collectionsSync'))
      .default;
    if (collectionsSync.status.running || collectionsSync.status.pending) {
      logger.info(
        'Full Collections Sync is currently running, skipping Quick Sync',
        {
          label: 'Collections Quick Sync',
        }
      );
      return;
    }

    this.running = true;
    this.cancelled = false;
    this.currentStage = '';

    const startTime = Date.now();
    let itemsMatched = 0;
    let collectionsUpdated = 0;
    let itemsAdded = 0;
    let placeholdersDeleted = 0;
    const foldersNeedingScanByLibrary = new Map<string, GhostDeletion[]>();

    try {
      logger.info('Starting Collections Quick Sync', {
        label: 'Collections Quick Sync',
      });

      // Get last run timestamp (or default to 24 hours ago)
      const settings = getSettings();
      const lastRunStr = settings.main.lastCollectionsQuickSyncAt;
      const cutoffTime = lastRunStr
        ? new Date(lastRunStr).getTime()
        : Date.now() - 24 * 60 * 60 * 1000; // 24 hours default

      logger.info('Checking for items added since last run', {
        label: 'Collections Quick Sync',
        cutoffTime: new Date(cutoffTime).toISOString(),
        isFirstRun: !lastRunStr,
      });

      // Get Plex client
      this.setStage('Connecting to Plex...');
      const plexClient = await this.getPlexClient();

      // Test connection
      const isConnected = await plexClient.getStatus();
      if (!isConnected) {
        throw new Error('Could not connect to Plex server');
      }

      // Get libraries from settings
      const libraries = settings.plex.libraries;

      if (!libraries || libraries.length === 0) {
        logger.warn('No libraries configured', {
          label: 'Collections Quick Sync',
        });
        return;
      }

      // Process each library
      for (const library of libraries) {
        if (this.cancelled) {
          logger.info('Collections Quick Sync cancelled by user', {
            label: 'Collections Quick Sync',
          });
          break;
        }

        this.setStage(`Checking library: ${library.name}...`);

        try {
          // Get recently added items for this library
          const mediaType = library.type === 'show' ? 'show' : 'movie';
          const recentItems = await plexClient.getRecentlyAdded(
            library.key,
            { addedAt: cutoffTime },
            mediaType
          );

          if (!recentItems || recentItems.length === 0) {
            logger.debug('No recently added items in library', {
              label: 'Collections Quick Sync',
              libraryName: library.name,
              libraryKey: library.key,
            });
            continue;
          }

          logger.info('Found recently added items', {
            label: 'Collections Quick Sync',
            libraryName: library.name,
            itemCount: recentItems.length,
          });

          // Fetch full metadata for each item to get external GUIDs (TMDB, IMDB, TVDB)
          // The recentlyAdded endpoint only returns internal Plex GUIDs
          logger.debug('Fetching full metadata for external GUIDs...', {
            label: 'Collections Quick Sync',
            libraryName: library.name,
          });
          const itemsWithMetadata: PlexLibraryItem[] = [];
          const isShowLibrary = library.type === 'show';
          for (const item of recentItems) {
            try {
              // For TV shows, include children so isPlaceholderItem() can check Season 00
              const fullMetadata = await plexClient.getMetadata(
                item.ratingKey,
                { includeChildren: isShowLibrary }
              );
              itemsWithMetadata.push(fullMetadata);
            } catch (error) {
              logger.warn('Failed to fetch metadata for item, skipping', {
                label: 'Collections Quick Sync',
                ratingKey: item.ratingKey,
                title: item.title,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }

          // Clean up placeholders for recently added real items
          this.setStage(
            `Checking placeholders for library: ${library.name}...`
          );
          const cleanupResult = await this.cleanupPlaceholdersForRecentItems(
            itemsWithMetadata,
            library.key,
            plexClient
          );

          placeholdersDeleted += cleanupResult.deletedCount;
          collectionsUpdated += cleanupResult.collectionsUpdated;
          itemsAdded += cleanupResult.itemsAdded;
          if (cleanupResult.cleanedEntries.length > 0) {
            const existing = foldersNeedingScanByLibrary.get(library.key) || [];
            foldersNeedingScanByLibrary.set(library.key, [
              ...existing,
              ...cleanupResult.cleanedEntries,
            ]);
          }

          // Process these items (match and add to collections)
          const result = await this.processRecentItems(
            itemsWithMetadata,
            library.key,
            plexClient
          );

          itemsMatched += result.matched;
          collectionsUpdated += result.collectionsUpdated;
          itemsAdded += result.itemsAdded;
        } catch (error) {
          logger.error('Failed to process library', {
            label: 'Collections Quick Sync',
            libraryName: library.name,
            error: error instanceof Error ? error.message : String(error),
          });
          // Continue with next library
        }
      }

      // Scoped Plex scans of the cleaned folders to remove ghost entries
      if (foldersNeedingScanByLibrary.size > 0) {
        this.setStage('Triggering Plex scans for placeholder cleanup...');
        const { removeGhostEntries } = await import(
          '@server/lib/placeholders/services/PlaceholderCleanup'
        );
        for (const [libraryId, folders] of foldersNeedingScanByLibrary) {
          try {
            await removeGhostEntries(plexClient, libraryId, folders);
            logger.info('Triggered Plex scan after placeholder deletion', {
              label: 'Collections Quick Sync',
              libraryId,
              ghosts: folders.length,
            });
          } catch (error) {
            logger.warn(
              'Failed to trigger Plex scan after placeholder deletion',
              {
                label: 'Collections Quick Sync',
                libraryId,
                error: error instanceof Error ? error.message : String(error),
              }
            );
          }
        }
      }

      // Cleanup old missing items (>30 days)
      this.setStage('Cleaning up old missing items...');
      const cleanedCount = await this.cleanupOldMissingItems();

      // Update last run timestamp
      settings.main.lastCollectionsQuickSyncAt = new Date().toISOString();
      settings.save();

      const duration = Date.now() - startTime;
      logger.info('Collections Quick Sync completed', {
        label: 'Collections Quick Sync',
        duration: `${Math.round(duration / 1000)}s`,
        itemsMatched,
        collectionsUpdated,
        itemsAdded,
        placeholdersDeleted,
        oldItemsCleaned: cleanedCount,
      });

      this.setStage('Quick sync completed');
      this.lastCompletedSummary = {
        itemsMatched,
        collectionsUpdated,
        itemsAdded,
        placeholdersDeleted,
      };
    } catch (error) {
      logger.error('Collections Quick Sync failed', {
        label: 'Collections Quick Sync',
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.running = false;
      this.cancelled = false;
      this.currentStage = '';
    }
  }

  /**
   * Process one known Plex item without scanning every configured library.
   *
   * Posterizarr calls this after its Arr trigger has uploaded artwork. The
   * targeted path deliberately does not advance lastCollectionsQuickSyncAt:
   * doing so would make the next scheduled scan miss unrelated items that were
   * added while this one-item job was running.
   */
  public async runForItem(ratingKey: string): Promise<ItemQuickSyncResult> {
    this.lastCompletedSummary = null;

    if (this.running) {
      throw new Error('Collections Quick Sync is already running');
    }

    const collectionsSync = (await import('@server/lib/collectionsSync'))
      .default;
    if (collectionsSync.status.running || collectionsSync.status.pending) {
      throw new Error('Full Collections Sync is already running');
    }

    this.running = true;
    this.cancelled = false;
    this.currentStage = '';

    try {
      this.setStage(`Loading Plex item ${ratingKey}...`);
      const plexClient = await this.getPlexClient();
      const metadata = await plexClient.getMetadata(ratingKey, {
        includeChildren: true,
      });

      if (metadata.type !== 'movie' && metadata.type !== 'show') {
        throw new Error(
          `Plex item ${ratingKey} is a ${metadata.type}; only movies and shows can be trigger-synced`
        );
      }

      const libraryId = metadata.librarySectionID?.toString();
      if (!libraryId) {
        throw new Error(
          `Plex item ${ratingKey} did not include a library section ID`
        );
      }

      const item = {
        ...metadata,
        guid: metadata.guid || '',
        Media: metadata.Media || [],
      } as PlexLibraryItem;

      this.setStage(`Checking placeholders for: ${metadata.title}...`);
      const cleanupResult = await this.cleanupPlaceholdersForRecentItems(
        [item],
        libraryId,
        plexClient
      );

      if (cleanupResult.cleanedEntries.length > 0) {
        const { removeGhostEntries } = await import(
          '@server/lib/placeholders/services/PlaceholderCleanup'
        );
        await removeGhostEntries(
          plexClient,
          libraryId,
          cleanupResult.cleanedEntries
        );
      }

      this.setStage(`Updating collections for: ${metadata.title}...`);
      const collectionResult = await this.processRecentItems(
        [item],
        libraryId,
        plexClient
      );

      const result: ItemQuickSyncResult = {
        libraryId,
        title: metadata.title,
        itemsMatched: collectionResult.matched,
        collectionsUpdated:
          collectionResult.collectionsUpdated +
          cleanupResult.collectionsUpdated,
        itemsAdded: collectionResult.itemsAdded + cleanupResult.itemsAdded,
        placeholdersDeleted: cleanupResult.deletedCount,
      };

      this.lastCompletedSummary = {
        itemsMatched: result.itemsMatched,
        collectionsUpdated: result.collectionsUpdated,
        itemsAdded: result.itemsAdded,
        placeholdersDeleted: result.placeholdersDeleted,
      };

      logger.info('Targeted Collections Quick Sync completed', {
        label: 'Collections Quick Sync',
        ratingKey,
        ...result,
      });

      return result;
    } finally {
      this.running = false;
      this.cancelled = false;
      this.currentStage = '';
    }
  }

  /**
   * Ensure recent items that are still placeholders carry the exclusion label,
   * so a late-indexed or re-added placeholder cannot leak into filtered hubs.
   */
  private async ensurePlaceholderLabels(
    recentItems: PlexLibraryItem[],
    libraryId: string,
    plexClient: PlexAPI
  ): Promise<void> {
    try {
      const settings = getSettings();
      const configIds = (settings.plex.collectionConfigs ?? [])
        .filter(
          (c) =>
            (Array.isArray(c.libraryId)
              ? c.libraryId.includes(libraryId)
              : c.libraryId === libraryId) && placeholdersEnabled(c)
        )
        .map((c) => c.id);
      if (configIds.length === 0) return;

      const { placeholderContextService } = await import(
        '@server/lib/placeholders/services/PlaceholderContextService'
      );
      const libraryType = settings.plex.libraries?.find(
        (l) => l.key === libraryId
      )?.type;
      const mediaType = libraryType === 'show' ? 'tv' : 'movie';
      const records = (
        await getRepository(ComingSoonItem)
          .createQueryBuilder('placeholder')
          .where('placeholder.mediaType = :mediaType', { mediaType })
          .getMany()
      ).filter((r) =>
        configIds.includes(r.configId.replace(/-source-\d+$/, ''))
      );
      const dbRecordsByTmdb = new Map<number, typeof records>();
      for (const r of records) {
        const list = dbRecordsByTmdb.get(r.tmdbId) ?? [];
        list.push(r);
        dbRecordsByTmdb.set(r.tmdbId, list);
      }
      const editionTitles =
        mediaType === 'tv'
          ? ['trailer', 'placeholder', 'coming soon']
          : ['trailer'];

      for (const item of recentItems) {
        const extended = item as PlexLibraryItem & {
          childCount?: number;
          Children?: { Metadata?: unknown[]; Directory?: unknown[] };
          seasonCount?: number;
          leafCount?: number;
          Label?: { tag: string }[];
        };
        if (
          extended.Label?.some(
            (l) => l.tag?.toLowerCase() === 'trailer-placeholder'
          )
        ) {
          continue;
        }

        const tmdbId = this.extractTmdbId(item);
        const reason: 'db' | 'edition' | undefined =
          tmdbId !== undefined &&
          dbRecordsByTmdb
            .get(tmdbId)
            ?.some((r) => r.plexRatingKey === item.ratingKey)
            ? 'db'
            : editionTitles.includes(
                extended.editionTitle?.toLowerCase().trim() ?? ''
              )
            ? 'edition'
            : undefined;
        if (!reason) continue;

        if (
          !placeholderContextService.isPlaceholderItem({
            type: extended.type,
            guid: extended.guid,
            editionTitle: extended.editionTitle,
            Guid: extended.Guid,
            childCount: extended.childCount,
            Children: extended.Children,
            seasonCount: extended.seasonCount,
            leafCount: extended.leafCount,
          })
        ) {
          continue;
        }

        try {
          await plexClient.addLabelToItem(
            item.ratingKey,
            'trailer-placeholder'
          );
          logger.info('Quick sync: applied missing placeholder label', {
            label: 'Collections Quick Sync',
            title: item.title,
            ratingKey: item.ratingKey,
            reason,
          });
        } catch (error) {
          logger.warn('Quick sync: failed to apply placeholder label', {
            label: 'Collections Quick Sync',
            title: item.title,
            ratingKey: item.ratingKey,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      logger.warn('Quick sync: placeholder label check failed', {
        label: 'Collections Quick Sync',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Check recently added Plex items against placeholders and delete placeholders for real items
   * This prevents placeholder accumulation when real content is added
   */
  private async cleanupPlaceholdersForRecentItems(
    recentItems: PlexLibraryItem[],
    libraryId: string,
    plexClient: PlexAPI
  ): Promise<{
    deletedCount: number;
    affectedLibraries: Set<string>;
    cleanedEntries: GhostDeletion[];
    itemsAdded: number;
    collectionsUpdated: number;
  }> {
    await this.ensurePlaceholderLabels(recentItems, libraryId, plexClient);

    const placeholderRepository = getRepository(ComingSoonItem);
    const { placeholderContextService } = await import(
      '@server/lib/placeholders/services/PlaceholderContextService'
    );
    const { removePlaceholder, resolveRecordPath } = await import(
      '@server/lib/placeholders/placeholderManager'
    );
    const { rootOf } = await import(
      '@server/lib/placeholders/services/PlaceholderCleanup'
    );

    let deletedCount = 0;
    let itemsAdded = 0;
    let collectionsUpdated = 0;
    const affectedLibraries = new Set<string>();
    const cleanedEntries: GhostDeletion[] = [];
    const exclusionCache = new Map<string, Set<string>>();

    // Get all placeholders for this library
    const settings = getSettings();
    // C5: a movie tmdbId N and a TV tmdbId N are unrelated titles - scope every
    // record query/delete to THIS library's media type.
    const library = settings.plex.libraries?.find((l) => l.key === libraryId);
    const libraryMediaType: 'movie' | 'tv' =
      library?.type === 'show' ? 'tv' : 'movie';
    const collectionsForLibrary = settings.plex.collectionConfigs?.filter(
      (c) => c.libraryId === libraryId && placeholdersEnabled(c)
    );

    if (!collectionsForLibrary || collectionsForLibrary.length === 0) {
      return {
        deletedCount: 0,
        affectedLibraries,
        cleanedEntries,
        itemsAdded: 0,
        collectionsUpdated: 0,
      };
    }

    const configIds = collectionsForLibrary.map((c) => c.id);
    const configIdSet = new Set(configIds);
    const placeholders = await placeholderRepository
      .createQueryBuilder('placeholder')
      .where('placeholder.configId IN (:...configIds)', { configIds })
      .getMany();

    if (placeholders.length === 0) {
      return {
        deletedCount: 0,
        affectedLibraries,
        cleanedEntries,
        itemsAdded: 0,
        collectionsUpdated: 0,
      };
    }

    logger.info('Checking recently added items against placeholders', {
      label: 'Collections Quick Sync',
      recentItemsCount: recentItems.length,
      placeholdersCount: placeholders.length,
    });

    // Create lookup map of placeholders by TMDB ID
    const placeholdersByTmdbId = new Map<number, ComingSoonItem[]>();
    for (const placeholder of placeholders) {
      if (!placeholdersByTmdbId.has(placeholder.tmdbId)) {
        placeholdersByTmdbId.set(placeholder.tmdbId, []);
      }
      placeholdersByTmdbId.get(placeholder.tmdbId)?.push(placeholder);
    }

    // Check each recent item
    for (const recentItem of recentItems) {
      const tmdbId = this.extractTmdbId(recentItem);
      if (!tmdbId) continue;

      const matchedPlaceholders = placeholdersByTmdbId.get(tmdbId);
      if (!matchedPlaceholders || matchedPlaceholders.length === 0) continue;

      // Cast to extended type to access optional properties used by placeholder detection
      const itemExtended = recentItem as PlexLibraryItem & {
        childCount?: number;
        Children?: { Metadata?: unknown[]; Directory?: unknown[] };
        seasonCount?: number;
        leafCount?: number;
      };

      // Verify this is real content and not still a placeholder
      const isStillPlaceholder = placeholderContextService.isPlaceholderItem({
        type: itemExtended.type,
        guid: itemExtended.guid,
        editionTitle: itemExtended.editionTitle,
        Guid: itemExtended.Guid,
        childCount: itemExtended.childCount,
        Children: itemExtended.Children,
        seasonCount: itemExtended.seasonCount,
        leafCount: itemExtended.leafCount,
      });

      if (isStillPlaceholder) {
        logger.debug(
          'Skipping placeholder cleanup - Plex item is still a placeholder',
          {
            label: 'Collections Quick Sync',
            title: recentItem.title,
            tmdbId,
          }
        );
        continue;
      }

      // Real content detected - remove label and delete placeholder for ALL collections
      logger.info(
        'Real content detected - deleting placeholder(s) for all collections',
        {
          label: 'Collections Quick Sync',
          title: recentItem.title,
          tmdbId,
          placeholderCount: matchedPlaceholders.length,
        }
      );

      try {
        await plexClient.removeLabelFromItem(
          recentItem.ratingKey,
          'trailer-placeholder'
        );
      } catch (error) {
        logger.debug('Failed to remove placeholder label during quick sync', {
          label: 'Collections Quick Sync',
          title: recentItem.title,
          ratingKey: recentItem.ratingKey,
          error: error instanceof Error ? error.message : String(error),
        });
      }

      // Get ALL placeholder records for this TMDB ID across all collections,
      // scoped to this library's media type (C5).
      const matchedRecords = await placeholderRepository.find({
        where: { tmdbId, mediaType: libraryMediaType },
      });

      // TV edition placeholders are handed over by full sync, which deletes
      // them only once every collection holds the real show.
      const allPlaceholderRecords = matchedRecords.filter(
        (r) =>
          !(
            libraryMediaType === 'tv' && r.placeholderPath.includes('{edition-')
          )
      );
      if (allPlaceholderRecords.length < matchedRecords.length) {
        logger.debug('Leaving TV edition placeholder for full sync hand-over', {
          label: 'Collections Quick Sync',
          title: recentItem.title,
          tmdbId,
        });
      }

      if (allPlaceholderRecords.length === 0) {
        continue;
      }

      const swapTargets =
        libraryMediaType === 'movie'
          ? await this.planRealItemAdds(
              allPlaceholderRecords,
              recentItem,
              collectionsForLibrary,
              plexClient,
              exclusionCache
            )
          : [];

      // Resolve the file from a record whose config is on THIS library (C2/§7),
      // not allPlaceholderRecords[0] blindly (its root may differ).
      const recordForFile =
        allPlaceholderRecords.find((r) =>
          configIdSet.has(r.configId.replace(/-source-\d+$/, ''))
        ) ?? allPlaceholderRecords[0];
      const placeholderPath = recordForFile.placeholderPath;

      // Delete the placeholder file once
      let fileDeleted = false;
      if (placeholderPath) {
        // C2/C4: resolve from the record's OWN config root (legacy-absolute safe).
        const root = rootOf(recordForFile.configId, libraryMediaType);

        if (!root) {
          logger.warn('Library path not configured - skipping file deletion', {
            label: 'Collections Quick Sync',
            title: recentItem.title,
            mediaType: libraryMediaType,
            libraryId,
          });
          continue;
        }

        const fullPath = resolveRecordPath(root, placeholderPath);

        try {
          await removePlaceholder(fullPath, libraryMediaType, {
            source: 'db-record',
            record: recordForFile,
            recordAbsPath: fullPath,
          });
          fileDeleted = true;
          affectedLibraries.add(libraryId);
          // No ratingKey: the record's plexRatingKey may BE the merged real
          // item; let the Sink-2 gate resolve the ghost safely by path.
          cleanedEntries.push({
            filePath: fullPath,
            mediaType: libraryMediaType,
          });
          logger.info('Deleted placeholder file (real content exists)', {
            label: 'Collections Quick Sync',
            title: recentItem.title,
            path: placeholderPath,
            affectedCollections: allPlaceholderRecords.length,
          });
        } catch (error) {
          const code =
            error instanceof Error && 'code' in error
              ? (error as NodeJS.ErrnoException).code
              : undefined;
          if (code === 'ENOENT') {
            // File doesn't exist - that's fine, proceed with database cleanup.
            // Clean up the leftover .comingsoon marker and empty directories
            // so placeholder discovery doesn't re-detect this item every sync.
            const { cleanupPlaceholderRemnants } = await import(
              '@server/lib/placeholders/services/PlaceholderCleanup'
            );
            await cleanupPlaceholderRemnants(fullPath, libraryMediaType);
            fileDeleted = true;
            logger.debug('Placeholder file already deleted', {
              label: 'Collections Quick Sync',
              title: recentItem.title,
              path: fullPath,
            });
          } else {
            // EOWNERSHIP or other: keep ALL DB records (fail-safe).
            logger.error(
              'Failed to delete placeholder file - keeping all database records',
              {
                label: 'Collections Quick Sync',
                title: recentItem.title,
                path: fullPath,
                error: error instanceof Error ? error.message : String(error),
              }
            );
            continue; // Keep ALL database records if file deletion failed
          }
        }
      } else {
        fileDeleted = true; // No file to delete
      }

      // Delete ALL database records for this placeholder across ALL collections
      if (fileDeleted) {
        if (swapTargets.length > 0) {
          const swapped = await this.applyRealItemAdds(
            swapTargets,
            recentItem,
            plexClient
          );
          itemsAdded += swapped.itemsAdded;
          collectionsUpdated += swapped.collectionsUpdated;
        }
        try {
          await placeholderRepository.remove(allPlaceholderRecords);
          deletedCount += allPlaceholderRecords.length;
          logger.info(
            'Deleted placeholder records for all collections (real content exists)',
            {
              label: 'Collections Quick Sync',
              title: recentItem.title,
              tmdbId,
              recordsDeleted: allPlaceholderRecords.length,
              collections: allPlaceholderRecords.map((r) => r.configId),
            }
          );
        } catch (error) {
          logger.error('Failed to delete placeholder database records', {
            label: 'Collections Quick Sync',
            title: recentItem.title,
            tmdbId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    if (deletedCount > 0) {
      logger.info('Placeholder cleanup completed', {
        label: 'Collections Quick Sync',
        deletedCount,
        affectedLibraries: Array.from(affectedLibraries),
      });
    }

    return {
      deletedCount,
      affectedLibraries,
      cleanedEntries,
      itemsAdded,
      collectionsUpdated,
    };
  }

  // Reads only; the adds happen once the placeholder file is actually gone
  private async planRealItemAdds(
    records: ComingSoonItem[],
    realItem: PlexLibraryItem,
    libraryConfigs: CollectionConfig[],
    plexClient: PlexAPI,
    exclusionCache: Map<string, Set<string>>
  ): Promise<SwapTarget[]> {
    const targets: SwapTarget[] = [];
    for (const config of libraryConfigs) {
      const placeholderKeys = new Set(
        records
          .filter((r) => r.configId.replace(/-source-\d+$/, '') === config.id)
          .map((r) => r.plexRatingKey)
          .filter((k): k is string => !!k)
      );
      if (placeholderKeys.size === 0 || this.needsResync(config)) continue;
      const isSmart =
        config.showUnwatchedOnly &&
        !(config.type === 'overseerr' && config.subtype === 'users');
      if (isSmart) continue;
      const collectionKeys = config.collectionRatingKeys?.length
        ? config.collectionRatingKeys
        : config.collectionRatingKey
        ? [config.collectionRatingKey]
        : [];
      if (collectionKeys.length === 0) continue;

      try {
        const excluded = [
          ...(await this.resolveCollectionExcludedKeys(
            config,
            plexClient,
            exclusionCache,
            true
          )),
          ...(await this.resolveLabelExcludedKeys(
            config,
            plexClient,
            exclusionCache,
            true
          )),
        ];
        if (excluded.includes(realItem.ratingKey)) continue;
      } catch (error) {
        logger.warn('Could not check exclusions for placeholder swap', {
          label: 'Collections Quick Sync',
          configId: config.id,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }

      for (const collectionRatingKey of collectionKeys) {
        try {
          const members = await plexClient.getCollectionItemsOrThrow(
            collectionRatingKey
          );
          if (
            !members.includes(realItem.ratingKey) &&
            members.some((m) => placeholderKeys.has(m))
          ) {
            targets.push({ config, collectionRatingKey });
          }
        } catch (error) {
          logger.warn('Could not read collection for placeholder swap', {
            label: 'Collections Quick Sync',
            collectionRatingKey,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    return targets;
  }

  // Appended at the end; the next full sync restores order
  private async applyRealItemAdds(
    targets: SwapTarget[],
    realItem: PlexLibraryItem,
    plexClient: PlexAPI
  ): Promise<{ itemsAdded: number; collectionsUpdated: number }> {
    let itemsAdded = 0;
    let collectionsUpdated = 0;
    for (const { config, collectionRatingKey } of targets) {
      try {
        const { successful } = await plexClient.addItemsToCollection(
          collectionRatingKey,
          [{ ratingKey: realItem.ratingKey, title: realItem.title }]
        );
        if (successful > 0) {
          itemsAdded += successful;
          collectionsUpdated++;
          logger.info('Added real item to collection its placeholder was in', {
            label: 'Collections Quick Sync',
            title: realItem.title,
            collectionName: config.name,
            collectionRatingKey,
          });
        }
      } catch (error) {
        logger.warn('Could not add real item to placeholder collection', {
          label: 'Collections Quick Sync',
          title: realItem.title,
          collectionRatingKey,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { itemsAdded, collectionsUpdated };
  }

  /**
   * Process recently added items - match and add to collections
   */
  private async processRecentItems(
    recentItems: PlexLibraryItem[],
    libraryId: string,
    plexClient: PlexAPI
  ): Promise<{
    matched: number;
    collectionsUpdated: number;
    itemsAdded: number;
  }> {
    let matched = 0;
    let collectionsUpdated = 0;
    let itemsAdded = 0;

    // Match recent items against missing items database
    const matches = await this.matchAgainstMissingItems(recentItems, libraryId);

    if (matches.length === 0) {
      logger.debug('No matches found for recently added items', {
        label: 'Collections Quick Sync',
        libraryId,
        recentItemCount: recentItems.length,
      });
      return { matched, collectionsUpdated, itemsAdded };
    }

    logger.info('Matched recently added items to collections', {
      label: 'Collections Quick Sync',
      libraryId,
      matchCount: matches.length,
    });

    matched = matches.length;

    // Group matches by collection for efficient processing
    const matchesByCollection = new Map<string, MissingItemMatch[]>();
    for (const match of matches) {
      const collectionRatingKey = match.missingItem.collectionRatingKey;
      if (!matchesByCollection.has(collectionRatingKey)) {
        matchesByCollection.set(collectionRatingKey, []);
      }
      matchesByCollection.get(collectionRatingKey)?.push(match);
    }

    // Cache excluded collection items across groups to avoid redundant Plex calls
    const excludedItemsCache = new Map<string, Set<string>>();

    // Process each collection
    for (const [
      collectionRatingKey,
      collectionMatches,
    ] of matchesByCollection) {
      if (this.cancelled) break;

      try {
        // Filter out items excluded by excludeFromCollections / excludeLabels
        const { kept: filteredMatches, collectionExcluded: excludedMatches } =
          await this.filterExcludedItems(
            collectionMatches,
            plexClient,
            excludedItemsCache
          );

        // Clean up DB records for collection-excluded items so they aren't re-attempted
        if (excludedMatches.length > 0) {
          try {
            const repository = getRepository(CollectionMissingItems);
            const excludedIds = excludedMatches.map((m) => m.missingItem.id);
            await repository.delete(excludedIds);
          } catch (cleanupError) {
            logger.warn('Failed to clean up excluded missing item records', {
              label: 'Collections Quick Sync',
              collectionRatingKey,
              error:
                cleanupError instanceof Error
                  ? cleanupError.message
                  : String(cleanupError),
            });
          }
        }

        if (filteredMatches.length === 0) continue;

        const added = await this.addItemsToCollection(
          collectionRatingKey,
          filteredMatches,
          plexClient
        );

        if (added > 0) {
          collectionsUpdated++;
          itemsAdded += added;
        }
      } catch (error) {
        logger.error('Failed to process collection in quick sync', {
          label: 'Collections Quick Sync',
          collectionRatingKey,
          error: error instanceof Error ? error.message : String(error),
        });
        // Continue with next collection
      }
    }

    return { matched, collectionsUpdated, itemsAdded };
  }

  /**
   * Match recent Plex items against stored missing items
   */
  private async matchAgainstMissingItems(
    recentItems: PlexLibraryItem[],
    libraryId: string
  ): Promise<MissingItemMatch[]> {
    const repository = getRepository(CollectionMissingItems);
    const matches: MissingItemMatch[] = [];

    // Get all missing items for this library
    const missingItems = await repository.find({
      where: { libraryId },
    });

    if (missingItems.length === 0) {
      return matches;
    }

    // Create lookup maps for efficient matching
    const missingByTmdbId = new Map<number, CollectionMissingItems[]>();
    const missingByTvdbId = new Map<number, CollectionMissingItems[]>();

    for (const missing of missingItems) {
      if (missing.tmdbId) {
        if (!missingByTmdbId.has(missing.tmdbId)) {
          missingByTmdbId.set(missing.tmdbId, []);
        }
        missingByTmdbId.get(missing.tmdbId)?.push(missing);
      }

      if (missing.tvdbId) {
        if (!missingByTvdbId.has(missing.tvdbId)) {
          missingByTvdbId.set(missing.tvdbId, []);
        }
        missingByTvdbId.get(missing.tvdbId)?.push(missing);
      }
    }

    // Match each recent item
    for (const plexItem of recentItems) {
      // Extract TMDB/TVDB IDs from Plex item GUIDs
      const tmdbId = this.extractTmdbId(plexItem);
      const tvdbId = this.extractTvdbId(plexItem);

      let matchedMissingItems: CollectionMissingItems[] = [];

      // Try matching by TMDB ID first
      if (tmdbId && missingByTmdbId.has(tmdbId)) {
        matchedMissingItems = missingByTmdbId.get(tmdbId) || [];
      }
      // Fallback to TVDB ID (for anime)
      else if (tvdbId && missingByTvdbId.has(tvdbId)) {
        matchedMissingItems = missingByTvdbId.get(tvdbId) || [];
      }

      // Create matches for all collections that were missing this item
      for (const missingItem of matchedMissingItems) {
        matches.push({
          plexItem,
          missingItem,
        });
      }
    }

    return matches;
  }

  /**
   * Extract TMDB ID from Plex item GUIDs
   */
  private extractTmdbId(plexItem: PlexLibraryItem): number | undefined {
    if (!plexItem.Guid) return undefined;

    for (const guid of plexItem.Guid) {
      if (guid.id.startsWith('tmdb://')) {
        const match = guid.id.match(/tmdb:\/\/(\d+)/);
        if (match) {
          return parseInt(match[1], 10);
        }
      }
    }

    return undefined;
  }

  /**
   * Extract TVDB ID from Plex item GUIDs
   */
  private extractTvdbId(plexItem: PlexLibraryItem): number | undefined {
    if (!plexItem.Guid) return undefined;

    for (const guid of plexItem.Guid) {
      if (guid.id.startsWith('tvdb://')) {
        const match = guid.id.match(/tvdb:\/\/(\d+)/);
        if (match) {
          return parseInt(match[1], 10);
        }
      }
    }

    return undefined;
  }

  /**
   * Drop matches excluded by excludeFromCollections or excludeLabels.
   * Only collection-excluded matches are returned for DB cleanup: a label
   * disappears when the real file replaces a placeholder, so label-excluded
   * rows must stay.
   */
  private async filterExcludedItems(
    matches: MissingItemMatch[],
    plexClient: PlexAPI,
    cache: Map<string, Set<string>>
  ): Promise<{
    kept: MissingItemMatch[];
    collectionExcluded: MissingItemMatch[];
  }> {
    const unchanged = { kept: matches, collectionExcluded: [] };
    if (matches.length === 0) return unchanged;

    const firstMatch = matches[0]?.missingItem;
    if (!firstMatch?.configId) return unchanged;

    // Warn if matches have mixed configIds (shouldn't happen, but surface it)
    const mixedConfigs = matches.some(
      (m) => m.missingItem.configId !== firstMatch.configId
    );
    if (mixedConfigs) {
      logger.warn('Mixed configIds in collection group, using first match', {
        label: 'Collections Quick Sync',
        configId: firstMatch.configId,
        collectionRatingKey: firstMatch.collectionRatingKey,
      });
    }

    const config = getSettings().plex.collectionConfigs?.find(
      (c) => c.id === firstMatch.configId
    );
    if (!config) return unchanged;

    const collectionExcludedKeys = await this.resolveCollectionExcludedKeys(
      config,
      plexClient,
      cache
    );
    const labelExcludedKeys = await this.resolveLabelExcludedKeys(
      config,
      plexClient,
      cache
    );

    const collectionExcluded = matches.filter((m) =>
      collectionExcludedKeys.has(m.plexItem.ratingKey)
    );
    const kept = matches.filter(
      (m) =>
        !collectionExcludedKeys.has(m.plexItem.ratingKey) &&
        !labelExcludedKeys.has(m.plexItem.ratingKey)
    );

    const excludedCount = matches.length - kept.length;
    if (excludedCount > 0) {
      logger.info(
        `Excluded ${excludedCount} items from quick sync for "${config.name}"`,
        {
          label: 'Collections Quick Sync',
          configName: config.name,
          excludedCount,
          remainingCount: kept.length,
        }
      );
    }

    return { kept, collectionExcluded };
  }

  private async resolveCollectionExcludedKeys(
    config: CollectionConfig,
    plexClient: PlexAPI,
    cache: Map<string, Set<string>>,
    strict = false
  ): Promise<Set<string>> {
    const excludedRatingKeys = new Set<string>();
    if (!config.excludeFromCollections?.length) return excludedRatingKeys;

    try {
      const settings = getSettings();

      for (const excludedCollectionId of config.excludeFromCollections) {
        const excludedConfig = settings.plex.collectionConfigs?.find(
          (c) => c.id === excludedCollectionId
        );

        if (!excludedConfig?.collectionRatingKey) continue;

        const cacheKey = excludedConfig.collectionRatingKey;

        const cached = cache.get(cacheKey);
        if (cached) {
          for (const key of cached) {
            excludedRatingKeys.add(key);
          }
          continue;
        }

        try {
          const itemKeys = strict
            ? await plexClient.getCollectionItemsOrThrow(cacheKey)
            : await plexClient.getCollectionItems(cacheKey);
          const keySet = new Set(itemKeys);
          cache.set(cacheKey, keySet);
          for (const key of keySet) {
            excludedRatingKeys.add(key);
          }
        } catch (error) {
          if (strict) throw error;
          logger.warn(
            `Failed to fetch items from excluded collection "${excludedConfig.name}"`,
            {
              label: 'Collections Quick Sync',
              configName: config.name,
              excludedCollection: excludedConfig.name,
              error: error instanceof Error ? error.message : String(error),
            }
          );
        }
      }
    } catch (error) {
      if (strict) throw error;
      logger.warn('Failed to apply collection exclusions in quick sync', {
        label: 'Collections Quick Sync',
        configId: config.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return excludedRatingKeys;
  }

  private async resolveLabelExcludedKeys(
    config: CollectionConfig,
    plexClient: PlexAPI,
    cache: Map<string, Set<string>>,
    strict = false
  ): Promise<Set<string>> {
    const excludedRatingKeys = new Set<string>();
    const labels = (config.excludeLabels ?? [])
      .map((label) => label.trim())
      .filter(Boolean);
    if (labels.length === 0) return excludedRatingKeys;

    try {
      const libraryIds = Array.isArray(config.libraryId)
        ? config.libraryId
        : [config.libraryId];
      for (const libraryId of libraryIds) {
        for (const label of labels) {
          const cacheKey = `label:${libraryId}:${label.toLowerCase()}`;
          let keys = cache.get(cacheKey);
          if (!keys) {
            keys = await plexClient.getRatingKeysWithLabel(libraryId, label);
            cache.set(cacheKey, keys);
          }
          for (const key of keys) {
            excludedRatingKeys.add(key);
          }
        }
      }
    } catch (error) {
      if (strict) throw error;
      logger.warn('Failed to apply label exclusions in quick sync', {
        label: 'Collections Quick Sync',
        configId: config.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return new Set();
    }

    return excludedRatingKeys;
  }

  /**
   * Add matched items to a collection at correct position
   */
  private async addItemsToCollection(
    collectionRatingKey: string,
    matches: MissingItemMatch[],
    plexClient: PlexAPI
  ): Promise<number> {
    // Optionally get collection config for logging (configId may be null for multi-collection patterns)
    const settings = getSettings();
    const firstMatch = matches[0]?.missingItem;
    const config = firstMatch?.configId
      ? settings.plex.collectionConfigs?.find(
          (c) => c.id === firstMatch.configId
        )
      : null;

    // Plex moves a re-added member to the end, so only add items not already in
    const fresh = await this.dropExistingMembers(
      collectionRatingKey,
      matches,
      plexClient
    );
    if (fresh.length === 0) {
      return 0;
    }

    if (config && this.needsResync(config)) {
      return this.resyncCollection(
        config,
        collectionRatingKey,
        fresh,
        plexClient
      );
    }

    // Sort matches by original position for correct ordering
    const sortedMatches = fresh.sort(
      (a, b) => a.missingItem.originalPosition - b.missingItem.originalPosition
    );

    // Add items to collection
    const newItems = sortedMatches.map((m) => ({
      ratingKey: m.plexItem.ratingKey,
      title: m.plexItem.title,
    }));

    const { successful, failed } = await plexClient.addItemsToCollection(
      collectionRatingKey,
      newItems
    );

    if (successful > 0) {
      logger.info('Added items to collection', {
        label: 'Collections Quick Sync',
        collectionName: config?.name || 'Unknown Collection',
        collectionRatingKey,
        configId: firstMatch?.configId,
        itemsAdded: successful,
        itemsFailed: failed,
        titles: sortedMatches.map((m) => m.missingItem.title),
      });
    }
    if (failed > 0) {
      logger.warn(
        'Not all items were verified as added to collection - unverified items stay in the retry queue',
        {
          label: 'Collections Quick Sync',
          collectionName: config?.name || 'Unknown Collection',
          collectionRatingKey,
          itemsFailed: failed,
        }
      );
    }

    if (successful === 0) {
      return 0;
    }

    // ponytail: addItemsToCollection reports counts only, not which ratingKeys
    // landed - assume the first `successful` items (by add order) are the
    // verified ones. Upgrade path: have addItemsToCollection return the
    // verified ratingKey set for an exact match.
    const verifiedMatches = sortedMatches.slice(0, successful);
    const repository = getRepository(CollectionMissingItems);
    const missingItemIds = verifiedMatches.map((m) => m.missingItem.id);
    await repository.delete(missingItemIds);

    return successful;
  }

  private async dropExistingMembers(
    collectionRatingKey: string,
    matches: MissingItemMatch[],
    plexClient: PlexAPI
  ): Promise<MissingItemMatch[]> {
    let members: Set<string>;
    try {
      members = new Set(
        await plexClient.getCollectionItemsOrThrow(collectionRatingKey)
      );
    } catch (error) {
      logger.debug('Could not read collection members, adding all matches', {
        label: 'Collections Quick Sync',
        collectionRatingKey,
        error: error instanceof Error ? error.message : String(error),
      });
      return matches;
    }

    const present = matches.filter((m) => members.has(m.plexItem.ratingKey));
    if (present.length === 0) {
      return matches;
    }

    await getRepository(CollectionMissingItems).delete(
      present.map((m) => m.missingItem.id)
    );
    logger.debug('Skipped items already in collection', {
      label: 'Collections Quick Sync',
      collectionRatingKey,
      titles: present.map((m) => m.missingItem.title),
    });
    return matches.filter((m) => !members.has(m.plexItem.ratingKey));
  }

  // Coming Soon order and maxItems depend on the whole source list, which only its own sync knows
  private needsResync(config: CollectionConfig): boolean {
    return config.type === 'comingsoon' && !config.isMultiSource;
  }

  private async resyncCollection(
    config: CollectionConfig,
    collectionRatingKey: string,
    fresh: MissingItemMatch[],
    plexClient: PlexAPI
  ): Promise<number> {
    const { libraryCacheService } = await import(
      '@server/lib/collections/services/LibraryCacheService'
    );
    const { collectionSyncService } = await import(
      '@server/lib/collections/services/CollectionSyncService'
    );
    const { IndividualCollectionScheduler } = await import(
      '@server/lib/collections/services/IndividualCollectionScheduler'
    );

    const libraryId = Array.isArray(config.libraryId)
      ? config.libraryId[0]
      : config.libraryId;

    await IndividualCollectionScheduler.waitForApiAccess(
      config.type,
      config.id,
      config.name,
      libraryId
    );
    let result;
    try {
      const collectionsSync = (await import('@server/lib/collectionsSync'))
        .default;
      if (collectionsSync.status.running || collectionsSync.status.pending) {
        return 0;
      }
      // Loaded under the lock, so it includes whatever an individual sync just added
      const libraryCache = await libraryCacheService.getFreshCache(plexClient);
      const syncService = await collectionSyncService.createSyncService(
        config.type
      );
      result = await syncService.processCollections(
        [config],
        plexClient,
        await plexClient.getAllCollections(),
        new Set(),
        libraryCache,
        { reorderOnly: true }
      );
    } finally {
      IndividualCollectionScheduler.releaseApiAccess(config.type);
    }

    const ratingKey =
      getSettings().plex.collectionConfigs?.find((c) => c.id === config.id)
        ?.collectionRatingKey || collectionRatingKey;
    const members = new Set(await plexClient.getCollectionItems(ratingKey));
    const added = fresh.filter((m) => members.has(m.plexItem.ratingKey));
    if (added.length > 0) {
      await getRepository(CollectionMissingItems).delete(
        added.map((m) => m.missingItem.id)
      );
    }
    logger.info('Re-synced collection for newly added items', {
      label: 'Collections Quick Sync',
      collectionName: config.name,
      collectionRatingKey: ratingKey,
      configId: config.id,
      matched: fresh.length,
      nowInCollection: added.length,
      titles: added.map((m) => m.missingItem.title),
      ...(result?.error && { error: result.error }),
    });
    return added.length;
  }

  /**
   * Cleanup old missing items (>30 days) and orphaned items
   */
  private async cleanupOldMissingItems(): Promise<number> {
    const repository = getRepository(CollectionMissingItems);
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    let totalDeleted = 0;

    // Delete items older than 30 days
    try {
      const oldResult = await repository
        .createQueryBuilder()
        .delete()
        .where('fullSyncTimestamp < :cutoff', { cutoff: thirtyDaysAgo })
        .execute();

      const oldDeleted = oldResult.affected || 0;
      totalDeleted += oldDeleted;

      if (oldDeleted > 0) {
        logger.info('Deleted old missing items', {
          label: 'Collections Quick Sync',
          count: oldDeleted,
          olderThan: '30 days',
        });
      }
    } catch (error) {
      logger.warn('Failed to delete old missing items', {
        label: 'Collections Quick Sync',
        error: error instanceof Error ? error.message : String(error),
      });
    }

    // Delete items for deleted configs (both single and multi-collection patterns)
    try {
      const settings = getSettings();
      const activeCollectionIds =
        settings.plex.collectionConfigs?.map((c) => c.id) || [];

      if (activeCollectionIds.length > 0) {
        const orphanResult = await repository
          .createQueryBuilder()
          .delete()
          .where('configId NOT IN (:...activeIds)', {
            activeIds: activeCollectionIds,
          })
          .execute();

        const orphanDeleted = orphanResult.affected || 0;
        totalDeleted += orphanDeleted;

        if (orphanDeleted > 0) {
          logger.info('Deleted orphaned missing items', {
            label: 'Collections Quick Sync',
            count: orphanDeleted,
            note: 'Removed items for deleted parent configs',
          });
        }
      }
    } catch (error) {
      logger.warn('Failed to delete orphaned missing items', {
        label: 'Collections Quick Sync',
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return totalDeleted;
  }
}

// Export singleton instance
const collectionsQuickSync = new CollectionsQuickSync();
export default collectionsQuickSync;
