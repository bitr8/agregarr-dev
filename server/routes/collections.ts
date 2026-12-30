import PlexAPI from '@server/api/plexapi';
import { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import { serializeCollectionOutcomeCsv } from '@server/lib/collections/collectionOutcomeCsv';
import collectionSyncProgress, {
  type CollectionOutcomeFilter,
} from '@server/lib/collections/CollectionSyncProgress';
import type { PlexCollection } from '@server/lib/collections/core/types';
import {
  nextSyncAt,
  reconcileSchedule,
  toSpec,
  validateScheduleInput,
} from '@server/lib/collections/schedule/syncSchedule';
import { libraryCacheService } from '@server/lib/collections/services/LibraryCacheService';
import { PreExistingCollectionConfigService } from '@server/lib/collections/services/PreExistingCollectionConfigService';
import { OriginalsCollectionSync } from '@server/lib/collections/sources/originals';
import { normalizeFranchiseOverrides } from '@server/lib/collections/utils/franchiseOverrides';
import {
  deleteFranchiseSnapshot,
  mergeFranchiseSnapshots,
  readFranchiseSnapshot,
  type FranchiseSnapshot,
} from '@server/lib/collections/utils/franchiseSnapshot';
import { templateEngine } from '@server/lib/collections/utils/TemplateEngine';
import { TimeRestrictionUtils } from '@server/lib/collections/utils/TimeRestrictionUtils';
import collectionsSync from '@server/lib/collectionsSync';
import rotationGroupService from '@server/lib/rotation/RotationGroupService';
import { syncBusy } from '@server/lib/rotation/syncBusy';
import type {
  CollectionConfig,
  CustomSyncSchedule,
  MultiSourceCombineMode,
  MultiSourceType,
} from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { isAuthenticated } from '@server/middleware/auth';
import { clearNulledFields } from '@server/utils/clearNulledFields';
import { withSupportedTargetUser } from '@server/utils/targetUserSupport';
import { Router } from 'express';

// Plex label can be either a string or an object with a tag property
type PlexLabel = string | { tag: string };

// Extract label text safely
function getLabelText(label: PlexLabel): string {
  return typeof label === 'string'
    ? label
    : typeof label === 'object' && label && 'tag' in label
    ? label.tag
    : '';
}

/**
 * Simple in-memory rate limiter for external URL fetching
 */
class RateLimiter {
  private requests: Map<string, number[]> = new Map();
  private readonly maxRequests = 10; // Max requests per window
  private readonly windowMs = 60000; // 1 minute window

  isAllowed(identifier: string): boolean {
    const now = Date.now();
    const requests = this.requests.get(identifier) || [];

    // Remove requests outside the window
    const validRequests = requests.filter((time) => now - time < this.windowMs);

    if (validRequests.length >= this.maxRequests) {
      return false;
    }

    // Add current request
    validRequests.push(now);
    this.requests.set(identifier, validRequests);

    return true;
  }
}

export const rateLimiter = new RateLimiter();

/**
 * Validate and sanitize external URLs for security
 */
export function validateExternalUrl(
  url: string,
  type: string
): { isValid: boolean; error?: string; sanitizedUrl?: string } {
  try {
    const urlObj = new URL(url);

    // Only allow HTTPS URLs for security
    if (urlObj.protocol !== 'https:') {
      return { isValid: false, error: 'Only HTTPS URLs are allowed' };
    }

    // Validate allowed domains based on collection type
    const allowedDomains = {
      trakt: ['trakt.tv', 'app.trakt.tv'],
      tmdb: ['www.themoviedb.org', 'themoviedb.org'],
      imdb: ['www.imdb.com', 'imdb.com'],
      mdblist: ['mdblist.com', 'www.mdblist.com'],
      tvdb: ['thetvdb.com', 'www.thetvdb.com'],
      letterboxd: ['letterboxd.com', 'www.letterboxd.com'],
      anilist: ['anilist.co', 'www.anilist.co'],
    };

    const validDomains = allowedDomains[type as keyof typeof allowedDomains];
    if (!validDomains || !validDomains.includes(urlObj.hostname)) {
      return {
        isValid: false,
        error: `Invalid domain for ${type} collection. Allowed domains: ${validDomains?.join(
          ', '
        )}`,
      };
    }

    // Validate URL patterns for each service
    switch (type) {
      case 'trakt':
        if (
          !urlObj.pathname.match(/^\/users\/[^/]+\/lists\/[^/?]+\/?$/) &&
          !urlObj.pathname.match(/^\/lists\/official\/[^/?]+\/?$/)
        ) {
          return {
            isValid: false,
            error:
              'Invalid Trakt list URL format. Expected: https://trakt.tv/users/username/lists/listname or https://app.trakt.tv/users/username/lists/listname',
          };
        }
        break;
      case 'tmdb':
        if (
          !urlObj.pathname.match(
            /^\/(collection\/\d+|list\/\d+|network\/\d+|company\/\d+(?:-[^/]+)?\/(?:movie|tv))/
          )
        ) {
          return {
            isValid: false,
            error:
              'Invalid TMDB URL format. Expected: collection, list, network, or company URL (e.g., https://www.themoviedb.org/collection/123456, /list/310, /network/213, or /company/7505/movie)',
          };
        }
        break;
      case 'imdb':
        if (
          !urlObj.pathname.match(/^\/list\/ls\d+\/?$/) &&
          !urlObj.pathname.match(/^\/user\/ur\d+\/watchlist\/?$/)
        ) {
          return {
            isValid: false,
            error:
              'Invalid IMDb URL format. Expected: https://www.imdb.com/list/ls123456789 or https://www.imdb.com/user/ur12345678/watchlist',
          };
        }
        break;
      case 'mdblist':
        if (
          !urlObj.pathname.match(
            /^\/lists\/(?:\d+|official\/(?:movies|shows)\/[^/?]+|[^/]+\/[^/?]+)\/?$/
          )
        ) {
          return {
            isValid: false,
            error:
              'Invalid MDBList list URL format. Expected: https://mdblist.com/lists/username/listname or https://mdblist.com/lists/123456',
          };
        }
        break;
      case 'tvdb':
        if (!urlObj.pathname.match(/^\/lists\/[A-Za-z0-9_-]+\/?$/)) {
          return {
            isValid: false,
            error:
              'Invalid TVDB list URL format. Expected: https://thetvdb.com/lists/listname or https://thetvdb.com/lists/123456',
          };
        }
        break;
      case 'letterboxd':
        if (
          !urlObj.pathname.match(/^\/[^/]+\/list\/[^/?]+\/?$/) &&
          !urlObj.pathname.match(/^\/[^/]+\/watchlist\/?$/) &&
          !urlObj.pathname.match(/^\/[^/]+\/films\/.*/)
        ) {
          return {
            isValid: false,
            error:
              'Invalid Letterboxd URL format. Expected: https://letterboxd.com/username/list/listname, https://letterboxd.com/username/watchlist/, or https://letterboxd.com/username/films/...',
          };
        }
        break;
      case 'anilist': {
        // Patterns the sync handles:
        // - https://anilist.co/user/:username/animelist/:listname (custom lists)
        // - https://anilist.co/search/anime?... (with optional path segment like /this-season, /popular)
        const anilistPattern =
          /^(?:\/user\/[^/]+\/(?:animelist|list)\/[^/?]+|\/search\/anime(?:\/[^/?]+)?)(?:\/)?$/;

        // Allow the pattern to match either the pathname or a search path with query params
        if (!urlObj.pathname.match(anilistPattern)) {
          return {
            isValid: false,
            error:
              'Invalid AniList URL format. Expected one of: https://anilist.co/user/username/animelist/listname or https://anilist.co/search/anime?...',
          };
        }

        break;
      }
      default:
        return { isValid: false, error: 'Unsupported collection type' };
    }

    // Sanitize URL by removing unnecessary query parameters and fragments
    const sanitizedUrl = `${urlObj.protocol}//${urlObj.hostname}${urlObj.pathname}`;

    return { isValid: true, sanitizedUrl };
  } catch (error) {
    return { isValid: false, error: 'Invalid URL format' };
  }
}

const bodySchedule = (value: unknown): CustomSyncSchedule | undefined =>
  value && typeof value === 'object'
    ? (value as CustomSyncSchedule)
    : undefined;

const mergeSubmittedSchedule = (
  prev: CustomSyncSchedule | undefined,
  submitted: CustomSyncSchedule
): CustomSyncSchedule => {
  const clean = { ...submitted } as CustomSyncSchedule & {
    nextSyncAt?: string;
  };
  delete clean.anchorAt;
  delete clean.firstSyncAt;
  delete clean.nextSyncAt;
  return { ...prev, ...clean };
};

const startsNow = (s: CustomSyncSchedule | undefined): boolean =>
  !!s?.enabled && s.startNow === true && toSpec(s)?.kind !== 'cron';

const reconcileScheduler = async (): Promise<void> => {
  try {
    const { IndividualCollectionScheduler } = await import(
      '@server/lib/collections/services/IndividualCollectionScheduler'
    );
    IndividualCollectionScheduler.reconcileJobs();
  } catch (error) {
    logger.warn('Failed to update individual collection scheduler:', error);
  }
};

const collectionsRoutes = Router();

/**
 * GET /api/v1/collections
 * Get collection configurations
 */
collectionsRoutes.get('/', (_req, res) => {
  const settings = getSettings();
  const configs = settings.plex.collectionConfigs || [];

  logger.debug('Fetching collection configurations', {
    label: 'Collections API',
    count: configs.length,
    collectionNames: configs.map((c) => c.name).slice(0, 10),
  });

  const now = new Date();
  return res.status(200).json({
    collectionConfigs: configs.map((c) => {
      const out = { ...c } as Record<string, unknown>;
      delete out.nextSyncAt;
      try {
        const next = nextSyncAt(c.customSyncSchedule, now);
        if (next) out.nextSyncAt = next.toISOString();
      } catch (error) {
        logger.warn(`Could not compute next sync for ${c.id}: ${error}`, {
          label: 'Collections API',
        });
      }
      return out;
    }),
  });
});

/**
 * PUT /api/v1/collections/:id/settings
 * Update individual collection settings
 */
collectionsRoutes.put('/:id/settings', isAuthenticated(), async (req, res) => {
  try {
    const { id } = req.params;
    delete req.body.nextSyncAt;
    const settings = getSettings();

    const configs = settings.plex.collectionConfigs || [];
    // Restored if a later check rejects the save after members were added
    const configsBefore = [...configs];
    const rollBack = () => configs.splice(0, configs.length, ...configsBefore);
    const existingConfigIndex = configs.findIndex((c) => c.id === id);

    if (existingConfigIndex === -1) {
      return res.status(404).json({
        error: 'Collection not found',
        message: `Collection with id "${id}" not found`,
      });
    }

    const existingConfig = configs[existingConfigIndex];

    // The client posts the stored override on every save, so only a changed
    // value counts as typed: unchanged legacy overrides keep their meaning.
    delete req.body.sortTitleOverrideIsFullTitle;
    const { isSortTitleOverrideEdit, isSortTitleResetRequest } = await import(
      '@server/lib/collections/core/CollectionUtilities'
    );
    const sortTitleOverrideChanged = isSortTitleOverrideEdit(
      req.body.sortTitleOverride,
      existingConfig.sortTitleOverride
    );
    const sortTitleCleared = isSortTitleResetRequest(
      req.body.sortTitleOverride,
      existingConfig.sortTitleOverride
    );
    if (sortTitleOverrideChanged) {
      req.body.sortTitleOverrideIsFullTitle =
        req.body.sortTitleOverride.trim() !== '';
    }

    if (
      req.body?.type === 'tmdb' &&
      req.body?.subtype === 'auto_franchise' &&
      req.body.franchiseMinimumItems !== undefined &&
      req.body.franchiseMinimumItems !== null &&
      req.body.franchiseMinimumItems !== ''
    ) {
      const franchiseMinimum = Number(req.body.franchiseMinimumItems);
      if (!Number.isInteger(franchiseMinimum) || franchiseMinimum < 1) {
        return res.status(400).json({
          error:
            'Franchise minimum movies must be a whole number of at least 1',
          message:
            'Franchise minimum movies must be a whole number of at least 1',
        });
      }
      req.body.franchiseMinimumItems = franchiseMinimum;
    }

    // The form sends null once every override is cleared, which removes the field
    if (req.body && 'franchiseOverrides' in req.body) {
      req.body.franchiseOverrides = normalizeFranchiseOverrides(
        req.body.franchiseOverrides
      );
    }

    // Debug logging for person settings payload (directors/actors)
    if (
      req.body?.type === 'plex' &&
      (req.body?.subtype === 'directors' || req.body?.subtype === 'actors')
    ) {
      const maybeNumber = (value: unknown): number | undefined => {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
      };
      const personMinimum = maybeNumber(req.body.personMinimumItems);

      if (personMinimum !== undefined && personMinimum < 2) {
        return res.status(400).json({
          error: `${req.body.subtype} minimum items must be at least 2`,
          message:
            'Person collections require a minimum of 2 items, 1 is not allowed',
        });
      }

      if (personMinimum !== undefined) {
        req.body.personMinimumItems = personMinimum;
      }

      logger.info(`Updating plex/${req.body.subtype} config`, {
        label: 'Collections API',
        id,
        incomingMinimumItems: personMinimum,
        rawBodyKeys: Object.keys(req.body || {}),
        rawBody: req.body,
      });
    }

    // A single-library collection whose libraries change joins a linked
    // group of its own, so the added/removed library handling below applies.
    const rawLibraryIds: string[] | undefined = req.body.libraryIds
      ? (Array.isArray(req.body.libraryIds)
          ? req.body.libraryIds
          : [req.body.libraryIds]
        ).map(String)
      : undefined;
    const requestedLibraryIds = rawLibraryIds && [
      ...new Set<string>(
        rawLibraryIds.includes('all')
          ? (settings.plex.libraries || []).map((lib) => lib.key)
          : rawLibraryIds
      ),
    ];
    if (requestedLibraryIds && requestedLibraryIds.length === 0) {
      return res.status(400).json({
        error: 'Invalid library selection',
        message: 'Select at least one library',
      });
    }
    let promotedLinkId: number | undefined;
    if (
      !existingConfig.isLinked &&
      requestedLibraryIds &&
      requestedLibraryIds.length > 0 &&
      (requestedLibraryIds.length !== 1 ||
        requestedLibraryIds[0] !== existingConfig.libraryId)
    ) {
      promotedLinkId = getNextLinkId(configs);
    }
    if (
      requestedLibraryIds &&
      (promotedLinkId !== undefined ||
        (existingConfig.isLinked && existingConfig.linkId))
    ) {
      const knownLibraryIds = new Set(
        (settings.plex.libraries || []).map((lib) => lib.key)
      );
      const memberLibraryIds = new Set(
        promotedLinkId !== undefined
          ? [existingConfig.libraryId]
          : configs
              .filter((c) => c.isLinked && c.linkId === existingConfig.linkId)
              .map((c) => c.libraryId)
      );
      const unknown = requestedLibraryIds.filter(
        (libId) => !knownLibraryIds.has(libId) && !memberLibraryIds.has(libId)
      );
      if (unknown.length > 0) {
        return res.status(400).json({
          error: 'Invalid library selection',
          message: `Unknown library: ${unknown.join(', ')}`,
        });
      }
    }
    const baseConfig: CollectionConfig =
      promotedLinkId !== undefined
        ? { ...existingConfig, isLinked: true, linkId: promotedLinkId }
        : existingConfig;

    // Check if this is a linked collection - if so, update all linked configs
    const configsToUpdate: CollectionConfig[] = [];
    if (promotedLinkId !== undefined) {
      configsToUpdate.push(baseConfig);
    } else if (existingConfig.isLinked && existingConfig.linkId) {
      // Find all configs with the same linkId
      const linkedConfigs = configs.filter(
        (c) => c.linkId === existingConfig.linkId && c.isLinked
      );
      configsToUpdate.push(...linkedConfigs);
      logger.info(
        `Updating ${linkedConfigs.length} linked collection configs`,
        {
          label: 'Collections API',
          linkId: baseConfig.linkId,
          configIds: linkedConfigs.map((c) => c.id),
        }
      );
    } else {
      configsToUpdate.push(existingConfig);
    }

    const submittedSchedule = bodySchedule(req.body.customSyncSchedule);
    if (submittedSchedule) {
      const kept = configsToUpdate.filter(
        (m) => !requestedLibraryIds || requestedLibraryIds.includes(m.libraryId)
      );
      const addsLibrary = requestedLibraryIds?.some(
        (libId) => !configsToUpdate.some((m) => m.libraryId === libId)
      );
      for (const member of addsLibrary ? [...kept, existingConfig] : kept) {
        const scheduleError = validateScheduleInput(
          mergeSubmittedSchedule(member.customSyncSchedule, submittedSchedule),
          member.customSyncSchedule
        );
        if (scheduleError) {
          return res.status(400).json({
            error: 'Invalid sync schedule',
            message: scheduleError,
          });
        }
      }
    }
    const immediateIds: string[] = [];
    const newMemberIds = new Set<string>();

    // Get libraries for template processing
    const libraries = settings.plex.libraries || [];
    const updatedConfigs: CollectionConfig[] = [];
    const affectedLibraryIds: string[] = [];

    // Handle library additions/removals for linked collections
    const removedConfigIds: string[] = [];
    const modifiedConfigIds: string[] = [];
    if (baseConfig.isLinked && baseConfig.linkId && requestedLibraryIds) {
      // Get current library IDs from existing linked configs
      const currentLibraryIds = configsToUpdate.map((c) => c.libraryId);

      // Detect additions and removals
      const addedLibraryIds = requestedLibraryIds.filter(
        (id: string) => !currentLibraryIds.includes(id)
      );
      const removedLibraryIds = currentLibraryIds.filter(
        (id: string) => !requestedLibraryIds.includes(id)
      );

      logger.info('Library changes detected for linked collection', {
        label: 'Collections API',
        linkId: baseConfig.linkId,
        currentLibraries: currentLibraryIds,
        requestedLibraries: requestedLibraryIds,
        added: addedLibraryIds,
        removed: removedLibraryIds,
      });

      // Reserved up front: generating an id saves settings, which must not
      // happen while a new member that may still be rejected is in configs
      const { IdGenerator } = await import('@server/utils/idGenerator');
      const newConfigIds = IdGenerator.generateIds(addedLibraryIds.length);

      // Create new configs for added libraries
      for (const libraryId of addedLibraryIds) {
        const library = libraries.find((lib) => lib.key === libraryId);
        if (!library) {
          logger.warn('Library not found for addition', {
            label: 'Collections API',
            libraryId,
          });
          continue;
        }

        // Determine proper media type based on library type
        const libraryMediaType: 'movie' | 'tv' =
          library.type === 'show' ? 'tv' : 'movie';

        // Process template for this library
        const context = {
          ...templateEngine.getDefaultContext(),
          mediaType: libraryMediaType,
          days: req.body.customDays || existingConfig.customDays,
          customdays: req.body.customDays || existingConfig.customDays,
          statType:
            req.body.tautulliStatType || existingConfig.tautulliStatType,
          subtype: req.body.subtype || existingConfig.subtype,
        };

        let templateToProcess =
          req.body.template || existingConfig.template || existingConfig.name;

        // For custom templates, choose appropriate template based on library type
        if (templateToProcess === 'custom') {
          if (libraryMediaType === 'movie' && req.body.customMovieTemplate) {
            templateToProcess = req.body.customMovieTemplate;
          } else if (libraryMediaType === 'tv' && req.body.customTVTemplate) {
            templateToProcess = req.body.customTVTemplate;
          }
        }

        const isSeparator =
          (req.body.subtype || existingConfig.subtype) === 'separator' &&
          (req.body.type || existingConfig.type) === 'plex';
        const isEssentials =
          (req.body.type || existingConfig.type) === 'plex' &&
          ['genre', 'decade', 'resolution', 'contentRating'].includes(
            req.body.subtype || existingConfig.subtype || ''
          );
        let processedName =
          isSeparator || isEssentials
            ? req.body.name || templateToProcess
            : templateEngine.processTemplate(templateToProcess, context);

        // Handle Overseerr user collections
        if (
          (req.body.type || existingConfig.type) === 'overseerr' &&
          (req.body.subtype || existingConfig.subtype) === 'users'
        ) {
          const defaultContext = templateEngine.getDefaultContext();
          if (defaultContext.username) {
            processedName = processedName.replace(
              new RegExp(defaultContext.username, 'g'),
              '{username}'
            );
          }
          if (defaultContext.nickname) {
            processedName = processedName.replace(
              new RegExp(defaultContext.nickname, 'g'),
              '{nickname}'
            );
          }
        }

        // Extract per-library poster if available
        let customPosterForNewLibrary: string | undefined;
        if (req.body.customPoster) {
          if (typeof req.body.customPoster === 'string') {
            customPosterForNewLibrary = req.body.customPoster;
          } else if (typeof req.body.customPoster === 'object') {
            customPosterForNewLibrary = req.body.customPoster[libraryId] || '';
          }
        }

        // Extract per-library wallpaper if available
        let customWallpaperForNewLibrary: string | undefined;
        if (req.body.customWallpaper) {
          if (typeof req.body.customWallpaper === 'string') {
            customWallpaperForNewLibrary = req.body.customWallpaper;
          } else if (typeof req.body.customWallpaper === 'object') {
            customWallpaperForNewLibrary =
              req.body.customWallpaper[libraryId] || '';
          }
        }

        // Extract per-library theme if available
        let customThemeForNewLibrary: string | undefined;
        if (req.body.customTheme) {
          if (typeof req.body.customTheme === 'string') {
            customThemeForNewLibrary = req.body.customTheme;
          } else if (typeof req.body.customTheme === 'object') {
            customThemeForNewLibrary = req.body.customTheme[libraryId] || '';
          }
        }

        const newConfigId = newConfigIds.shift() as string;

        // Create new config based on existing config settings
        const newConfig: CollectionConfig = withSupportedTargetUser({
          ...existingConfig, // Copy all settings from the base config
          ...req.body, // Apply user changes
          id: newConfigId,
          name: processedName,
          libraryId: libraryId,
          libraryName: library.name,
          mediaType: libraryMediaType,
          libraryIds: undefined,
          libraryNames: undefined,
          customPoster: customPosterForNewLibrary || '',
          customWallpaper: customWallpaperForNewLibrary || '',
          customTheme: customThemeForNewLibrary || '',
          isLinked: true,
          linkId: baseConfig.linkId,
          isActive: false, // Will be computed by sync service
          collectionRatingKey: undefined, // New collection doesn't exist in Plex yet
          smartCollectionRatingKey: undefined,
          collectionRatingKeys: undefined,
          // Per-library state starts fresh, as on create
          isLibraryPromoted: !(
            existingConfig.type === 'tmdb' &&
            existingConfig.subtype === 'auto_franchise'
          ),
          everLibraryPromoted: !(
            existingConfig.type === 'tmdb' &&
            existingConfig.subtype === 'auto_franchise'
          ),
          isPromotedToHub: undefined,
          sortTitleArticleNormalized: undefined,
          lastSyncedAt: undefined,
          lastSyncError: undefined,
          lastSyncErrorAt: undefined,
          lastSyncWarning: undefined,
          lastSyncWarningAt: undefined,
          missing: undefined,
          customSyncSchedule: existingConfig.customSyncSchedule, // Never trust the body's runtime fields
          sortOrderHome: existingConfig.sortOrderHome,
          sortOrderLibrary: existingConfig.sortOrderLibrary,
        });

        // Add to configs array
        configs.push(newConfig);
        configsToUpdate.push(newConfig);
        newMemberIds.add(newConfigId);

        logger.info('Created new config for added library', {
          label: 'Collections API',
          linkId: baseConfig.linkId,
          libraryId,
          libraryName: library.name,
          configId: newConfigId,
          configName: processedName,
        });
      }

      // Delete configs for removed libraries
      for (const libraryId of removedLibraryIds) {
        const configToRemove = configsToUpdate.find(
          (c) => c.libraryId === libraryId
        );
        if (configToRemove) {
          const removeIndex = configs.findIndex(
            (c) => c.id === configToRemove.id
          );
          if (removeIndex >= 0) {
            configs.splice(removeIndex, 1);
            removedConfigIds.push(configToRemove.id);
            if (!affectedLibraryIds.includes(configToRemove.libraryId)) {
              affectedLibraryIds.push(configToRemove.libraryId);
            }

            // Also remove from configsToUpdate so we don't try to update it
            const updateIndex = configsToUpdate.findIndex(
              (c) => c.id === configToRemove.id
            );
            if (updateIndex >= 0) {
              configsToUpdate.splice(updateIndex, 1);
            }

            logger.info('Deleted config for removed library', {
              label: 'Collections API',
              linkId: baseConfig.linkId,
              libraryId,
              configId: configToRemove.id,
              configName: configToRemove.name,
            });
          }
        }
      }
    }

    // Fetch pre-existing configs once (used inside the loop for duplicate checks)
    const preExistingService = new PreExistingCollectionConfigService();
    const preExistingConfigs = preExistingService.getConfigs();

    let pendingRepositionRank: number | undefined;

    // Process each config (could be just one, or multiple if linked)
    for (const configToUpdate of configsToUpdate) {
      const configIndex = configs.findIndex((c) => c.id === configToUpdate.id);

      // Get library to determine media type for template processing
      const library = libraries.find(
        (lib) => lib.key === configToUpdate.libraryId
      );
      const libraryMediaType: 'movie' | 'tv' =
        library && library.type === 'show' ? 'tv' : 'movie';

      const context = {
        ...templateEngine.getDefaultContext(),
        mediaType: libraryMediaType,
        days: req.body.customDays || configToUpdate.customDays,
        customdays: req.body.customDays || configToUpdate.customDays,
        statType: req.body.tautulliStatType || configToUpdate.tautulliStatType,
        subtype: req.body.subtype || configToUpdate.subtype,
      };

      // Determine template to process - handle custom templates per library type
      let templateToProcess =
        req.body.template ||
        req.body.name ||
        configToUpdate.template ||
        configToUpdate.name ||
        '';

      // For custom templates, choose the appropriate template based on library type
      if (templateToProcess === 'custom') {
        if (libraryMediaType === 'movie' && req.body.customMovieTemplate) {
          templateToProcess = req.body.customMovieTemplate;
        } else if (libraryMediaType === 'tv' && req.body.customTVTemplate) {
          templateToProcess = req.body.customTVTemplate;
        }
      }

      const isSeparator =
        (req.body.subtype || configToUpdate.subtype) === 'separator' &&
        (req.body.type || configToUpdate.type) === 'plex';
      const isEssentials =
        (req.body.type || configToUpdate.type) === 'plex' &&
        ['genre', 'decade', 'resolution', 'contentRating'].includes(
          req.body.subtype || configToUpdate.subtype || ''
        );
      let processedName =
        isSeparator || isEssentials
          ? req.body.name || templateToProcess
          : templateEngine.processTemplate(templateToProcess, context);

      // Skip duplicate check for multi-collection patterns and dynamic titles
      const templateValue = req.body.template || configToUpdate.template;
      if (
        !isEssentials &&
        templateValue !== 'DYNAMIC_RANDOM_TITLE' &&
        templateValue !== 'DYNAMIC_CYCLE_TITLE'
      ) {
        const duplicateName = configs.find(
          (config) =>
            config.id !== configToUpdate.id && // Exclude the collection being updated
            config.name === processedName &&
            config.libraryId === configToUpdate.libraryId
        );

        if (duplicateName) {
          rollBack();
          return res.status(400).json({
            error: `Collection "${processedName}" already exists in this library`,
            message: `A collection with the name "${processedName}" already exists in library "${library?.name}". Please choose a different name or template.`,
          });
        }

        // Also check pre-existing collections, excluding any that share the
        // same Plex collection as the config being updated (same ratingKey =
        // same underlying Plex collection, not a true duplicate)
        const duplicatePreExisting = preExistingConfigs.find(
          (config) =>
            config.name === processedName &&
            config.libraryId === configToUpdate.libraryId &&
            (!configToUpdate.collectionRatingKey ||
              config.collectionRatingKey !== configToUpdate.collectionRatingKey)
        );

        if (duplicatePreExisting) {
          rollBack();
          return res.status(400).json({
            error: `Collection "${processedName}" already exists in this library`,
            message: `A pre-existing collection with the name "${processedName}" already exists in library "${library?.name}". Please choose a different name or template.`,
          });
        }
      }

      // A typed rank on an already-promoted collection moves it and its
      // peers; an A-Z one is stored verbatim so the client can ask first.
      // The move is saved after the loop, once every linked config validated.
      if (sortTitleOverrideChanged && configToUpdate.id === existingConfig.id) {
        const {
          parseTypedRepositionRank,
          isMultiCollectionPattern,
          resolveMultiCollectionSortTitle,
        } = await import('@server/lib/collections/core/CollectionUtilities');

        const parsedRank = parseTypedRepositionRank(req.body.sortTitleOverride);

        if (
          parsedRank !== undefined &&
          existingConfig.isLibraryPromoted === true &&
          parsedRank !== existingConfig.sortOrderLibrary
        ) {
          pendingRepositionRank = parsedRank;
        } else if (
          parsedRank !== undefined &&
          existingConfig.isLibraryPromoted === true
        ) {
          // Typed rank equals the rank already held: nothing moves, but the
          // value still means position, so clear the override and let the
          // computed prefix apply. Storing it verbatim would keep whatever
          // padding was typed, and "!0000005_" sorts ahead of every 3-digit
          // rank rather than with them.
          req.body.sortTitleOverride = '';
        } else if (isMultiCollectionPattern(existingConfig)) {
          // Not a rank-based reposition, but this config's Sort Title field
          // can only ever mean a group value, never a literal title for one
          // specific collection - the individual collections this config
          // generates (Music, Western, per-director, per-franchise, ...)
          // never appear as separate entries in Agregarr's own UI to give a
          // literal title to. Stored verbatim and reused at write time (see
          // updateCollectionMetadata / buildSeparatorSortTitle).
          const resolved = resolveMultiCollectionSortTitle(
            req.body.sortTitleOverride,
            existingConfig.name,
            existingConfig.isLibraryPromoted === true
          );
          req.body.sortTitleOverride = resolved;
          if (resolved !== '') {
            logger.info(
              `Typed Sort Title for multi-collection config "${existingConfig.name}": "${resolved}"`,
              {
                label: 'Collections API',
                collectionId: existingConfig.id,
                value: resolved,
              }
            );
          }
        }
      }

      // For Overseerr user collections, keep {username} and {nickname} as literals
      if (
        (req.body.type || configToUpdate.type) === 'overseerr' &&
        (req.body.subtype || configToUpdate.subtype) === 'users'
      ) {
        const defaultContext = templateEngine.getDefaultContext();
        if (defaultContext.username) {
          processedName = processedName.replace(
            new RegExp(defaultContext.username, 'g'),
            '{username}'
          );
        }
        if (defaultContext.nickname) {
          processedName = processedName.replace(
            new RegExp(defaultContext.nickname, 'g'),
            '{nickname}'
          );
        }
      }

      // Handle per-library poster extraction for linked collections
      let customPosterForThisLibrary: string | undefined;
      if (req.body.customPoster) {
        if (typeof req.body.customPoster === 'string') {
          // Single poster - use as-is
          customPosterForThisLibrary = req.body.customPoster;
        } else if (typeof req.body.customPoster === 'object') {
          // Per-library posters - extract the one for this config's library
          customPosterForThisLibrary =
            req.body.customPoster[configToUpdate.libraryId] || '';
        }
      }

      // Handle per-library wallpaper extraction for linked collections
      let customWallpaperForThisLibrary: string | undefined;
      if (req.body.customWallpaper) {
        if (typeof req.body.customWallpaper === 'string') {
          customWallpaperForThisLibrary = req.body.customWallpaper;
        } else if (typeof req.body.customWallpaper === 'object') {
          customWallpaperForThisLibrary =
            req.body.customWallpaper[configToUpdate.libraryId] || '';
        }
      }

      // Handle per-library theme extraction for linked collections
      let customThemeForThisLibrary: string | undefined;
      if (req.body.customTheme) {
        if (typeof req.body.customTheme === 'string') {
          customThemeForThisLibrary = req.body.customTheme;
        } else if (typeof req.body.customTheme === 'object') {
          customThemeForThisLibrary =
            req.body.customTheme[configToUpdate.libraryId] || '';
        }
      }

      // Merge settings while preserving computed fields and library-specific fields
      let updatedConfig: CollectionConfig = withSupportedTargetUser({
        ...configToUpdate, // Preserve all existing fields including computed ones
        ...req.body, // Apply user changes
        name: processedName, // Use processed template name
        // Override per-library media fields with library-specific values
        customPoster:
          customPosterForThisLibrary !== undefined
            ? customPosterForThisLibrary
            : configToUpdate.customPoster,
        customWallpaper:
          customWallpaperForThisLibrary !== undefined
            ? customWallpaperForThisLibrary
            : configToUpdate.customWallpaper,
        customTheme:
          customThemeForThisLibrary !== undefined
            ? customThemeForThisLibrary
            : configToUpdate.customTheme,
        // Ensure computed fields stay computed:
        id: configToUpdate.id, // ID never changes
        isActive: configToUpdate.isActive, // Preserve sync service's isActive calculation
        // For linked collections, preserve library-specific fields
        libraryId: configToUpdate.libraryId, // Don't change the library assignment
        libraryName: configToUpdate.libraryName, // Don't change the library name
        ...(library && { mediaType: libraryMediaType }),
        libraryIds: undefined, // The form's selection, owned by the linked group above
        libraryNames: undefined,
        // The form echoes the stored link fields, which would undo a promotion
        ...(promotedLinkId !== undefined && {
          isLinked: true,
          linkId: promotedLinkId,
        }),
        // Preserve library-specific Plex state fields (CRITICAL: prevents cross-library ratingKey bugs)
        collectionRatingKey: configToUpdate.collectionRatingKey, // Plex collection rating key is library-specific
        collectionRatingKeys: configToUpdate.collectionRatingKeys,
        smartCollectionRatingKey: configToUpdate.smartCollectionRatingKey, // Legacy smart collection rating key is library-specific
        sortOrderHome: configToUpdate.sortOrderHome, // Home screen position is library-specific
        sortOrderLibrary: configToUpdate.sortOrderLibrary, // Library tab position is library-specific
        isLibraryPromoted: configToUpdate.isLibraryPromoted, // Library promotion status is library-specific
        everLibraryPromoted: configToUpdate.everLibraryPromoted, // Library promotion history is library-specific
        sortTitleArticleNormalized: configToUpdate.sortTitleArticleNormalized, // Written by sync, never by the form
        isPromotedToHub: configToUpdate.isPromotedToHub, // Hub promotion status is library-specific
        // Preserve library-specific sync tracking fields (each library syncs independently)
        lastSyncedAt: configToUpdate.lastSyncedAt, // Last sync timestamp is per-library
        lastSyncError: configToUpdate.lastSyncError, // Sync errors are per-library
        lastSyncErrorAt: configToUpdate.lastSyncErrorAt, // Sync error timestamp is per-library
        lastSyncWarning: configToUpdate.lastSyncWarning, // Sync warnings are per-library
        lastSyncWarningAt: configToUpdate.lastSyncWarningAt, // Sync warning timestamp is per-library
        missing: configToUpdate.missing, // Missing status is per-library (can exist in one library but not another)
      });

      updatedConfig = clearNulledFields(updatedConfig, req.body);

      if (
        pendingRepositionRank !== undefined &&
        configToUpdate.id === existingConfig.id
      ) {
        updatedConfig = { ...updatedConfig, sortTitleOverride: '' };
      }

      // Clearing a Sort Title, or leaving a group's shared base, needs one reset pass.
      if (
        (sortTitleCleared && configToUpdate.sortTitleOverride) ||
        (req.body.groupSortTitleOptIn === false &&
          configToUpdate.groupSortTitleOptIn === true)
      ) {
        updatedConfig = { ...updatedConfig, everLibraryPromoted: true };
      }

      const isNewMember = newMemberIds.has(configToUpdate.id);
      const prevSchedule = isNewMember
        ? existingConfig.customSyncSchedule
        : configToUpdate.customSyncSchedule;
      if (submittedSchedule) {
        const { schedule, immediate } = reconcileSchedule(
          prevSchedule,
          mergeSubmittedSchedule(prevSchedule, submittedSchedule),
          new Date(),
          configToUpdate.id
        );
        updatedConfig = { ...updatedConfig, customSyncSchedule: schedule };
        if (immediate || (isNewMember && startsNow(schedule))) {
          immediateIds.push(configToUpdate.id);
        }
      } else if (isNewMember && startsNow(prevSchedule)) {
        immediateIds.push(configToUpdate.id);
      }

      // Update the config in place
      configs[configIndex] = updatedConfig;
      updatedConfigs.push(updatedConfig);

      // Track affected libraries for auto-reorder
      const libraryId = Array.isArray(updatedConfig.libraryId)
        ? updatedConfig.libraryId[0]
        : updatedConfig.libraryId;
      if (libraryId && !affectedLibraryIds.includes(libraryId)) {
        affectedLibraryIds.push(libraryId);
      }

      modifiedConfigIds.push(configToUpdate.id);
    }

    for (const cid of modifiedConfigIds) {
      settings.markCollectionModified(cid, 'collection');
    }

    if (
      pendingRepositionRank !== undefined &&
      configs.some((c) => c.id === existingConfig.id)
    ) {
      const targetLibraryId = Array.isArray(existingConfig.libraryId)
        ? existingConfig.libraryId[0]
        : existingConfig.libraryId;
      const { computeAndApplyTypedReposition } = await import(
        '@server/lib/collections/core/TypedRepositionService'
      );
      const { targetNewRank, sameTypePeerUpdates } =
        await computeAndApplyTypedReposition(
          existingConfig.id,
          'collection',
          targetLibraryId,
          pendingRepositionRank
        );

      for (const peerUpdate of sameTypePeerUpdates) {
        const peerIndex = configs.findIndex((c) => c.id === peerUpdate.id);
        if (peerIndex !== -1) {
          configs[peerIndex] = {
            ...configs[peerIndex],
            sortOrderLibrary: peerUpdate.sortOrderLibrary,
          };
          settings.markCollectionModified(peerUpdate.id, 'collection');
        }
      }

      const movedIndex = configs.findIndex((c) => c.id === existingConfig.id);
      const moved = {
        ...configs[movedIndex],
        sortOrderLibrary: targetNewRank,
        isLibraryPromoted: true,
      };
      configs[movedIndex] = moved;
      const updatedIndex = updatedConfigs.findIndex((c) => c.id === moved.id);
      if (updatedIndex !== -1) updatedConfigs[updatedIndex] = moved;

      logger.info(
        `Typed Sort Title reposition: moving "${existingConfig.name}" to rank ${targetNewRank}`,
        {
          label: 'Collections API',
          collectionId: existingConfig.id,
          fromRank: existingConfig.sortOrderLibrary,
          toRank: targetNewRank,
          peersShifted: sameTypePeerUpdates.length,
        }
      );
    }

    settings.plex.collectionConfigs = configs;
    settings.save();
    removedConfigIds.forEach((cid) =>
      rotationGroupService.onCollectionDeleted(cid)
    );
    rotationGroupService.reassertManagedFields();

    try {
      const { IndividualCollectionScheduler } = await import(
        '@server/lib/collections/services/IndividualCollectionScheduler'
      );
      IndividualCollectionScheduler.reconcileJobs();
      for (const cid of immediateIds) {
        void IndividualCollectionScheduler.syncNowOnce(cid);
      }
    } catch (error) {
      logger.warn('Failed to update individual collection scheduler:', error);
    }

    logger.info('Collection config(s) updated successfully', {
      label: 'Collections API',
      updatedCount: updatedConfigs.length,
      configIds: updatedConfigs.map((c) => c.id),
      configNames: updatedConfigs.map((c) => c.name),
      isLinked: baseConfig.isLinked,
      linkId: baseConfig.linkId || 'none',
    });

    // Auto-reorder after visibility changes to assign proper sort orders
    const { autoReorderLibrary } = await import('@server/routes/reorder');
    for (const libraryId of affectedLibraryIds) {
      try {
        await autoReorderLibrary(libraryId, 'home');
        await autoReorderLibrary(libraryId, 'library');
        logger.debug(
          `Auto-reordering completed after collection settings update for library ${libraryId}`,
          {
            label: 'Collections API - Auto Reorder',
          }
        );
      } catch (error) {
        logger.warn('Failed to auto-reorder after collection settings update', {
          label: 'Collections API - Auto Reorder',
          libraryId,
          error: error instanceof Error ? error.message : String(error),
        });
        // Don't fail the settings update if reordering fails
      }
    }

    return res.status(200).json({
      collectionConfig: updatedConfigs[0], // Return the primary config (the one that was edited)
      updatedConfigs: updatedConfigs, // Include all updated configs in response
      message: `${updatedConfigs.length} collection config${
        updatedConfigs.length === 1 ? '' : 's'
      } updated successfully`,
    });
  } catch (error) {
    logger.error('Failed to update collection settings', {
      label: 'Collections API',
      error: error instanceof Error ? error.message : String(error),
      configId: req.params.id,
    });

    return res.status(500).json({
      error: 'Failed to update collection settings',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

/**
 * DELETE /api/v1/collections/cleanup-missing
 * Remove all collection configs where missing: true and delete them from Plex hubs
 */
collectionsRoutes.delete(
  '/cleanup-missing',
  isAuthenticated(),
  async (req, res) => {
    try {
      const settings = getSettings();
      let cleanupCount = 0;
      let hubDeleteCount = 0;

      // Get Plex client for hub deletion
      let plexClient: PlexAPI | null = null;
      try {
        const { getRepository } = await import('@server/datasource');
        const { User } = await import('@server/entity/User');
        const userRepository = getRepository(User);
        const adminUser = await userRepository.findOne({
          where: { id: 1 },
          select: ['id', 'plexToken'],
        });

        if (adminUser?.plexToken && settings.plex.ip && settings.plex.port) {
          plexClient = new PlexAPI({
            plexToken: adminUser.plexToken,
            plexSettings: settings.plex,
          });
        }
      } catch (error) {
        logger.warn('Could not initialize Plex client for hub cleanup', {
          label: 'Collections API - Cleanup',
          error: error instanceof Error ? error.message : String(error),
        });
      }

      // Remove missing collections and delete from hubs
      const missingCollections = (settings.plex.collectionConfigs || []).filter(
        (config) => config.missing === true
      );
      missingCollections.forEach((config) => {
        cleanupCount++;
        logger.info(`Cleaning up missing collection: ${config.name}`, {
          label: 'Collections API - Cleanup',
          configId: config.id,
          ratingKey: config.collectionRatingKey,
        });
      });

      // Delete missing collections from Plex hubs
      if (plexClient && missingCollections.length > 0) {
        for (const config of missingCollections) {
          if (config.collectionRatingKey && config.libraryId) {
            try {
              // Generate the hub identifier for custom collections
              const hubIdentifier = `custom.collection.${config.libraryId}.${config.collectionRatingKey}`;

              await plexClient.deleteHubItem(config.libraryId, hubIdentifier);
              hubDeleteCount++;

              logger.info(
                `Deleted missing collection from Plex hub: ${config.name}`,
                {
                  label: 'Collections API - Cleanup',
                  configId: config.id,
                  hubIdentifier,
                  libraryId: config.libraryId,
                }
              );
            } catch (error) {
              logger.warn(
                `Failed to delete collection from Plex hub: ${config.name}`,
                {
                  label: 'Collections API - Cleanup',
                  configId: config.id,
                  error: error instanceof Error ? error.message : String(error),
                }
              );
            }
          }
        }
      }

      // Remove missing hubs
      const missingHubs = (settings.plex.hubConfigs || []).filter(
        (config) => config.missing === true
      );
      missingHubs.forEach((config) => {
        cleanupCount++;
        logger.info(`Cleaning up missing hub: ${config.name}`, {
          label: 'Collections API - Cleanup',
          configId: config.id,
          hubIdentifier: config.hubIdentifier,
        });
      });

      // Remove missing pre-existing collections and delete from hubs
      const missingPreExisting = (
        settings.plex.preExistingCollectionConfigs || []
      ).filter((config) => config.missing === true);

      missingPreExisting.forEach((config) => {
        cleanupCount++;
        logger.info(
          `Cleaning up missing pre-existing collection: ${config.name}`,
          {
            label: 'Collections API - Cleanup',
            configId: config.id,
            ratingKey: config.collectionRatingKey,
          }
        );
      });

      // Delete missing pre-existing collections from Plex hubs
      if (plexClient && missingPreExisting.length > 0) {
        for (const config of missingPreExisting) {
          if (config.collectionRatingKey && config.libraryId) {
            try {
              // Generate the hub identifier for pre-existing collections
              const hubIdentifier = `custom.collection.${config.libraryId}.${config.collectionRatingKey}`;

              await plexClient.deleteHubItem(config.libraryId, hubIdentifier);
              hubDeleteCount++;

              logger.info(
                `Deleted missing pre-existing collection from Plex hub: ${config.name}`,
                {
                  label: 'Collections API - Cleanup',
                  configId: config.id,
                  hubIdentifier,
                  libraryId: config.libraryId,
                  ratingKey: config.collectionRatingKey,
                }
              );
            } catch (error) {
              logger.warn(
                `Failed to delete pre-existing collection from Plex hub: ${config.name}`,
                {
                  label: 'Collections API - Cleanup',
                  configId: config.id,
                  error: error instanceof Error ? error.message : String(error),
                }
              );
            }
          }
        }
      }

      // Update settings with filtered configs
      const removedCollections = new Set(missingCollections.map((c) => c.id));
      const removedPreExisting = new Set(missingPreExisting.map((c) => c.id));
      const removedHubs = new Set(missingHubs.map((c) => c.id));
      const fresh = getSettings();
      const sizeBefore =
        (fresh.plex.collectionConfigs || []).length +
        (fresh.plex.hubConfigs || []).length +
        (fresh.plex.preExistingCollectionConfigs || []).length;
      fresh.plex.collectionConfigs = (
        fresh.plex.collectionConfigs || []
      ).filter((c) => !(c.missing === true && removedCollections.has(c.id)));
      fresh.plex.hubConfigs = (fresh.plex.hubConfigs || []).filter(
        (c) => !(c.missing === true && removedHubs.has(c.id))
      );
      fresh.plex.preExistingCollectionConfigs = (
        fresh.plex.preExistingCollectionConfigs || []
      ).filter((c) => !(c.missing === true && removedPreExisting.has(c.id)));
      cleanupCount =
        sizeBefore -
        fresh.plex.collectionConfigs.length -
        fresh.plex.hubConfigs.length -
        fresh.plex.preExistingCollectionConfigs.length;
      settings.save();
      await reconcileScheduler();

      const message =
        hubDeleteCount > 0
          ? `${cleanupCount} missing collection configuration${
              cleanupCount !== 1 ? 's' : ''
            } removed successfully (${hubDeleteCount} also deleted from Plex hubs)`
          : `${cleanupCount} missing collection configuration${
              cleanupCount !== 1 ? 's' : ''
            } removed successfully`;

      logger.info(
        `Cleanup complete: ${cleanupCount} missing collection configurations removed, ${hubDeleteCount} deleted from Plex hubs`,
        {
          label: 'Collections API - Cleanup',
        }
      );

      return res.status(200).json({
        message,
        cleanupCount,
        hubDeleteCount,
      });
    } catch (error) {
      logger.error('Failed to cleanup missing collections', {
        label: 'Collections API - Cleanup',
        error: error instanceof Error ? error.message : String(error),
      });

      return res.status(500).json({
        error: 'Failed to cleanup missing collections',
      });
    }
  }
);

/**
 * DELETE /api/v1/collections/:id
 * Delete individual collection and recalculate sort orders
 */
collectionsRoutes.delete('/:id', isAuthenticated(), async (req, res) => {
  try {
    const { id } = req.params;
    const settings = getSettings();

    // Find the collection config to delete
    const configs = settings.plex.collectionConfigs || [];
    const configToDelete = configs.find((c) => c.id === id);

    if (!configToDelete) {
      return res.status(404).json({
        error: 'Collection not found',
        message: `Collection with id "${id}" not found`,
      });
    }

    // Check if this is a linked collection - if so, delete all linked configs
    const configsToDelete = [];
    if (configToDelete.isLinked && configToDelete.linkId) {
      // Find all configs with the same linkId
      const linkedConfigs = configs.filter(
        (c) => c.linkId === configToDelete.linkId && c.isLinked
      );
      configsToDelete.push(...linkedConfigs);
    } else {
      configsToDelete.push(configToDelete);
    }

    // Clean up labels for smart collections before deletion
    try {
      // Get admin user for Plex token
      const { getAdminUser } = await import(
        '@server/lib/collections/core/CollectionUtilities'
      );
      const localAdmin = await getAdminUser();

      if (localAdmin?.plexToken) {
        const plexClient = new PlexAPI({
          plexToken: localAdmin.plexToken,
          plexSettings: settings.plex,
        });

        // Clean up labels for each collection being deleted
        for (const config of configsToDelete) {
          // Only clean up labels for smart collections (showUnwatchedOnly enabled)
          if (config.showUnwatchedOnly && config.libraryId) {
            const labelName = `agregarr-unwatched-${config.id}`;
            const libraryId = Array.isArray(config.libraryId)
              ? config.libraryId[0]
              : config.libraryId;

            try {
              logger.info(
                `Cleaning up labels for smart collection: ${config.name}`,
                {
                  label: 'Collections API',
                  configId: config.id,
                  labelName,
                }
              );

              // Get all items with this label
              const labeledItems = await plexClient.getItemsWithLabel(
                libraryId,
                labelName
              );

              if (labeledItems.length > 0) {
                logger.info(
                  `Removing label from ${labeledItems.length} items`,
                  {
                    label: 'Collections API',
                    configId: config.id,
                    labelName,
                    itemCount: labeledItems.length,
                  }
                );
                for (const itemKey of labeledItems) {
                  await plexClient.removeLabelFromItem(itemKey, labelName);
                }
              }
            } catch (error) {
              logger.warn(
                `Failed to cleanup labels for collection ${config.name}`,
                {
                  label: 'Collections API',
                  configId: config.id,
                  labelName,
                  error: error instanceof Error ? error.message : String(error),
                }
              );
              // Continue with deletion even if label cleanup fails
            }
          }
        }

        // Delete Plex collections for multi-collection configs
        for (const config of configsToDelete) {
          if (config.type !== 'plex') {
            continue;
          }

          const prefixes: string[] = [];
          if (config.subtype === 'actors') {
            prefixes.push(`AgregarrAutoActor-${config.id}-`);
          } else if (config.subtype === 'directors') {
            prefixes.push(`AgregarrAutoDirector-${config.id}-`);
          } else if (
            config.subtype === 'genre' ||
            config.subtype === 'decade' ||
            config.subtype === 'resolution' ||
            config.subtype === 'contentRating'
          ) {
            prefixes.push(`AgregarrEssentials-${config.id}-`);
          }

          if (prefixes.length === 0) {
            continue;
          }

          try {
            const { deleteManagedPlexCollections } = await import(
              '@server/lib/collections/services/CollectionCleanupService'
            );
            const libId = Array.isArray(config.libraryId)
              ? config.libraryId[0]
              : config.libraryId;
            const deleted = await deleteManagedPlexCollections(
              plexClient,
              prefixes,
              libId
            );
            if (deleted > 0) {
              logger.info(
                `Deleted ${deleted} managed Plex collections for config ${config.id}`,
                {
                  label: 'Collections API',
                  configId: config.id,
                  configName: config.name,
                  deleted,
                }
              );
            }
          } catch (error) {
            logger.warn(
              `Failed to cleanup managed Plex collections for config ${config.id}`,
              {
                label: 'Collections API',
                configId: config.id,
                error: error instanceof Error ? error.message : String(error),
              }
            );
          }
        }
      } else {
        logger.warn(
          'No local admin Plex token found for label cleanup during deletion'
        );
      }
    } catch (error) {
      logger.warn('Error during label cleanup', {
        label: 'Collections API',
        error: error instanceof Error ? error.message : String(error),
      });
      // Continue with deletion even if label cleanup fails
    }

    // Remove the configs
    const deletedConfigIds = configsToDelete.map((c) => c.id);
    const remainingConfigs = configs.filter(
      (c) => !deletedConfigIds.includes(c.id)
    );

    // Save updated configs (auto-reordering will handle sort order cleanup)
    settings.plex.collectionConfigs = remainingConfigs;
    settings.save();
    await reconcileScheduler();
    deletedConfigIds.forEach((cid) =>
      rotationGroupService.onCollectionDeleted(cid)
    );
    deletedConfigIds.forEach(deleteFranchiseSnapshot);

    // Deleting a promoted collection leaves a hole in the rank sequence the
    // same way demoting one does - ordering still holds, but the sequence
    // drifts from a clean 1..N and the gap is visible in the sort titles.
    // Close it here for the same reason the demote routes do.
    if (configsToDelete.some((c) => c.isLibraryPromoted === true)) {
      const promotedLibraryIds = new Set(
        configsToDelete
          .filter((c) => c.isLibraryPromoted === true)
          .map((c) =>
            Array.isArray(c.libraryId) ? c.libraryId[0] : c.libraryId
          )
          .filter(
            (libraryId): libraryId is string => typeof libraryId === 'string'
          )
      );
      const { compactAndApplyPromotedRanks } = await import(
        '@server/lib/collections/core/TypedRepositionService'
      );
      for (const libraryId of promotedLibraryIds) {
        await compactAndApplyPromotedRanks(libraryId);
      }
    }

    // Clean up placeholder records for deleted collections
    try {
      const { getRepository } = await import('@server/datasource');
      const { PlaceholderItem } = await import(
        '@server/entity/PlaceholderItem'
      );
      const { Not, Like } = await import('typeorm');

      const repository = getRepository(PlaceholderItem);
      let totalPlaceholdersRemoved = 0;
      let totalFilesRemoved = 0;

      for (const deletedConfig of configsToDelete) {
        // Find both direct records AND multi-source sub-collection records
        // Multi-source collections have IDs like "33079-source-1762115269335"
        const orphanedRecords = await repository.find({
          where: [
            { configId: deletedConfig.id },
            { configId: Like(`${deletedConfig.id}-source-%`) },
          ],
        });

        if (orphanedRecords.length === 0) {
          continue;
        }

        logger.info(
          `Cleaning up ${orphanedRecords.length} placeholder records for deleted collection`,
          {
            label: 'Collections API',
            configId: deletedConfig.id,
            configName: deletedConfig.name,
            recordCount: orphanedRecords.length,
          }
        );

        // Collect all config IDs being deleted (parent + all sub-sources)
        const allDeletedConfigIds = Array.from(
          new Set(orphanedRecords.map((r) => r.configId))
        );

        for (const record of orphanedRecords) {
          try {
            let fileDeleted = false;

            // Check if we should delete the placeholder file
            if (record.placeholderPath) {
              // Check if any OTHER collection (excluding all deleted IDs) still needs this file
              const { In } = await import('typeorm');
              const otherCollectionRecords = await repository.find({
                where: {
                  placeholderPath: record.placeholderPath,
                  configId: Not(In(allDeletedConfigIds)),
                },
              });

              if (otherCollectionRecords.length === 0) {
                // No other collections use this file - safe to delete.
                // C2/C4: resolve from the record's OWN config root. Use the
                // CAPTURED deletedConfig here, not rootOf(record.configId):
                // settings.collectionConfigs was already saved without this
                // config above, so rootOf would return undefined and strand the
                // file record-less while still purging its DB record.
                const { resolveRootFromLibraryId } = await import(
                  '@server/lib/placeholders/services/PlaceholderCleanup'
                );
                const root = resolveRootFromLibraryId(
                  deletedConfig.libraryId,
                  record.mediaType
                );

                if (root) {
                  const { removePlaceholder, resolveRecordPath } = await import(
                    '@server/lib/placeholders/placeholderManager'
                  );
                  const fullPath = resolveRecordPath(
                    root,
                    record.placeholderPath
                  );

                  try {
                    await removePlaceholder(fullPath, record.mediaType, {
                      source: 'db-record',
                      record,
                      recordAbsPath: fullPath,
                    });
                    fileDeleted = true;
                    totalFilesRemoved++;
                  } catch (error) {
                    // File might already be gone - that's ok
                    const isFileNotFound =
                      error instanceof Error &&
                      'code' in error &&
                      (error as NodeJS.ErrnoException).code === 'ENOENT';
                    if (!isFileNotFound) {
                      logger.warn('Failed to remove placeholder file', {
                        label: 'Collections API',
                        title: record.title,
                        path: fullPath,
                        error:
                          error instanceof Error
                            ? error.message
                            : String(error),
                      });
                    } else {
                      fileDeleted = true; // File doesn't exist - consider it removed
                    }
                  }
                } else {
                  logger.warn(
                    'Placeholder library path not configured - cannot remove file',
                    {
                      label: 'Collections API',
                      title: record.title,
                      mediaType: record.mediaType,
                    }
                  );
                }
              } else {
                logger.debug(
                  'Placeholder file shared with other collections - keeping file',
                  {
                    label: 'Collections API',
                    title: record.title,
                    otherCollections: otherCollectionRecords.length,
                  }
                );
              }
            }

            // Always delete the database record (even if file deletion failed)
            await repository.remove(record);
            totalPlaceholdersRemoved++;

            logger.debug('Removed placeholder record', {
              label: 'Collections API',
              title: record.title,
              configId: deletedConfig.id,
              fileDeleted,
            });
          } catch (error) {
            logger.error('Failed to cleanup placeholder record', {
              label: 'Collections API',
              title: record.title,
              configId: deletedConfig.id,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }

      if (totalPlaceholdersRemoved > 0) {
        logger.info('Placeholder cleanup completed', {
          label: 'Collections API',
          recordsRemoved: totalPlaceholdersRemoved,
          filesRemoved: totalFilesRemoved,
        });
      }
    } catch (error) {
      logger.warn('Failed to cleanup placeholder records', {
        label: 'Collections API',
        error: error instanceof Error ? error.message : String(error),
      });
      // Continue with collection deletion even if placeholder cleanup fails
    }

    // If this was the last collection config, trigger cleanup to remove all agregarr collections
    if (remainingConfigs.length === 0) {
      logger.info(
        'Last collection config deleted - triggering cleanup of all agregarr collections',
        {
          label: 'Collections API',
        }
      );

      try {
        const collectionsSync = await import('@server/lib/collectionsSync');
        await collectionsSync.default.cleanupCollections();
        logger.info('Cleanup completed after last collection deletion', {
          label: 'Collections API',
        });
      } catch (error) {
        logger.warn('Failed to cleanup collections after deletion', {
          label: 'Collections API',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    logger.info('Collection(s) deleted successfully', {
      label: 'Collections API',
      deletedCount: configsToDelete.length,
      deletedConfigs: configsToDelete.map((c) => ({
        id: c.id,
        name: c.name,
        libraryId: c.libraryId,
      })),
      remainingCount: remainingConfigs.length,
    });

    // Auto-reorder collections in affected libraries to fill gaps
    const affectedLibraries = [
      ...new Set(
        configsToDelete.map((c) => {
          return Array.isArray(c.libraryId) ? c.libraryId[0] : c.libraryId;
        })
      ),
    ];

    const { autoReorderLibrary } = await import('@server/routes/reorder');
    for (const libraryId of affectedLibraries) {
      try {
        // Auto-reorder both home and library contexts to fill gaps
        await autoReorderLibrary(libraryId, 'home');
        await autoReorderLibrary(libraryId, 'library');
        logger.debug(
          `Auto-reordering completed after deletion for library ${libraryId}`,
          {
            label: 'Collections API - Auto Reorder',
          }
        );
      } catch (error) {
        logger.warn('Failed to auto-reorder after collection deletion', {
          label: 'Collections API - Auto Reorder',
          libraryId,
          error: error instanceof Error ? error.message : String(error),
        });
        // Don't fail the deletion if reordering fails
      }
    }

    return res.status(200).json({
      message: `${configsToDelete.length} collection(s) deleted successfully`,
      deletedConfigs: configsToDelete.map((c) => ({ id: c.id, name: c.name })),
    });
  } catch (error) {
    logger.error('Failed to delete collection', {
      label: 'Collections API',
      error: error instanceof Error ? error.message : String(error),
      configId: req.params.id,
    });

    return res.status(500).json({
      error: 'Failed to delete collection',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

/**
 * POST /api/v1/collections/create
 * Create a new collection (supports multiple libraries)
 */
collectionsRoutes.post('/create', isAuthenticated(), async (req, res) => {
  try {
    const settings = getSettings();
    const { IdGenerator } = await import('@server/utils/idGenerator');

    // Cache warming removed - caused double requests and rate limiting issues

    if (req.body && 'franchiseOverrides' in req.body) {
      req.body.franchiseOverrides = normalizeFranchiseOverrides(
        req.body.franchiseOverrides
      );
    }

    // Extract libraryIds from request - support both single libraryId and multiple libraryIds
    const libraryIds = req.body.libraryIds
      ? Array.isArray(req.body.libraryIds)
        ? req.body.libraryIds
        : [req.body.libraryIds]
      : req.body.libraryId
      ? [req.body.libraryId]
      : [];

    if (libraryIds.length === 0) {
      return res.status(400).json({
        error: 'Library selection required',
        message: 'Either libraryId or libraryIds must be provided',
      });
    }

    // Get libraries for proper media type detection
    const libraries = settings.plex.libraries || [];
    const existingConfigs = settings.plex.collectionConfigs || [];
    delete req.body.nextSyncAt;
    const submittedSchedule = bodySchedule(req.body.customSyncSchedule);
    const scheduleError = validateScheduleInput(
      submittedSchedule && mergeSubmittedSchedule(undefined, submittedSchedule)
    );
    if (scheduleError) {
      return res.status(400).json({
        error: 'Invalid sync schedule',
        message: scheduleError,
      });
    }
    const immediateIds: string[] = [];

    const createdConfigs = [];

    // Generate linkId for multi-library collections
    const linkId = libraryIds.length > 1 ? getNextLinkId(existingConfigs) : 0;

    // Create individual configs for each selected library
    for (const libraryId of libraryIds) {
      const library = libraries.find((lib) => lib.key === libraryId);
      if (!library) {
        logger.warn('Library not found for collection creation', {
          label: 'Collections API',
          libraryId,
          availableLibraries: libraries.map((l) => ({
            key: l.key,
            name: l.name,
          })),
        });
        continue; // Skip missing libraries instead of failing completely
      }

      // Determine proper media type based on library type
      const libraryMediaType: 'movie' | 'tv' =
        library.type === 'show' ? 'tv' : 'movie';

      // Process template to generate actual collection name for this library
      const context = {
        ...templateEngine.getDefaultContext(),
        mediaType: libraryMediaType,
        days: req.body.customDays,
        customdays: req.body.customDays,
        statType: req.body.tautulliStatType,
        subtype: req.body.subtype,
      };
      // For custom templates, choose the appropriate template based on library type
      let templateToProcess = req.body.template || req.body.name || '';
      if (req.body.template === 'custom') {
        if (libraryMediaType === 'movie' && req.body.customMovieTemplate) {
          templateToProcess = req.body.customMovieTemplate;
        } else if (libraryMediaType === 'tv' && req.body.customTVTemplate) {
          templateToProcess = req.body.customTVTemplate;
        }
      }

      const isSeparator =
        req.body.subtype === 'separator' && req.body.type === 'plex';
      const isEssentialsCreate =
        req.body.type === 'plex' &&
        ['genre', 'decade', 'resolution', 'contentRating'].includes(
          req.body.subtype || ''
        );
      let processedName =
        isSeparator || isEssentialsCreate
          ? req.body.name || templateToProcess
          : templateEngine.processTemplate(templateToProcess, context);

      // Skip duplicate check for multi-collection patterns and dynamic titles
      if (
        !isEssentialsCreate &&
        req.body.template !== 'DYNAMIC_RANDOM_TITLE' &&
        req.body.template !== 'DYNAMIC_CYCLE_TITLE'
      ) {
        const duplicateName = existingConfigs.find(
          (config) =>
            config.name === processedName && config.libraryId === libraryId
        );

        if (duplicateName) {
          return res.status(400).json({
            error: `Collection "${processedName}" already exists in this library`,
            message: `A collection with the name "${processedName}" already exists in library "${library.name}". Please choose a different name or template.`,
          });
        }

        // Also check pre-existing collections
        const preExistingService = new PreExistingCollectionConfigService();
        const preExistingConfigs = preExistingService.getConfigs();
        const duplicatePreExisting = preExistingConfigs.find(
          (config) =>
            config.name === processedName && config.libraryId === libraryId
        );

        if (duplicatePreExisting) {
          return res.status(400).json({
            error: `Collection "${processedName}" already exists in this library`,
            message: `A pre-existing collection with the name "${processedName}" already exists in library "${library.name}". Please choose a different name or template.`,
          });
        }
      }

      // For Overseerr user collections, keep {username} and {nickname} as literals
      if (req.body.type === 'overseerr' && req.body.subtype === 'users') {
        const defaultContext = templateEngine.getDefaultContext();
        if (defaultContext.username) {
          processedName = processedName.replace(
            new RegExp(defaultContext.username, 'g'),
            '{username}'
          );
        }
        if (defaultContext.nickname) {
          processedName = processedName.replace(
            new RegExp(defaultContext.nickname, 'g'),
            '{nickname}'
          );
        }
      }

      // Create time restriction evaluation
      const timeRestrictionResult =
        TimeRestrictionUtils.evaluateTimeRestriction(req.body.timeRestriction);

      // Determine default promotion status
      // Franchise collections default to A-Z section (where movies normally are)
      // All other collections default to promoted section
      const defaultIsLibraryPromoted = !(
        req.body.type === 'tmdb' && req.body.subtype === 'auto_franchise'
      );

      // Create individual config for this library
      const newConfig = withSupportedTargetUser({
        ...req.body,
        id: IdGenerator.generateId(),
        libraryId,
        libraryName: library.name,
        name: processedName,
        mediaType: libraryMediaType,
        isActive: timeRestrictionResult.isActive,
        isLinked: libraryIds.length > 1,
        linkId: linkId,
        isLibraryPromoted: defaultIsLibraryPromoted,
        everLibraryPromoted: defaultIsLibraryPromoted,
        // A Sort Title typed when creating the collection came from the
        // field that accepts a complete title, so it is marked like any
        // other value typed there - without this it would be read as a
        // pre-existing prefix and get the collection name appended.
        sortTitleOverrideIsFullTitle:
          typeof req.body.sortTitleOverride === 'string' &&
          req.body.sortTitleOverride.trim() !== '',
        // Remove multi-library fields that don't belong in individual configs
        libraryIds: undefined,
        libraryNames: undefined,
      });

      if (submittedSchedule) {
        const { schedule, immediate } = reconcileSchedule(
          undefined,
          mergeSubmittedSchedule(undefined, submittedSchedule),
          new Date(),
          newConfig.id
        );
        newConfig.customSyncSchedule = schedule;
        if (immediate) immediateIds.push(newConfig.id);
      }

      createdConfigs.push(newConfig);
    }

    if (createdConfigs.length === 0) {
      return res.status(400).json({
        error: 'No valid libraries found',
        message: 'None of the specified libraries could be found',
      });
    }

    // Add all created configs to settings
    const configs = settings.plex.collectionConfigs || [];
    configs.push(...createdConfigs);
    settings.plex.collectionConfigs = configs;
    settings.save();

    // Mark all newly created collections as needing sync
    createdConfigs.forEach((config) => {
      settings.markCollectionModified(config.id, 'collection');
    });

    const configSummary = createdConfigs.map((c) => ({
      id: c.id,
      name: c.name,
      libraryId: c.libraryId,
      libraryName: c.libraryName,
      isLinked: c.isLinked,
      linkId: c.linkId,
    }));

    logger.info('Collection configs created successfully', {
      label: 'Collections API',
      configCount: createdConfigs.length,
      isMultiLibrary: libraryIds.length > 1,
      linkId: linkId || 'none',
      configs: configSummary,
    });

    // Auto-reorder collections in each affected library to assign proper sort orders
    // New collections will be placed at the top (position 0) and existing ones shifted
    const { autoReorderLibrary } = await import('@server/routes/reorder');
    for (const libraryId of libraryIds) {
      try {
        // Auto-reorder both home and library contexts
        await autoReorderLibrary(libraryId, 'home');
        await autoReorderLibrary(libraryId, 'library');
        logger.debug(`Auto-reordering completed for library ${libraryId}`, {
          label: 'Collections API - Auto Reorder',
        });
      } catch (error) {
        logger.warn('Failed to auto-reorder after collection creation', {
          label: 'Collections API - Auto Reorder',
          libraryId,
          error: error instanceof Error ? error.message : String(error),
        });
        // Don't fail the creation if reordering fails
      }
    }

    try {
      const { IndividualCollectionScheduler } = await import(
        '@server/lib/collections/services/IndividualCollectionScheduler'
      );
      IndividualCollectionScheduler.reconcileJobs();
      for (const cid of immediateIds) {
        void IndividualCollectionScheduler.syncNowOnce(cid);
      }
    } catch (error) {
      logger.warn('Failed to schedule individual collections:', error);
    }

    return res.status(201).json({
      collectionConfigs: createdConfigs,
      message: `${createdConfigs.length} collection config${
        createdConfigs.length === 1 ? '' : 's'
      } created successfully`,
    });
  } catch (error) {
    logger.error('Failed to create collection', {
      label: 'Collections API',
      error: error instanceof Error ? error.message : String(error),
    });

    return res.status(500).json({
      error: 'Failed to create collection',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

/**
 * Helper function to find the next available link ID across ALL collection types
 */
function getNextLinkId(configs: CollectionConfig[]): number {
  const settings = getSettings();

  // Collect all existing link IDs from ALL collection types
  const allExistingLinkIds: number[] = [];

  // 1. Check Agregarr-created collections
  const agregarrConfigs = configs || [];
  agregarrConfigs.forEach((config) => {
    if (config.linkId && config.linkId >= 1) {
      allExistingLinkIds.push(config.linkId);
    }
  });

  // 2. Check default Plex hubs
  const hubConfigs = settings.plex.hubConfigs || [];
  hubConfigs.forEach((hub) => {
    if (hub.linkId && hub.linkId >= 1) {
      allExistingLinkIds.push(hub.linkId);
    }
  });

  // 3. Check pre-existing collections
  const preExistingConfigs = settings.plex.preExistingCollectionConfigs || [];
  preExistingConfigs.forEach((preExisting) => {
    if (preExisting.linkId && preExisting.linkId >= 1) {
      allExistingLinkIds.push(preExisting.linkId);
    }
  });

  // Remove duplicates and sort
  const uniqueLinkIds = [...new Set(allExistingLinkIds)].sort((a, b) => a - b);

  // If no existing link IDs, start with 1
  if (uniqueLinkIds.length === 0) {
    return 1;
  }

  // Find the highest existing link ID and return the next one
  const maxLinkId = Math.max(...uniqueLinkIds);
  return maxLinkId + 1;
}

// Legacy bulk save endpoint removed - use specific endpoints instead:
// - POST /api/v1/collections/create for new collections
// - PUT /api/v1/collections/{id}/settings for updates

/**
 * GET /api/v1/collections/sync
 * Get collections sync status (simplified - no detailed progress)
 */
collectionsRoutes.get('/sync', (_req, res) => {
  return res.status(200).json({
    running: collectionsSync.running,
    message: collectionsSync.running
      ? 'Collections sync in progress'
      : 'Not running',
  });
});

/**
 * GET /api/v1/collections/sync/status
 * Get global collection sync status including last sync time and error information
 */
collectionsRoutes.get('/sync/status', async (_req, res) => {
  const settings = getSettings();
  const globalSyncStatus = settings.getGlobalSyncStatus();
  const syncStatus = collectionsSync.status;

  // Get next sync time from scheduled job
  let nextSyncAt: string | undefined;
  try {
    const { scheduledJobs } = await import('@server/job/schedule');
    const syncJob = scheduledJobs.find(
      (job) => job.id === 'plex-collections-sync'
    );
    if (syncJob?.job?.nextInvocation) {
      nextSyncAt = syncJob.job.nextInvocation()?.toISOString();
    }
  } catch (error) {
    // If we can't get next sync time, just omit it
  }

  return res.status(200).json({
    running: syncStatus.running,
    busy: syncBusy(),
    currentStage: syncStatus.currentStage,
    totalCollections: syncStatus.totalCollections,
    processedCollections: syncStatus.processedCollections,
    progress: syncStatus.progress,
    lastGlobalSyncAt: globalSyncStatus.lastGlobalSyncAt,
    globalSyncError: globalSyncStatus.globalSyncError,
    collectionsNeedingSync: globalSyncStatus.collectionsNeedingSync,
    nextSyncAt,
  });
});

/**
 * GET /api/v1/collections/sync/progress
 * Get detailed sync progress for dashboard card and last-sync summary
 */
collectionsRoutes.get('/sync/progress', (_req, res) => {
  const current = collectionSyncProgress.getStatus();
  const pending = !current && collectionsSync.pending;
  return res.status(200).json({
    current,
    lastCompleted: collectionSyncProgress.getLastCompleted(),
    pending,
  });
});

/**
 * GET /api/v1/collections/sync/outcomes/export
 * Download the current or last completed collection sync log
 */
collectionsRoutes.get(
  '/sync/outcomes/export',
  isAuthenticated(),
  (_req, res) => {
    const outcomes = collectionSyncProgress.getOutcomes();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="agregarr-collection-sync-${timestamp}.csv"`
    );
    return res
      .status(200)
      .send(`\uFEFF${serializeCollectionOutcomeCsv(outcomes)}`);
  }
);

/**
 * GET /api/v1/collections/sync/outcomes
 * Get detailed results from the current or last completed collection sync
 */
collectionsRoutes.get('/sync/outcomes', isAuthenticated(), (req, res) => {
  const outcome = req.query.outcome;
  const allowedOutcomes: CollectionOutcomeFilter[] = [
    'success',
    'error',
    'skipped',
    'created',
  ];

  if (
    typeof outcome !== 'string' ||
    !allowedOutcomes.includes(outcome as CollectionOutcomeFilter)
  ) {
    return res.status(400).json({
      error: `outcome must be one of: ${allowedOutcomes.join(', ')}`,
    });
  }

  const outcomes = collectionSyncProgress.getOutcomes(
    outcome as CollectionOutcomeFilter
  );
  return res.status(200).json({
    outcome,
    total: outcomes.length,
    outcomes,
  });
});

/**
 * POST /api/v1/collections/sync/cancel
 * Cancel a running collection sync
 */
collectionsRoutes.post('/sync/cancel', isAuthenticated(), (_req, res) => {
  // Allow cancel during the pending/wait phase too: the wait loops honour
  // this.cancelled, so Stop should work before real work begins (running=true).
  if (!collectionsSync.running && !collectionsSync.pending) {
    return res.status(409).json({
      status: 'error',
      message: 'No collection sync is currently running',
    });
  }

  collectionsSync.cancel();

  return res.status(200).json({
    status: 'success',
    message: 'Collection sync cancellation requested',
  });
});

/**
 * POST /api/v1/collections/sync
 * Start a collection sync in the background (fire-and-forget)
 */
collectionsRoutes.post('/sync', isAuthenticated(), async (req, res) => {
  try {
    if (collectionsSync.status.running || collectionsSync.status.pending) {
      collectionsSync.requestRunAfterCurrent();
      return res.status(202).json({
        status: 'queued',
        message:
          'A collections sync is already running; another will start when it finishes.',
      });
    }

    // Start collection sync immediately in background with proper error handling
    collectionsSync.run().catch((error) => {
      logger.error('Background collections sync failed:', error);
    });

    logger.info('Manual Plex collections sync started in background');

    return res.status(200).json({
      status: 'success',
      message: 'Collections sync started in background',
    });
  } catch (error) {
    logger.error('Error starting collections sync:', error);

    return res.status(500).json({
      status: 'error',
      message: 'An error occurred while starting collections sync',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

/**
 * POST /api/v1/collections/:id/sync
 * Sync a specific collection by ID
 */
collectionsRoutes.post('/:id/sync', isAuthenticated(), async (req, res) => {
  try {
    const { id } = req.params;
    const settings = getSettings().load();

    // Find the collection config by ID
    const collectionConfig = settings.plex.collectionConfigs?.find(
      (config) => config.id === id
    );

    if (!collectionConfig) {
      return res.status(404).json({
        status: 'error',
        message: `Collection with ID ${id} not found`,
      });
    }

    // Check if full sync is running before allowing individual sync
    const collectionsSync = (await import('@server/lib/collectionsSync'))
      .default;
    if (collectionsSync.running) {
      logger.warn(
        'Manual individual sync blocked - full sync is currently running',
        {
          label: 'Individual Collection Sync',
          collectionId: id,
          collectionName: collectionConfig.name,
        }
      );
      return res.status(409).json({
        status: 'error',
        message:
          'Cannot start individual collection sync while a full sync is running. Please wait for the full sync to complete.',
      });
    }

    logger.info(
      `Starting manual sync for collection: ${collectionConfig.name}`,
      {
        label: 'Individual Collection Sync',
        collectionId: id,
        collectionName: collectionConfig.name,
      }
    );

    // Import the collection sync service
    const { collectionSyncService } = await import(
      '@server/lib/collections/services/CollectionSyncService'
    );

    // Get admin user for Plex token using the same utility as global sync
    const { getAdminUser } = await import(
      '@server/lib/collections/core/CollectionUtilities'
    );
    const admin = await getAdminUser();

    if (!admin) {
      return res.status(500).json({
        status: 'error',
        message: 'Admin user not found',
      });
    }

    const plexClient = new PlexAPI({
      plexToken: admin.plexToken,
      plexSettings: settings.plex,
    });

    // Start individual collection sync
    const syncPromise = (async () => {
      try {
        // Check if this is a multi-source collection
        const extendedConfig = collectionConfig as typeof collectionConfig & {
          isMultiSource?: boolean;
          sources?: {
            id: string;
            type: string;
            subtype?: string;
            customUrl?: string;
            timePeriod?: string;
            customDays?: number;
            minimumPlays?: number;
            priority: number;
            networksCountry?: string;
            tmdbAdvancedFilters?: CollectionConfig['tmdbAdvancedFilters'];
            radarrTagServerId?: number;
            radarrTagId?: number;
            radarrTagLabel?: string;
            sonarrTagServerId?: number;
            sonarrTagId?: number;
            sonarrTagLabel?: string;
          }[];
          combineMode?: 'ordered' | 'randomized' | 'cycle';
        };
        const isMultiSource =
          extendedConfig.isMultiSource &&
          (extendedConfig.sources?.length ?? 0) > 0;
        const allCollections = await plexClient.getAllCollections();

        // Use global library cache for content matching (with proper pagination)
        const libraryCache = await libraryCacheService.getCache(plexClient);

        let result;
        if (isMultiSource) {
          // Use multi-source orchestrator
          const { MultiSourceOrchestrator } = await import(
            '@server/lib/collections/services/MultiSourceOrchestrator'
          );
          const orchestrator = new MultiSourceOrchestrator();

          for (const source of extendedConfig.sources || []) {
            if (source.customUrl) {
              const urlCheck = validateExternalUrl(
                source.customUrl,
                source.type
              );
              if (!urlCheck.isValid) {
                return res.status(400).json({
                  error:
                    urlCheck.error ||
                    `Invalid custom URL for ${source.type} source`,
                });
              }
            }
          }

          const multiSourceConfig = {
            ...extendedConfig,
            type: 'multi-source' as const,
            sources:
              extendedConfig.sources?.map((source) => ({
                id: source.id,
                type: source.type as MultiSourceType,
                subtype: source.subtype || '',
                customUrl: source.customUrl,
                timePeriod: source.timePeriod as
                  | 'daily'
                  | 'weekly'
                  | 'monthly'
                  | 'all',
                customDays: source.customDays,
                minimumPlays: source.minimumPlays,
                priority: source.priority,
                networksCountry: source.networksCountry,
                tmdbAdvancedFilters: source.tmdbAdvancedFilters,
                radarrTagServerId: source.radarrTagServerId,
                radarrTagId: source.radarrTagId,
                radarrTagLabel: source.radarrTagLabel,
                sonarrTagServerId: source.sonarrTagServerId,
                sonarrTagId: source.sonarrTagId,
                sonarrTagLabel: source.sonarrTagLabel,
                resolvedTitle: source.resolvedTitle,
              })) || [],
            combineMode:
              (extendedConfig.combineMode as
                | MultiSourceCombineMode
                | undefined) ?? 'list_order',
          };

          result = await orchestrator.processMultiSourceCollection(
            multiSourceConfig,
            plexClient,
            allCollections,
            new Set(),
            libraryCache
          );
        } else {
          // Use normal single-source sync
          const syncService = await collectionSyncService.createSyncService(
            collectionConfig.type
          );
          result = await syncService.processCollections(
            [collectionConfig],
            plexClient,
            allCollections,
            new Set(),
            libraryCache
          );
        }

        // Check if the sync returned an error or warning
        if (result.error) {
          logger.warn(
            `Individual collection sync returned error for ${collectionConfig.name}: ${result.error}`,
            {
              label: 'Individual Collection Sync',
              collectionId: id,
            }
          );
          // Persist error for UI display — keeps needsSync=true
          settings.setCollectionSyncError(id, result.error);
        } else if (result.warning) {
          logger.info(
            `Individual collection sync completed with warning for ${collectionConfig.name}: ${result.warning}`,
            {
              label: 'Individual Collection Sync',
              collectionId: id,
            }
          );
          // Synced successfully but with issues — mark synced, persist warning
          settings.setCollectionSyncWarning(id, result.warning);
        } else {
          // Mark collection as synced (update needsSync status, clears any previous error/warning)
          settings.markCollectionSynced(id, 'collection');
        }

        // Sync Plex collection ordering after collection sync
        const { HubSyncService } = await import(
          '@server/lib/collections/plex/HubSyncService'
        );
        const hubSyncService = new HubSyncService();
        await hubSyncService.syncUnifiedOrdering(plexClient);

        logger.info(
          `Individual collection sync completed: ${collectionConfig.name}`,
          {
            label: 'Individual Collection Sync',
            collectionId: id,
            result,
            hasError: !!result.error,
          }
        );

        return result;
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        logger.error(
          `Individual collection sync failed for ${collectionConfig.name}: ${error}`,
          {
            label: 'Individual Collection Sync',
            collectionId: id,
            error: errorMessage,
          }
        );
        // Persist error for UI display
        settings.setCollectionSyncError(id, errorMessage);
        settings.save();
        throw error;
      }
    })();

    // Start sync in background
    syncPromise.catch((error) => {
      logger.error(
        `Background individual collection sync failed for ${collectionConfig.name}:`,
        error
      );
    });

    return res.status(200).json({
      status: 'success',
      message: `Collection sync started for "${collectionConfig.name}"`,
      collectionId: id,
      collectionName: collectionConfig.name,
    });
  } catch (error) {
    logger.error('Error starting individual collection sync:', error);

    return res.status(500).json({
      status: 'error',
      message: 'An error occurred while starting collection sync',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

/**
 * POST /api/v1/collections/preview-template
 * Preview a collection template with given context
 */
collectionsRoutes.post(
  '/preview-template',
  isAuthenticated(),
  async (req, res) => {
    try {
      const { template, mediaType, type, subtype, customDays } = req.body;

      if (!template) {
        return res.status(400).json({
          status: 'error',
          message: 'Template is required',
        });
      }

      if (!mediaType || !['movie', 'tv'].includes(mediaType)) {
        return res.status(400).json({
          status: 'error',
          message: 'Valid mediaType (movie or tv) is required',
        });
      }

      // Create appropriate context based on collection type
      let context;
      switch (type) {
        case 'trakt':
          context = templateEngine.createTraktContext(mediaType, subtype || '');
          break;
        case 'tmdb':
          context = templateEngine.createTmdbContext(mediaType, subtype || '');
          break;
        case 'imdb':
          context = templateEngine.createImdbContext(mediaType, subtype || '');
          break;
        case 'letterboxd':
          context = templateEngine.createLetterboxdContext(
            mediaType,
            subtype || ''
          );
          break;
        case 'tautulli':
          context = templateEngine.createTautulliContext(
            mediaType,
            customDays || 30,
            'plays',
            subtype || ''
          );
          break;
        case 'anilist':
          context = templateEngine.createAnilistContext(
            mediaType,
            subtype || ''
          );
          break;
        case 'overseerr':
          context = templateEngine.createGlobalContext(mediaType);
          break;
        default:
          context = templateEngine.createGlobalContext(mediaType);
      }

      // Process the template
      const preview = templateEngine.processTemplate(template, context);

      return res.status(200).json({
        status: 'success',
        preview: preview,
      });
    } catch (error) {
      logger.error('Error previewing template', {
        label: 'Collections API',
        errorMessage: error instanceof Error ? error.message : 'Unknown error',
      });

      return res.status(500).json({
        status: 'error',
        message: 'Internal server error while previewing template',
      });
    }
  }
);

// GET /api/v1/collections/:id/franchises - The franchises and TMDB members the last sync found, for the overrides list
collectionsRoutes.get('/:id/franchises', isAuthenticated(), (req, res) => {
  const configs = getSettings().plex.collectionConfigs || [];
  const config = configs.find((c) => c.id === req.params.id);
  if (!config) {
    return res.status(404).json({ error: 'Collection not found' });
  }
  const group =
    config.isLinked && config.linkId
      ? configs.filter((c) => c.isLinked && c.linkId === config.linkId)
      : [config];
  const snapshots = group
    .map((c) => readFranchiseSnapshot(c.id))
    .filter((snapshot): snapshot is FranchiseSnapshot => !!snapshot);
  return res.status(200).json(mergeFranchiseSnapshots(snapshots));
});

// GET /api/v1/collections/preexisting - Get pre-existing Plex collections (non-Overseerr)
collectionsRoutes.get('/preexisting', isAuthenticated(), async (_req, res) => {
  try {
    const settings = getSettings().load();

    if (!settings.plex.ip || !settings.plex.port) {
      return res.status(400).json({
        error: 'Plex server not configured',
      });
    }

    // Get admin user for Plex token
    const userRepository = getRepository(User);
    const adminUser = await userRepository.findOne({
      where: { id: 1 },
      select: ['id', 'plexToken'],
    });

    if (!adminUser?.plexToken) {
      return res.status(400).json({
        error: 'No Plex token found for admin user',
      });
    }

    const plexClient = new PlexAPI({
      plexToken: adminUser.plexToken,
      plexSettings: settings.plex,
    });

    // Test connection
    const statusResult = await plexClient.getStatus();
    if (!statusResult) {
      return res.status(500).json({
        error: 'Unable to connect to Plex server',
      });
    }

    // Get all collections from Plex
    const allCollections = await plexClient.getAllCollections();

    // Filter out collections that have Overseerr labels (case insensitive)
    const preExistingCollections = allCollections.filter(
      (collection: PlexCollection) => {
        // Collections WITHOUT Overseerr labels are pre-existing
        return !(
          Array.isArray(collection.labels) &&
          collection.labels.some((label: PlexLabel) =>
            getLabelText(label).toLowerCase().startsWith('agregarr')
          )
        );
      }
    );

    logger.info(
      `Found ${preExistingCollections.length} pre-existing Plex collections`,
      {
        label: 'Collections API',
        totalCollections: allCollections.length,
        preExistingCount: preExistingCollections.length,
      }
    );

    return res.status(200).json({
      collections: preExistingCollections.map((collection: PlexCollection) => ({
        id: collection.ratingKey,
        name: collection.title,
        summary: collection.summary || '',
        libraryId: collection.librarySectionID,
        libraryTitle: collection.librarySectionTitle,
        itemCount: collection.childCount || 0,
        thumb: collection.thumb || '',
        art: collection.art || '',
        guid: collection.guid || '',
        updatedAt: collection.updatedAt,
        addedAt: collection.addedAt,
        labels: collection.labels || [],
      })),
    });
  } catch (error) {
    logger.error('Failed to fetch pre-existing collections', {
      label: 'Collections API',
      error: error instanceof Error ? error.message : String(error),
    });

    return res.status(500).json({
      error: 'Failed to fetch pre-existing collections',
    });
  }
});

/**
 * PATCH /api/v1/collections/:id/promote
 * Promote a collection from A-Z section to promoted section
 */
collectionsRoutes.patch('/:id/promote', isAuthenticated(), async (req, res) => {
  try {
    const { id } = req.params;
    const settings = getSettings();
    const collectionConfigs = settings.plex.collectionConfigs || [];

    // Find the collection to promote
    const configIndex = collectionConfigs.findIndex(
      (config) => config.id === id
    );
    if (configIndex === -1) {
      return res.status(404).json({ error: 'Collection not found' });
    }

    const config = collectionConfigs[configIndex];

    // Check if already promoted
    if (config.isLibraryPromoted) {
      return res
        .status(400)
        .json({ error: 'Collection is already in promoted section' });
    }

    // Land at targetRank when the caller asked for one - that's the typed
    // "!005_Name" rank being replayed after the user confirmed the
    // promotion prompt (see checkForPromotionMismatch client-side).
    // Without one, append to the bottom. Either way "bottom" has to be
    // computed across ALL three config types sharing this library's rank
    // space (regular collections, pre-existing collections, default hubs),
    // not just this route's own array, or it can collide with a rank a
    // pre-existing or hub collection already holds. Requesting an
    // out-of-range rank makes computeReposition clamp to the true bottom
    // of the full unified peer list.
    const requestedRank =
      typeof req.body?.targetRank === 'number' && req.body.targetRank > 0
        ? req.body.targetRank
        : Number.MAX_SAFE_INTEGER;
    const targetLibraryId = Array.isArray(config.libraryId)
      ? config.libraryId[0]
      : config.libraryId;
    const { computeAndApplyTypedReposition } = await import(
      '@server/lib/collections/core/TypedRepositionService'
    );
    const { targetNewRank, sameTypePeerUpdates } =
      await computeAndApplyTypedReposition(
        id,
        'collection',
        targetLibraryId,
        requestedRank
      );

    for (const peerUpdate of sameTypePeerUpdates) {
      const peerIndex = collectionConfigs.findIndex(
        (c) => c.id === peerUpdate.id
      );
      if (peerIndex !== -1) {
        collectionConfigs[peerIndex] = {
          ...collectionConfigs[peerIndex],
          sortOrderLibrary: peerUpdate.sortOrderLibrary,
        };
      }
    }

    // Update the collection to promoted status. Any Sort Title override is
    // dropped, not just a "!"-prefixed one: promoting says "put this at rank
    // N", and the positional scheme is the only thing that can express that.
    // Leaving any override behind would pin the collection to a literal value
    // that no longer tracks its real position, and the next sync would write
    // it to Plex - undoing the promotion the user just asked for.
    const dropsPromotionMarker = !!config.sortTitleOverride;
    collectionConfigs[configIndex] = {
      ...config,
      isLibraryPromoted: true,
      sortOrderLibrary: targetNewRank,
      // Promoting is the deliberate act that opts a group into sorting its
      // members under a shared base once demoted. Installs from before this
      // have the flag absent, so their members keep their own names until
      // the user touches the group.
      groupSortTitleOptIn: true,
      ...(dropsPromotionMarker ? { sortTitleOverride: '' } : {}),
    };

    // Save settings
    settings.plex.collectionConfigs = collectionConfigs;
    settings.save();
    // The collection itself, not only the peers it displaced: its rank is what
    // just changed, and Plex has not been told. Without this the row shows no
    // pending state, so there is nothing to click to apply it - the promotion
    // sits in config until some later full sync happens to carry it.
    settings.markCollectionModified(id, 'collection');
    for (const peerUpdate of sameTypePeerUpdates) {
      settings.markCollectionModified(peerUpdate.id, 'collection');
    }

    logger.info(`Promoted collection ${config.name} to promoted section`, {
      label: 'Collections API',
      collectionId: id,
      newSortOrderLibrary: targetNewRank,
      peersShifted: sameTypePeerUpdates.length,
    });

    return res.json({ success: true, config: collectionConfigs[configIndex] });
  } catch (error) {
    logger.error(`Failed to promote collection ${req.params.id}`, {
      label: 'Collections API',
      error: error instanceof Error ? error.message : String(error),
    });

    return res.status(500).json({ error: 'Failed to promote collection' });
  }
});

/**
 * PATCH /api/v1/collections/:id/demote
 * Demote a collection from promoted section to A-Z section
 */
collectionsRoutes.patch('/:id/demote', isAuthenticated(), async (req, res) => {
  try {
    const { id } = req.params;
    const settings = getSettings();
    const collectionConfigs = settings.plex.collectionConfigs || [];

    // Find the collection to demote
    const configIndex = collectionConfigs.findIndex(
      (config) => config.id === id
    );
    if (configIndex === -1) {
      return res.status(404).json({ error: 'Collection not found' });
    }

    const config = collectionConfigs[configIndex];

    // Check if already in A-Z section
    if (!config.isLibraryPromoted) {
      return res
        .status(400)
        .json({ error: 'Collection is already in A-Z section' });
    }

    // Update the collection to A-Z status. A "!"-prefixed override has to
    // go with it: Plex decides which section a collection displays in
    // purely from whether its sortTitle starts with "!", so keeping one
    // here would leave Agregarr showing A-Z while Plex puts it back in the
    // promoted section on the next sync - a silent contradiction. Any
    // other override is a deliberate A-Z sort choice and survives.
    const keepsPromotionMarker =
      config.sortTitleOverride?.startsWith('!') === true;
    collectionConfigs[configIndex] = {
      ...config,
      isLibraryPromoted: false,
      sortOrderLibrary: 0, // A-Z collections have sortOrderLibrary: 0
      // Same opt-in as promote: demoting a group deliberately is what makes
      // its members sort under a shared base instead of scattering.
      groupSortTitleOptIn: true,
      ...(keepsPromotionMarker ? { sortTitleOverride: '' } : {}),
    };

    // Save settings
    settings.plex.collectionConfigs = collectionConfigs;
    settings.save();
    // Same as promote: the demotion is a change Plex has not been told about,
    // so the row needs to show it as pending or there is no way to apply it
    // short of a full sync.
    settings.markCollectionModified(id, 'collection');

    // Demoting only ever clears this one collection's own rank - nothing
    // else shifts down to fill the hole it leaves behind, so the promoted
    // sequence can drift away from a clean 1..N over repeated demotes (see
    // compactPromotedRanks). Close that gap now, across all three config
    // types sharing this library's rank space.
    const targetLibraryId = Array.isArray(config.libraryId)
      ? config.libraryId[0]
      : config.libraryId;
    const { compactAndApplyPromotedRanks } = await import(
      '@server/lib/collections/core/TypedRepositionService'
    );
    await compactAndApplyPromotedRanks(targetLibraryId);

    logger.info(`Demoted collection ${config.name} to A-Z section`, {
      label: 'Collections API',
      collectionId: id,
    });

    return res.json({ success: true, config: collectionConfigs[configIndex] });
  } catch (error) {
    logger.error(`Failed to demote collection ${req.params.id}`, {
      label: 'Collections API',
      error: error instanceof Error ? error.message : String(error),
    });

    return res.status(500).json({ error: 'Failed to demote collection' });
  }
});

/**
 * Get available countries for Networks collections
 */
collectionsRoutes.get('/networks/countries', async (_req, res) => {
  try {
    logger.debug('Fetching available countries for Networks collections', {
      label: 'Collections API',
    });

    const { default: FlixPatrolAPI } = await import('@server/api/flixpatrol');
    const flixpatrolClient = new FlixPatrolAPI();

    const countryStrings = await flixpatrolClient.getAvailableCountries();

    // Convert to the format expected by frontend dropdowns
    const countries = countryStrings.map((country) => ({
      value: country,
      label: country.charAt(0).toUpperCase() + country.slice(1), // Capitalize first letter
    }));

    logger.debug(`Retrieved ${countries.length} countries for Networks`, {
      label: 'Collections API',
      count: countries.length,
    });

    return res.json(countries);
  } catch (error) {
    logger.error('Failed to fetch Networks countries:', {
      label: 'Collections API',
      error: error instanceof Error ? error.message : String(error),
    });

    return res.status(500).json({
      error: 'Failed to load available countries',
    });
  }
});

/**
 * Get available platforms for a specific country (on-demand caching)
 */
collectionsRoutes.get('/networks/platforms', async (req, res) => {
  try {
    const country = req.query.country as string;

    if (!country) {
      return res.status(400).json({
        error: 'Country parameter is required',
      });
    }

    logger.debug(`Fetching platforms for country: ${country}`, {
      label: 'Collections API',
      country,
    });

    const { default: FlixPatrolAPI } = await import('@server/api/flixpatrol');
    const flixpatrolClient = new FlixPatrolAPI();

    const platforms = await flixpatrolClient.getAvailablePlatformsForCountry(
      country
    );

    logger.debug(`Retrieved ${platforms.length} platforms for ${country}`, {
      label: 'Collections API',
      country,
      count: platforms.length,
    });

    return res.json(platforms);
  } catch (error) {
    logger.error(
      `Failed to fetch platforms for country ${req.query.country}:`,
      {
        label: 'Collections API',
        country: req.query.country,
        error: error instanceof Error ? error.message : String(error),
      }
    );

    return res.status(500).json({
      error: `Failed to load platforms for ${
        req.query.country || 'selected country'
      }`,
    });
  }
});

/**
 * Get available streaming providers for Originals collections
 * Based on Kometa's curated MDBList collections
 */
collectionsRoutes.get('/originals/providers', async (_req, res) => {
  try {
    logger.debug('Fetching available providers for Originals collections', {
      label: 'Collections API',
    });

    const providers = OriginalsCollectionSync.getProviderOptions();

    logger.debug(`Returning ${providers.length} originals providers`, {
      label: 'Collections API',
      providersCount: providers.length,
    });

    return res.status(200).json(providers);
  } catch (error) {
    logger.error('Failed to fetch originals providers', {
      label: 'Collections API',
      error: error instanceof Error ? error.message : String(error),
    });

    return res.status(500).json({
      error: 'Failed to load streaming providers for originals',
    });
  }
});

// Mount preview routes
import collectionsPreviewRoutes from './collections-preview';
collectionsRoutes.use('/preview', collectionsPreviewRoutes);

// Mount fetch-title routes
import fetchTitleRoutes from './fetch-title';
collectionsRoutes.use('/fetch-title', fetchTitleRoutes);

// Mount media-type routes
import mediaTypeRoutes from './media-type';
collectionsRoutes.use('/detect-media-type', mediaTypeRoutes);

// Mount export/import routes
import collectionExportImportRoutes from './collectionExportImport';
collectionsRoutes.use('/', collectionExportImportRoutes);

// Mount poster routes (at root level since they have varied paths)
import collectionPostersRoutes from './collection-posters';
collectionsRoutes.use('/', collectionPostersRoutes);

export default collectionsRoutes;
