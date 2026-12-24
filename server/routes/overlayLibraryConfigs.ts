import { getRepository } from '@server/datasource';
import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import overlayApplication from '@server/lib/overlayApplication';
import {
  dropMissingLayers,
  normalizeLayerOverrides,
} from '@server/lib/overlays/layerOverrides';
import {
  overlayLibraryService,
  type OverlayItemOutcome,
} from '@server/lib/overlays/OverlayLibraryService';
import { serializeOverlayOutcomeCsv } from '@server/lib/overlays/overlayOutcomeCsv';
import { normalizeOverlaySyncTargets } from '@server/lib/overlays/overlayTargets';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { isAuthenticated } from '@server/middleware/auth';
import { Router } from 'express';

const router = Router();

const parseOutcomeLibraryIds = (value: unknown): string[] | undefined =>
  typeof value === 'string' ? value.split(',').filter(Boolean) : undefined;

/**
 * Helper function to filter out orphaned overlay references
 * Removes references to templates that no longer exist or are inactive
 */
async function cleanOrphanedOverlayReferences(
  config: OverlayLibraryConfig
): Promise<OverlayLibraryConfig> {
  const templateRepository = getRepository(OverlayTemplate);

  // Get all active template IDs
  const activeTemplates = await templateRepository.find({
    where: { isActive: true },
    select: ['id'],
  });
  const activeTemplateIds = new Set(activeTemplates.map((t) => t.id));

  // Filter out references to non-existent or inactive templates
  const removedCount = dropMissingLayers(config, (id) =>
    activeTemplateIds.has(id)
  );

  // If we removed any orphaned references, save the cleaned config
  if (removedCount > 0) {
    const configRepository = getRepository(OverlayLibraryConfig);
    await configRepository.save(config);
    logger.debug('Cleaned orphaned overlay references', {
      libraryId: config.libraryId,
      removedCount,
    });
  }

  return config;
}

// Apply authentication to all routes
router.use(isAuthenticated());

// GET /api/v1/overlay-library-configs - Get all library configurations
router.get('/', async (req, res, next) => {
  try {
    const configRepository = getRepository(OverlayLibraryConfig);

    const configs = await configRepository.find({
      order: { libraryName: 'ASC' },
    });

    // Clean orphaned references for each config
    const cleanedConfigs = await Promise.all(
      configs.map((config) => cleanOrphanedOverlayReferences(config))
    );

    return res.status(200).json({
      configs: cleanedConfigs,
    });
  } catch (error) {
    logger.error('Failed to fetch overlay library configs:', error);
    return next({
      status: 500,
      message: 'Failed to fetch overlay library configs',
    });
  }
});

// GET /api/v1/overlay-library-configs/:libraryId - Get configuration for specific library
router.get('/:libraryId', async (req, res, next) => {
  try {
    const { libraryId } = req.params;
    const configRepository = getRepository(OverlayLibraryConfig);

    const config = await configRepository.findOne({
      where: { libraryId },
    });

    // The season overlay toggle is meaningless without a Maintainerr connection,
    // so the client needs to know whether one exists. Send a boolean, never the
    // hostname or apiKey.
    const { maintainerr } = getSettings();
    const maintainerrConfigured = !!(
      maintainerr?.hostname && maintainerr?.apiKey
    );

    if (!config) {
      // Return empty config if not found
      return res.status(200).json({
        libraryId,
        enabledOverlays: [],
        maintainerrConfigured,
      });
    }

    // Clean orphaned references before returning
    const cleanedConfig = await cleanOrphanedOverlayReferences(config);

    return res.status(200).json({ ...cleanedConfig, maintainerrConfigured });
  } catch (error) {
    logger.error('Failed to fetch overlay library config:', error);
    return next({
      status: 500,
      message: 'Failed to fetch overlay library config',
    });
  }
});

// POST /api/v1/overlay-library-configs/:libraryId - Create or update library configuration
router.post('/:libraryId', async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        error: 'Authentication required',
      });
    }

    const { libraryId } = req.params;
    const { libraryName, mediaType, enabledOverlays, tmdbLanguage } = req.body;

    if (!libraryName || !mediaType) {
      return res.status(400).json({
        error: 'Library name and media type are required',
      });
    }

    if (mediaType !== 'movie' && mediaType !== 'show') {
      return res.status(400).json({
        error: 'Media type must be either movie or show',
      });
    }

    if (!Array.isArray(enabledOverlays)) {
      return res.status(400).json({
        error: 'enabledOverlays must be an array',
      });
    }

    for (const field of [
      'fullSyncTargets',
      'quickSyncTargets',
      'layerOverrides',
    ] as const) {
      if (field in req.body && !Array.isArray(req.body[field])) {
        return res.status(400).json({
          error: `${field} must be an array`,
        });
      }
    }

    const configRepository = getRepository(OverlayLibraryConfig);

    let config = await configRepository.findOne({
      where: { libraryId },
    });

    const fullSyncTargets = normalizeOverlaySyncTargets(
      'fullSyncTargets' in req.body
        ? req.body.fullSyncTargets
        : config?.fullSyncTargets,
      mediaType
    );
    const quickSyncTargets = normalizeOverlaySyncTargets(
      'quickSyncTargets' in req.body
        ? req.body.quickSyncTargets
        : config?.quickSyncTargets,
      mediaType
    );

    if (config) {
      // Update existing — use 'field' in body checks for partial updates
      config.libraryName = libraryName;
      config.mediaType = mediaType;
      config.enabledOverlays = enabledOverlays;
      config.fullSyncTargets = fullSyncTargets;
      config.quickSyncTargets = quickSyncTargets;
      config.tmdbLanguage = tmdbLanguage || undefined;
      if ('layerOverrides' in req.body) {
        config.layerOverrides = normalizeLayerOverrides(
          req.body.layerOverrides,
          mediaType
        );
      }
      if ('enableEpisodeScanning' in req.body) {
        config.enableEpisodeScanning = !!req.body.enableEpisodeScanning;
      }
      if ('qualityMonitoredSeasonsOnly' in req.body) {
        config.qualityMonitoredSeasonsOnly =
          !!req.body.qualityMonitoredSeasonsOnly;
      }
      if ('enableMaintainerrSeasonOverlays' in req.body) {
        config.enableMaintainerrSeasonOverlays =
          !!req.body.enableMaintainerrSeasonOverlays;
      }
      if ('requireAllSeasonsLeaving' in req.body) {
        config.requireAllSeasonsLeaving = !!req.body.requireAllSeasonsLeaving;
      }
      if ('useLatestSeasonDate' in req.body) {
        config.useLatestSeasonDate = !!req.body.useLatestSeasonDate;
      }
    } else {
      // Create new
      config = new OverlayLibraryConfig({
        libraryId,
        libraryName,
        mediaType,
        enabledOverlays,
        layerOverrides: normalizeLayerOverrides(
          req.body.layerOverrides,
          mediaType
        ),
        fullSyncTargets,
        quickSyncTargets,
        tmdbLanguage: tmdbLanguage || undefined,
        enableEpisodeScanning: !!req.body.enableEpisodeScanning,
        qualityMonitoredSeasonsOnly: !!req.body.qualityMonitoredSeasonsOnly,
        enableMaintainerrSeasonOverlays:
          !!req.body.enableMaintainerrSeasonOverlays,
        requireAllSeasonsLeaving: !!req.body.requireAllSeasonsLeaving,
        // Defaults to true, so an absent field must not coerce to false.
        useLatestSeasonDate:
          'useLatestSeasonDate' in req.body
            ? !!req.body.useLatestSeasonDate
            : true,
      });
    }

    const savedConfig = await configRepository.save(config);

    logger.info('Saved overlay library configuration', {
      libraryId,
      libraryName,
      enabledOverlayCount: enabledOverlays.length,
      userId: req.user?.id,
    });

    return res.status(200).json(savedConfig);
  } catch (error) {
    logger.error('Failed to save overlay library config:', error);
    return next({
      status: 500,
      message: 'Failed to save overlay library config',
    });
  }
});

// DELETE /api/v1/overlay-library-configs/:libraryId - Delete library configuration
router.delete('/:libraryId', async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        error: 'Authentication required',
      });
    }

    const { libraryId } = req.params;
    const configRepository = getRepository(OverlayLibraryConfig);

    const config = await configRepository.findOne({
      where: { libraryId },
    });

    if (!config) {
      return res.status(404).json({
        error: 'Configuration not found',
      });
    }

    await configRepository.remove(config);

    logger.info('Deleted overlay library configuration', {
      libraryId,
      userId: req.user?.id,
    });

    return res.status(200).json({
      message: 'Configuration deleted successfully',
    });
  } catch (error) {
    logger.error('Failed to delete overlay library config:', error);
    return next({
      status: 500,
      message: 'Failed to delete overlay library config',
    });
  }
});

// POST /api/v1/overlay-library-configs/:libraryId/apply - Apply overlays to library
router.post('/:libraryId/apply', async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        error: 'Authentication required',
      });
    }

    const { libraryId } = req.params;

    // Check if full overlay application is running
    if (overlayApplication.running) {
      return res.status(409).json({
        error:
          'Full overlay sync is currently running. Please wait for it to complete or cancel it before syncing individual libraries.',
        conflictType: 'full-sync-running',
      });
    }

    // Check if this library is already being processed
    const libraryStatus = overlayLibraryService.getLibraryStatus(libraryId);
    if (libraryStatus.running) {
      return res.status(409).json({
        error: 'This library is already being synced.',
        conflictType: 'library-already-running',
      });
    }

    logger.info('Applying overlays to library', {
      libraryId,
      userId: req.user?.id,
    });

    overlayLibraryService.beginOutcomeRun();
    // Start async overlay application
    overlayLibraryService
      .applyOverlaysToLibrary(libraryId)
      .catch((error: unknown) => {
        logger.error('Overlay application failed', {
          libraryId,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    // Return immediately - overlay application runs in background
    return res.status(202).json({
      message: 'Overlay application started',
      libraryId,
    });
  } catch (error) {
    logger.error('Failed to start overlay application:', error);
    return next({
      status: 500,
      message: 'Failed to start overlay application',
    });
  }
});

// POST /api/v1/overlay-library-configs/:libraryId/stop - Stop overlay application for library
router.post('/:libraryId/stop', (req, res) => {
  const { libraryId } = req.params;

  const result = overlayLibraryService.requestCancellation(libraryId);
  if (result === 'requested') {
    logger.info('Requested cancellation of overlay application', {
      libraryId,
      userId: req.user?.id,
    });
    return res.status(200).json({
      message: 'Stop requested',
      libraryId,
    });
  } else if (result === 'already') {
    return res.status(200).json({
      message: 'Stop already in progress',
      libraryId,
    });
  } else {
    return res.status(404).json({
      error: 'No running job found for this library',
    });
  }
});

// POST /api/v1/overlay-library-configs/:libraryId/apply-items - Apply overlays to specific items
router.post('/:libraryId/apply-items', async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        error: 'Authentication required',
      });
    }

    const { libraryId } = req.params;
    const { ratingKey } = req.body;

    if (!ratingKey || typeof ratingKey !== 'string') {
      return res.status(400).json({
        error: 'ratingKey is required and must be a string',
      });
    }

    // Check if full overlay application is running
    const overlayApplication = (await import('@server/lib/overlayApplication'))
      .default;
    if (overlayApplication.running) {
      return res.status(409).json({
        error:
          'Full overlay sync is currently running. Please wait for it to complete or cancel it before syncing individual items.',
        conflictType: 'full-sync-running',
      });
    }

    // Check if this library is already being processed
    const libraryStatus = overlayLibraryService.getLibraryStatus(libraryId);
    if (libraryStatus.running) {
      return res.status(409).json({
        error: 'This library is already being synced.',
        conflictType: 'library-already-running',
      });
    }

    logger.info('Applying overlays to single item', {
      libraryId,
      ratingKey,
      userId: req.user?.id,
    });

    overlayLibraryService.beginOutcomeRun();
    // Start async overlay application for single item
    overlayLibraryService
      .applyOverlaysToCollectionItems([ratingKey], libraryId)
      .catch((error: unknown) => {
        logger.error('Single item overlay application failed', {
          libraryId,
          ratingKey,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    // Return immediately - overlay application runs in background
    return res.status(202).json({
      message: 'Overlay application started for item',
      libraryId,
      ratingKey,
    });
  } catch (error) {
    logger.error('Failed to start single item overlay application:', error);
    return next({
      status: 500,
      message: 'Failed to start overlay application',
    });
  }
});

// GET /api/v1/overlay-library-configs/status/outcomes/export - Download the current/last sync log
router.get('/status/outcomes/export', (req, res) => {
  const libraryIds = parseOutcomeLibraryIds(req.query.libraryIds);
  const libraries = overlayLibraryService.getItemOutcomeDetails(
    undefined,
    libraryIds
  );
  const omittedItems = libraries.reduce(
    (sum, library) => sum + library.omittedItems,
    0
  );
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="agregarr-overlay-sync-${timestamp}.csv"`
  );
  res.setHeader('X-Agregarr-Omitted-Items', String(omittedItems));
  return res.status(200).send(`\uFEFF${serializeOverlayOutcomeCsv(libraries)}`);
});

// GET /api/v1/overlay-library-configs/status/outcomes - Get per-item sync results on demand
router.get('/status/outcomes', (req, res) => {
  const outcome = req.query.outcome;
  const allowedOutcomes: OverlayItemOutcome[] = [
    'success',
    'error',
    'skipped',
    'filtered',
  ];

  if (
    typeof outcome !== 'string' ||
    !allowedOutcomes.includes(outcome as OverlayItemOutcome)
  ) {
    return res.status(400).json({
      error: `outcome must be one of: ${allowedOutcomes.join(', ')}`,
    });
  }

  const libraryIds = parseOutcomeLibraryIds(req.query.libraryIds);
  const libraries = overlayLibraryService.getItemOutcomeDetails(
    outcome as OverlayItemOutcome,
    libraryIds
  );
  const omittedItems = libraries.reduce(
    (sum, library) => sum + library.omittedItems,
    0
  );

  return res.status(200).json({
    outcome,
    total: libraries.reduce((sum, library) => sum + library.items.length, 0),
    omittedItems,
    truncated: omittedItems > 0,
    libraries,
  });
});

// GET /api/v1/overlay-library-configs/:libraryId/status - Get overlay application status for library
router.get('/:libraryId/status', (req, res) => {
  const { libraryId } = req.params;
  const status = overlayLibraryService.getLibraryStatus(libraryId);
  return res.status(200).json(status);
});

// GET /api/v1/overlay-library-configs/status/all - Get all running libraries and job status
router.get('/status/all', (_req, res) => {
  const runningLibraries = overlayLibraryService.getAllRunningLibraries();
  const pending =
    overlayApplication.status.pending && runningLibraries.length === 0;
  return res.status(200).json({
    runningLibraries,
    lastCompleted: overlayLibraryService.getLastCompletedLibraries(),
    jobStatus: overlayApplication.status,
    pending,
  });
});

export default router;
