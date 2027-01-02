import ImdbRatingsAPI from '@server/api/imdbRatings';
import type { MaintainerrCollection } from '@server/api/maintainerr';
import type { PlexLibraryItem, PlexMetadata } from '@server/api/plexapi';
import PlexAPI from '@server/api/plexapi';
import type { RadarrMovie } from '@server/api/servarr/radarr';
import type { SonarrSeries } from '@server/api/servarr/sonarr';
import TheMovieDb from '@server/api/themoviedb';
import { getRepository } from '@server/datasource';
import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import type { IconMapping } from '@server/entity/OverlayTemplate';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import cacheManager from '@server/lib/cache';
import {
  hasAgregarrOverlayMarker,
  OVERLAID_BASE_MESSAGE,
} from '@server/lib/overlays/posterOwnershipMetadata';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { isAirDateUpcoming } from '@server/utils/dateHelpers';
import { scrubSecrets } from '@server/utils/logRedaction';
import { mapWithConcurrency } from '@server/utils/mapWithConcurrency';
import { extractUsedContextFields } from '@server/utils/metadataHashing';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { OverlayOptions } from 'sharp';
import {
  capTtlForRecentRelease,
  capTtlForUpcomingDate,
  getAdaptiveTtl,
  getNullRatingTtl,
} from './adaptiveTtl';
import {
  buildItemRankContext,
  extractRankCollectionIds,
  refreshRankCache,
  type RankCollectionConfig,
} from './collectionRank';
import { buildEpisodeAggregationContext } from './episodeAggregationContext';
import type {
  AggregatedMediaInfo,
  EpisodeMediaInfo,
} from './episodeMediaTypes';
import {
  getEpisodeRatingEligibility,
  getUnratedEpisodeAction,
} from './episodeRatingPolicy';
import { UNKNOWN_RESOLUTION } from './episodeResolution';
import { collectImdbPrefetchCandidates } from './imdbPrefetchCandidates';
import { layerDrawsOn, layerOverrideState } from './layerOverrides';
import {
  collectSeasonCandidateKeys,
  computeDaysUntilAction,
  readsMaintainerrFields,
  seasonFallbackFor,
  type SeasonFallback,
} from './maintainerrCountdown';
import {
  buildRenderContext,
  checkMonitoringStatus,
  fetchReleaseDateInfo,
  fetchSonarrEpisodeContext,
  inheritedSonarrContext,
  nextEpisodeTargets,
  usesSeriesSonarrFields,
  type ReleaseDateInfo,
} from './OverlayContextBuilder';
import { getOverlayLibraryType } from './overlayLibraryType';
import {
  normalizeOverlayJpegQuality,
  overlayOutputFormat,
} from './overlayOutputQuality';
import {
  cloneOverlayTargetProgress,
  createOverlayTargetProgress,
  recordOverlayTargetOutcome,
  retainOverlayItemOutcome,
  type OverlayTargetProgressMap,
} from './overlayProgress';
import {
  buildOverlaySyncItems,
  buildSpecificOverlayItem,
} from './overlaySyncItems';
import {
  ALL_OVERLAY_ARTWORK_TARGETS,
  normalizeOverlaySyncTargets,
  type OverlayArtworkTarget,
} from './overlayTargets';
import type { OverlayRenderContext } from './OverlayTemplateRenderer';
import {
  evaluateCondition,
  overlayTemplateRenderer,
} from './OverlayTemplateRenderer';
import {
  findPlaceholderShowKeys,
  isPlaceholderSpecialsSeason,
  partitionPlaceholderSeasons,
  placeholderSonarrStatus,
  PLACEHOLDER_SEASON_SKIP_MESSAGE,
  plexPlaceholderShowResolver,
  showPosterPlaceholderResolver,
} from './placeholderSeasons';
import { resolveBasePosterSourceWithTrail } from './PlexBasePosterManager';
import {
  deriveReleaseDateContext,
  itemReleaseDateContext,
  latestAiredSeasonDate,
  movieReleaseInfoFromTmdb,
  preferRadarrReleaseDate,
  type RadarrReleaseDates,
} from './releaseDateContext';
import {
  needsSonarrEpisodeList,
  ownSeasonDateFields,
  readsOnlySeasonPremiere,
  RELEASE_DATE_CONTEXT_FIELDS,
  shouldSkipOnReleaseDateFetchFailure,
  usesSonarrNextEpisode,
  usesSonarrPremiere,
} from './releaseDateFetchPolicy';
import {
  classifySeasonCleanupAction,
  shouldRestoreDepartedSeasonOverlays,
} from './seasonCleanupPolicy';
import { restoreSeasonBasePoster } from './seasonPosterRestore';
import { calculateSeasonImdbRatings } from './seasonRatingPolicy';
import {
  getSeerrRequests,
  overlaySeerrIndex,
  readsSeerrFields,
  seerrFieldsForItem,
  SEERR_OUTAGE_SKIP_MESSAGE,
  type SeerrFetch,
  type SeerrFields,
  type SeerrJobResult,
  type SeerrRequestIndex,
} from './seerrRequests';
import { sonarrChildScope } from './sonarrEpisodeSummary';
import {
  extractTmdbId,
  getTmdbEpisodeRatingContext,
  getTmdbSeasonRatingContext,
  toTmdbRatingContext,
  usesTmdbRatingFields,
} from './tmdbRatingPolicy';

/**
 * Input for overlay application - either a simple rating key or with context overrides
 */
export interface OverlayItemInput {
  ratingKey: string;
  title?: string;
  filePath?: string;
  target?: OverlayArtworkTarget;
  contextFallbackRatingKey?: string;
  contextOverrides?: Partial<OverlayRenderContext>;
}

export type OverlayItemOutcome = 'success' | 'skipped' | 'filtered' | 'error';

// An item failure worth retrying, such as a poster upload Plex didn't accept
export class TransientOverlayError extends Error {}

export interface OverlayItemOutcomeDetail {
  title: string;
  ratingKey: string;
  target: OverlayArtworkTarget;
  outcome: OverlayItemOutcome;
  processedAt: number;
  message?: string;
  filePath?: string;
}

export interface OverlayLibraryOutcomeDetails {
  libraryId: string;
  libraryName: string;
  omittedItems: number;
  items: OverlayItemOutcomeDetail[];
}

export interface OverlayBatchOptions {
  checkCancelled?: () => boolean;
  skipRankRefresh?: boolean;
  /** The calling job's fetch (see `maintainerrForJob`); omitted, the short-lived cache. */
  fetchMaintainerr?: MaintainerrFetch;
  /** The calling job's Seerr fetch (see `seerrForJob`); omitted, the short-lived cache. */
  fetchSeerr?: SeerrFetch;
  /** Full sync's possible placeholder shows; Specials of other shows skip the show lookup */
  placeholderShowKeys?: ReadonlySet<string>;
  onItemStart?: (item: OverlayItemInput) => void;
  onItemComplete?: (
    outcome: OverlayItemOutcome,
    item: OverlayItemInput,
    message?: string,
    transient?: boolean
  ) => void;
}

// TmdbReleaseDateInfo is now imported as ReleaseDateInfo from OverlayContextBuilder

/**
 * Job state machine states
 */
export type JobState =
  | 'running'
  | 'cancelling'
  | 'completed'
  | 'cancelled'
  | 'failed';

/**
 * Internal progress tracking for a library overlay job
 */
interface LibraryProgress {
  // Identity
  libraryName: string;
  startTime: number;

  // State machine
  state: JobState;
  completedAt?: number; // For TTL cleanup after completion

  // Progress
  totalItems: number;
  currentItem: number;
  currentTitle: string;
  currentTarget: OverlayArtworkTarget | null;
  targetProgress: OverlayTargetProgressMap;
  filteredCount: number; // Episodes/seasons skipped by type filter

  // Outcome counts
  // INVARIANT: successCount + errorCount + skippedCount + filteredCount === currentItem
  successCount: number;
  errorCount: number;
  skippedCount: number; // Items with no changes (hash matched)

  // Per-item error details for persistence (capped at 50 per library)
  itemErrors: { title: string; ratingKey: string; error: string }[];
  itemOutcomes: OverlayItemOutcomeDetail[];
  omittedOutcomeCounts: Record<OverlayItemOutcome, number>;

  // ETA calculation (private, not serialized)
  _recentItemTimes: number[]; // Rolling window of last 20 item timestamps
  _promise: Promise<void>; // For mutex, not serialized
}

export const MAX_RETAINED_OVERLAY_ITEM_OUTCOMES = 5_000;

/**
 * Public status shape returned by API
 */
export interface LibraryStatus {
  running: boolean;
  state: JobState;
  libraryName: string;
  startTime: number;
  runningFor: number;
  totalItems: number;
  currentItem: number;
  currentTitle: string;
  currentTarget: OverlayArtworkTarget | null;
  targetProgress: OverlayTargetProgressMap;
  filteredCount: number;
  successCount: number;
  errorCount: number;
  skippedCount: number;
  progressPercent: number; // Clamped 0-100
  estimatedSecondsRemaining: number | null; // Capped at 7200 (2h)
  itemErrors?: { title: string; ratingKey: string; error: string }[];
}

/**
 * Result from applying overlays to a single item
 */
interface OverlayApplyResult {
  skipped: boolean; // true if nothing was written
  transient?: boolean; // a source failed, so the item is worth retrying
}

/** What `fetchMaintainerrCollections` found; neither failure means "zero collections". */
export type MaintainerrFetchResult =
  | { status: 'ok'; collections: MaintainerrCollection[] }
  | { status: 'unavailable' }
  | { status: 'unreachable'; hint?: string };

/** A job's Maintainerr fetch, see `maintainerrForJob`. */
export type MaintainerrFetch = (
  libraryId: string
) => Promise<MaintainerrFetchResult>;

/** Whether a library turned a layer Off for seasons, the only thing that stops the season subpass drawing it. */
function isOffForSeasons(
  template: OverlayTemplate,
  { layerOverrides }: OverlayLibraryConfig
): boolean {
  return layerOverrideState(template.id, 'season', layerOverrides) === 'off';
}

function readsCountdown(template: OverlayTemplate): boolean {
  return extractUsedContextFields(
    [template.getTemplateData()],
    [template.getApplicationCondition()]
  ).has('daysUntilAction');
}

/** Whether a layer can draw on a season that isn't leaving, taking its other rules as met. */
function drawsWithoutCountdown(template: OverlayTemplate): boolean {
  const sections = template
    .getApplicationCondition()
    ?.sections?.map((section) => ({
      ...section,
      rules: section.rules?.map((rule) =>
        rule.field === 'daysUntilAction'
          ? rule
          : { ...rule, operator: 'exists' as const, value: false }
      ),
    }));
  return evaluateCondition(sections && { sections }, {});
}

/** Whether the season subpass draws a layer in this library, whatever the layer's targets. */
function drawsSeasonCountdown(
  template: OverlayTemplate,
  config: OverlayLibraryConfig
): boolean {
  return (
    !!config.enableMaintainerrSeasonOverlays &&
    !isOffForSeasons(template, config) &&
    readsCountdown(template)
  );
}

/** Drops layers whose overrides leave them nowhere to draw, so they cost no lookups. */
function drawableTemplates(
  templates: OverlayTemplate[],
  config: OverlayLibraryConfig
): OverlayTemplate[] {
  return templates.filter(
    (template) =>
      !config.layerOverrides?.some((o) => o.templateId === template.id) ||
      normalizeOverlaySyncTargets(
        ALL_OVERLAY_ARTWORK_TARGETS,
        getOverlayLibraryType(config.libraryId, config.mediaType)
      ).some((target) =>
        layerDrawsOn(template, target, config.layerOverrides)
      ) ||
      drawsSeasonCountdown(template, config)
  );
}

/** Whether a poster draws a countdown from Maintainerr's data (a season's through the subpass). */
function drawsCountdown(
  target: OverlayArtworkTarget,
  templateFields: ReadonlySet<string>,
  seasonSubpass = false
): boolean {
  return target === 'season'
    ? seasonSubpass
    : readsMaintainerrFields(templateFields);
}

const SEERR_SHOW_SKIP_MESSAGE =
  'The show or season could not be identified for its Seerr request; artwork was left unchanged';

const MAINTAINERR_OUTAGE_SKIP_MESSAGE =
  'Maintainerr could not be reached; artwork was left unchanged';
const SONARR_LOOKUP_SKIP_MESSAGE =
  'Sonarr lookup for the show failed; artwork was left unchanged';

// What a configured Maintainerr's 4xx most likely means
const MAINTAINERR_HINT_BY_STATUS: Partial<Record<number, string>> = {
  401: 'probably a wrong API key',
  403: 'probably a wrong API key',
  404: 'probably a wrong URL base, or Maintainerr is stopped behind a proxy',
};

/**
 * Outcome of the Maintainerr season subpass. This is the contract the cleanup pass
 * reads before restoring posters and deleting rows, so every field is stated in
 * terms of what it authorises.
 */
interface SeasonSubpassResult {
  /** Season ratingKeys that still have a live deletion countdown in this library. */
  activeSeasonKeys: Set<string>;
  /**
   * True only when every candidate season key reached a definite answer: found in
   * Plex, or a confirmed 404. False when any key ended ambiguous, when Maintainerr
   * was unavailable, or when Maintainerr tracked a season it did not identify.
   *
   * Deliberately WHOLE-JOB scoped, not per-library: candidate keys are drawn from
   * every Maintainerr season collection, which may span several Plex libraries, and
   * a key that fails to resolve cannot be attributed to a library. So an ambiguous
   * key belonging to library B also blocks library A's cleanup. That is the safe
   * direction (a blocked cleanup retries next run; a wrong one destroys posters),
   * but do not read this flag as "this library resolved cleanly".
   */
  resolutionComplete: boolean;
  /**
   * True when the job was cancelled partway through the subpass. Cleanup must check
   * this before `resolutionComplete`: resolution can complete and the job still be
   * cancelled before every active season was processed, which leaves the active set
   * accurate but the run incomplete.
   */
  cancelled: boolean;
}

/**
 * Service for applying overlay templates to Plex library items
 */
class OverlayLibraryService {
  // Cache for Radarr/Sonarr library data (global, keyed by instance URL)
  // These are shared across libraries since Radarr/Sonarr data is the same regardless of Plex library
  private radarrMoviesCache?: Map<string, RadarrMovie[]>;
  private sonarrSeriesCache?: Map<string, SonarrSeries[]>;
  private collectionRankCache = new Map<string, Map<string, number>>();

  // Aggregated episode media info for show libraries (per-library, keyed by show ratingKey)
  private aggregatedMediaByLibrary = new Map<
    string,
    Map<string, AggregatedMediaInfo>
  >();

  // Memoised episode aggregation for the collection / quick-sync overlay path,
  // keyed by libraryId. Deduplicates the many per-collection calls in one sync
  // cycle so they don't each re-query and re-aggregate the whole library.
  // Invalidated in runEpisodeScan (the sole writer of the episode media cache)
  // for immediate freshness after a scan, and bounded by a short TTL so it can
  // never outlive the underlying cache's own 7-day freshness window.
  private aggregatedMediaCacheMemo = new Map<
    string,
    {
      at: number;
      retainShowEpisodes: boolean;
      aggregated: Map<string, AggregatedMediaInfo> | undefined;
    }
  >();

  // Short enough to always be fresher than the 7-day episode cache TTL, long
  // enough to cover one sync cycle's worth of per-collection calls.
  private static readonly AGGREGATION_MEMO_TTL_MS = 10 * 60 * 1000;
  private static readonly MAX_ABSENT_CHECKS = 100;

  private sharedMaintainerr?: {
    settingsKey: string;
    expiresAt: number;
    fetch: MaintainerrFetch;
  };

  private sharedSeerr?: {
    settingsKey: string;
    expiresAt: number;
    fetch: SeerrFetch;
  };

  // Pre-fetched IMDb ratings for batch optimization (global, keyed by IMDb ID)
  // Maps IMDb ID to rating number (or null if no rating available).
  // Populated before item processing loop. Null means "checked, no rating".
  // Shared across concurrent library processing since IMDb ratings are global.
  private preloadedImdbRatings?: Map<string, number | null>;

  // Pre-fetched TMDB release date info for batch optimization (global, keyed by tmdbId:mediaType)
  // Maps to release date info object (or null if not found).
  // Populated before item processing loop. Null means "checked, no data".
  // Shared across concurrent library processing since TMDB data is global.
  private preloadedTmdbReleaseDates?: Map<string, ReleaseDateInfo | null>;

  // Pre-analyzed required context fields from all enabled templates (per-library)
  // Keyed by libraryId since different libraries can have different templates enabled.
  // Used to skip unnecessary API calls (e.g., skip RT if no template uses RT ratings)
  private requiredContextFieldsByLibrary = new Map<string, Set<string>>();

  // Track running libraries with mutex-like behavior and detailed progress
  // Prevents concurrent processing of the same library
  private runningLibraries = new Map<string, LibraryProgress>();
  private activeStandaloneBatches = 0;

  // Track libraries that have been requested to cancel
  private cancelledLibraries = new Set<string>();

  // TTL for completed jobs (visible to UI before cleanup)
  private static readonly COMPLETED_TTL_MS = 10_000;

  // Child libraries can contain thousands of episodes. Preparing bounded work
  // groups lets rendering and visible progress begin without waiting for every
  // episode's Plex/IMDb metadata to be prefetched first.
  private static readonly CHILD_OVERLAY_BATCH_SIZE = 100;

  // Snapshot of last-completed job results per library (survives TTL cleanup)
  private lastCompletedLibraries = new Map<
    string,
    LibraryStatus & { libraryId: string }
  >();
  private lastCompletedItemOutcomes = new Map<
    string,
    OverlayItemOutcomeDetail[]
  >();
  private lastCompletedOmittedOutcomeCounts = new Map<
    string,
    Record<OverlayItemOutcome, number>
  >();

  /** Start a user-visible sync result set without disturbing active jobs. */
  public beginOutcomeRun(): void {
    this.lastCompletedLibraries.clear();
    this.lastCompletedItemOutcomes.clear();
    this.lastCompletedOmittedOutcomeCounts.clear();

    for (const [libraryId, progress] of this.runningLibraries) {
      if (progress.state !== 'running' && progress.state !== 'cancelling') {
        this.runningLibraries.delete(libraryId);
      }
    }
  }

  /**
   * Request cancellation of a library overlay job
   * Returns 'requested' if newly requested, 'already' if already cancelling, 'not_found' otherwise
   */
  public requestCancellation(
    libraryId: string
  ): 'requested' | 'already' | 'not_found' {
    const progress = this.runningLibraries.get(libraryId);
    if (!progress) {
      return 'not_found';
    }
    if (progress.state === 'cancelling') {
      return 'already'; // Idempotent - already in progress
    }
    if (progress.state === 'running') {
      this.cancelledLibraries.add(libraryId);
      progress.state = 'cancelling';
      return 'requested';
    }
    return 'not_found'; // Job completed/failed/cancelled
  }

  /**
   * Safely update progress for a library (while running or cancelling)
   * Allows final progress updates during cancellation to maintain count accuracy
   */
  private updateProgress(
    libraryId: string,
    mutator: (progress: LibraryProgress) => void
  ): void {
    const progress = this.runningLibraries.get(libraryId);
    if (
      progress &&
      (progress.state === 'running' || progress.state === 'cancelling')
    ) {
      mutator(progress);
    }
  }

  private recordProgressOutcome(
    progress: LibraryProgress,
    item: OverlayItemInput,
    outcome: OverlayItemOutcome,
    message?: string
  ): void {
    const target = item.target || 'main';
    const title = item.title || `${target} ${item.ratingKey}`;
    const safeMessage = message
      ? scrubSecrets(message).slice(0, 300)
      : undefined;

    progress.currentItem++;
    if (outcome === 'success') progress.successCount++;
    else if (outcome === 'error') progress.errorCount++;
    else if (outcome === 'filtered') progress.filteredCount++;
    else progress.skippedCount++;
    recordOverlayTargetOutcome(progress.targetProgress, target, outcome);

    const evicted = retainOverlayItemOutcome(
      progress.itemOutcomes,
      {
        title,
        ratingKey: item.ratingKey,
        target,
        outcome,
        processedAt: Date.now(),
        ...(safeMessage ? { message: safeMessage } : {}),
        ...(item.filePath ? { filePath: item.filePath } : {}),
      },
      MAX_RETAINED_OVERLAY_ITEM_OUTCOMES
    );
    if (evicted) progress.omittedOutcomeCounts[evicted.outcome]++;

    if (outcome === 'error' && progress.itemErrors.length < 50) {
      progress.itemErrors.push({
        title,
        ratingKey: item.ratingKey,
        error: safeMessage || 'Unknown overlay error',
      });
    }

    progress._recentItemTimes.push(Date.now());
    if (progress._recentItemTimes.length > 20) {
      progress._recentItemTimes.shift();
    }
  }

  /**
   * Clean up completed jobs after TTL expires
   */
  private cleanupCompletedJobs(): void {
    const now = Date.now();
    for (const [id, status] of this.runningLibraries) {
      if (
        status.completedAt &&
        now - status.completedAt > OverlayLibraryService.COMPLETED_TTL_MS
      ) {
        this.runningLibraries.delete(id);
      }
    }
  }

  private snapshotLastCompleted(
    libraryId: string,
    progress: LibraryProgress
  ): void {
    const runningFor = Math.round(
      ((progress.completedAt ?? Date.now()) - progress.startTime) / 1000
    );
    this.lastCompletedLibraries.set(libraryId, {
      libraryId,
      running: false,
      state: progress.state,
      libraryName: progress.libraryName,
      startTime: progress.startTime,
      runningFor,
      totalItems: progress.totalItems,
      currentItem: progress.currentItem,
      currentTitle: progress.currentTitle,
      currentTarget: progress.currentTarget,
      targetProgress: cloneOverlayTargetProgress(progress.targetProgress),
      filteredCount: progress.filteredCount,
      successCount: progress.successCount,
      errorCount: progress.errorCount,
      skippedCount: progress.skippedCount,
      progressPercent:
        progress.totalItems > 0
          ? Math.min(
              100,
              Math.round((progress.currentItem / progress.totalItems) * 100)
            )
          : 100,
      estimatedSecondsRemaining: null,
      itemErrors:
        progress.itemErrors.length > 0 ? [...progress.itemErrors] : undefined,
    });
    this.lastCompletedItemOutcomes.set(libraryId, [...progress.itemOutcomes]);
    this.lastCompletedOmittedOutcomeCounts.set(libraryId, {
      ...progress.omittedOutcomeCounts,
    });
  }

  public getLastCompletedLibraries(): (LibraryStatus & {
    libraryId: string;
  })[] {
    return Array.from(this.lastCompletedLibraries.values());
  }

  public getItemOutcomeDetails(
    outcome?: OverlayItemOutcome,
    libraryIds?: readonly string[]
  ): OverlayLibraryOutcomeDetails[] {
    const selectedIds = libraryIds?.length
      ? [...new Set(libraryIds)]
      : [
          ...new Set([
            ...this.runningLibraries.keys(),
            ...this.lastCompletedLibraries.keys(),
          ]),
        ];

    return selectedIds.map((libraryId) => {
      const running = this.runningLibraries.get(libraryId);
      const completed = this.lastCompletedLibraries.get(libraryId);
      const items = running
        ? running.itemOutcomes
        : this.lastCompletedItemOutcomes.get(libraryId) ?? [];
      const omittedOutcomeCounts = running
        ? running.omittedOutcomeCounts
        : this.lastCompletedOmittedOutcomeCounts.get(libraryId);
      const omittedItems = outcome
        ? omittedOutcomeCounts?.[outcome] ?? 0
        : omittedOutcomeCounts
        ? Object.values(omittedOutcomeCounts).reduce(
            (sum, count) => sum + count,
            0
          )
        : 0;

      return {
        libraryId,
        libraryName:
          running?.libraryName ?? completed?.libraryName ?? libraryId,
        omittedItems,
        items: items
          .filter((item) => !outcome || item.outcome === outcome)
          .map((item) => ({ ...item })),
      };
    });
  }

  /**
   * Clear global caches when no jobs are running to prevent memory leaks.
   * Called after each job completes to release memory when idle.
   */
  private clearGlobalCachesIfIdle(): void {
    // Check if any library is currently running or cancelling
    const hasActiveJobs =
      this.activeStandaloneBatches > 0 ||
      Array.from(this.runningLibraries.values()).some(
        (p) => p.state === 'running' || p.state === 'cancelling'
      );

    if (!hasActiveJobs) {
      logger.debug('No active overlay jobs, clearing global caches', {
        label: 'OverlayLibrary',
        clearedCaches: [
          this.radarrMoviesCache ? 'radarr' : null,
          this.sonarrSeriesCache ? 'sonarr' : null,
          this.preloadedImdbRatings ? 'imdb' : null,
          this.preloadedTmdbReleaseDates ? 'tmdb' : null,
        ].filter(Boolean),
      });
      this.radarrMoviesCache = undefined;
      this.sonarrSeriesCache = undefined;
      this.preloadedImdbRatings = undefined;
      this.preloadedTmdbReleaseDates = undefined;
    }
  }

  /**
   * Fetch Maintainerr collections for one overlay job as a discriminated result.
   * Returns `unavailable` when Maintainerr has no hostname or API key or is too old
   * to send media arrays, and `unreachable` when a configured Maintainerr fails to
   * answer with a collection list (network error, timeout, any 4xx or 5xx, HTML),
   * never an empty list masquerading as success, so a failed fetch never wipes a countdown.
   */
  private async fetchMaintainerrCollections(
    settings: ReturnType<typeof getSettings>
  ): Promise<MaintainerrFetchResult> {
    const maintainerr = settings.maintainerr;
    if (!maintainerr?.hostname || !maintainerr?.apiKey) {
      logger.debug('Maintainerr not configured; skipping collection fetch', {
        label: 'OverlayLibrary',
      });
      return { status: 'unavailable' };
    }

    try {
      const MaintainerrAPI = (await import('@server/api/maintainerr')).default;
      const maintainerrClient = new MaintainerrAPI(maintainerr);
      const collections = await maintainerrClient.getCollections();

      // A wrong URL base can reach Maintainerr's web UI, which answers 200 with HTML
      if (
        typeof collections === 'string' &&
        (collections as string).trimStart().startsWith('<')
      ) {
        logger.error('Maintainerr sent a web page instead of collections', {
          label: 'OverlayLibrary',
        });
        return { status: 'unreachable', hint: 'probably a wrong URL base' };
      }

      if (!Array.isArray(collections)) {
        logger.error(
          'Maintainerr sent something other than a collection list',
          {
            label: 'OverlayLibrary',
          }
        );
        return { status: 'unreachable' };
      }

      // The <3.4.0 fallback endpoint (/api/collections) can omit `media`. A
      // collection without a media array can't be joined by ratingKey, so treat
      // any such response as unavailable rather than dropping every countdown.
      if (collections.some((c) => !Array.isArray(c.media))) {
        logger.warn(
          'Maintainerr response missing media arrays; treating as unavailable',
          { label: 'OverlayLibrary' }
        );
        return { status: 'unavailable' };
      }

      logger.info('Fetched Maintainerr collections for overlay job', {
        label: 'OverlayLibrary',
        collectionsCount: collections.length,
      });
      return { status: 'ok', collections };
    } catch (error) {
      const httpStatus = (error as { response?: { status?: number } }).response
        ?.status;
      logger.error('Failed to fetch Maintainerr collections', {
        label: 'OverlayLibrary',
        error: error instanceof Error ? error.message : String(error),
        httpStatus,
      });
      return {
        status: 'unreachable',
        hint: MAINTAINERR_HINT_BY_STATUS[httpStatus ?? 0],
      };
    }
  }

  /**
   * One Maintainerr fetch for a whole job, made the first time a batch needs it.
   * An unreachable result is retried once for each library after the first, and
   * warned about once.
   */
  public maintainerrForJob(): MaintainerrFetch {
    let result: Promise<MaintainerrFetchResult> | undefined;
    let warned = false;
    const libraries = new Set<string>();
    return async (libraryId) => {
      const newLibrary = !libraries.has(libraryId);
      libraries.add(libraryId);
      if (!result || (newLibrary && (await result).status === 'unreachable')) {
        result = this.fetchMaintainerrCollections(getSettings());
      }
      const fetched = await result;
      if (fetched.status === 'unreachable' && !warned) {
        warned = true;
        logger.warn(
          `Maintainerr unreachable${
            fetched.hint ? ` (${fetched.hint})` : ''
          } - leaving countdown posters unchanged`,
          { label: 'OverlayLibrary' }
        );
      }
      return fetched;
    };
  }

  /** For one-item jobs: one job a minute, so queued triggers don't each wait out a timeout. */
  private sharedMaintainerrFetch(): MaintainerrFetch {
    const settingsKey = JSON.stringify(getSettings().maintainerr ?? null);
    const shared = this.sharedMaintainerr;
    if (shared?.settingsKey === settingsKey && Date.now() < shared.expiresAt) {
      return shared.fetch;
    }

    const fetchForJob = this.maintainerrForJob();
    // One key for every library, so a failure waits out the minute instead of retrying
    const fetch: MaintainerrFetch = () => fetchForJob('');
    this.sharedMaintainerr = {
      settingsKey,
      expiresAt: Date.now() + 60_000,
      fetch,
    };
    return fetch;
  }

  /** The show's TMDB id from metadata already fetched; undefined when the show was not among it. */
  private showTmdbIdFrom(
    known: ReadonlyMap<string, PlexMetadata>,
    showKey: string
  ): { tmdbId: number | undefined } | undefined {
    const show = known.get(showKey);
    return show ? { tmdbId: extractTmdbId(show.Guid) } : undefined;
  }

  /**
   * One Seerr request list for a whole job, fetched the first time a batch needs it.
   * An unreachable result is retried once for each library after the first, and
   * warned about once.
   */
  public seerrForJob(): SeerrFetch {
    let result: Promise<SeerrJobResult> | undefined;
    let warned = false;
    const libraries = new Set<string>();
    const load = async (): Promise<SeerrJobResult> =>
      overlaySeerrIndex(await getSeerrRequests());
    return async (libraryId) => {
      const newLibrary = !libraries.has(libraryId);
      libraries.add(libraryId);
      if (!result || (newLibrary && (await result).status === 'unreachable')) {
        result = load();
      }
      const fetched = await result;
      if (fetched.status === 'unreachable' && !warned) {
        warned = true;
        logger.warn(
          `Seerr unreachable${
            fetched.hint ? ` (${fetched.hint})` : ''
          } - leaving request status posters unchanged`,
          { label: 'OverlayLibrary' }
        );
      }
      return fetched;
    };
  }

  /** For one-item jobs: one job a minute, so queued triggers don't each wait out a timeout. */
  private sharedSeerrFetch(): SeerrFetch {
    const settingsKey = JSON.stringify(getSettings().overseerr ?? null);
    const shared = this.sharedSeerr;
    if (shared?.settingsKey === settingsKey && Date.now() < shared.expiresAt) {
      return shared.fetch;
    }

    const fetchForJob = this.seerrForJob();
    const fetch: SeerrFetch = () => fetchForJob('');
    this.sharedSeerr = {
      settingsKey,
      expiresAt: Date.now() + 60_000,
      fetch,
    };
    return fetch;
  }

  /**
   * Pre-fetch IMDb ratings for all items in the library using batch API calls
   * with adaptive TTL caching based on content age.
   *
   * Optimizations:
   * 1. Extract movie, show, and episode IMDb IDs directly from Plex GUIDs
   * 2. Only call TMDB as fallback for movies/shows without IMDb GUIDs
   * 3. Deduplicate IDs before fetching
   * 4. Check adaptive cache before API calls
   * 5. Cache null ratings to avoid repeated lookups
   * 6. Store results with age-appropriate TTL (12h to 30 days)
   *
   * @param items - All items from the library
   */
  private async prefetchImdbRatings(items: PlexLibraryItem[]): Promise<void> {
    const startTime = Date.now();

    // CRITICAL: Ensure Map exists to prevent silent fallback to individual API calls
    // If this Map is undefined, buildRenderContext will make individual calls for every item
    // Reuse existing Map if present (from another library's concurrent prefetch) to avoid
    // wiping another library's data while it's still processing items
    if (!this.preloadedImdbRatings) {
      this.preloadedImdbRatings = new Map();
    }

    try {
      const cacheEntry = cacheManager.getCache('imdb-ratings');
      if (!cacheEntry?.data) {
        logger.error(
          'IMDb ratings cache not available - prefetch cannot proceed',
          {
            label: 'OverlayLibrary',
            cacheExists: !!cacheEntry,
          }
        );
        return; // Map is empty but initialized, items will make individual calls
      }
      const adaptiveCache = cacheEntry.data;

      const { imdbData, needTmdbLookup, processableItems, plexImdbCount } =
        collectImdbPrefetchCandidates(items);

      if (processableItems === 0) {
        logger.debug('No items to prefetch IMDb ratings for', {
          label: 'OverlayLibrary',
        });
        return;
      }

      logger.info('Pre-fetching IMDb ratings with adaptive TTL', {
        label: 'OverlayLibrary',
        totalItems: items.length,
        processableItems,
        imdbFromPlex: plexImdbCount,
        needTmdbLookup: needTmdbLookup.length,
      });

      // Step 2: Fetch TMDB data only for items without IMDb GUIDs
      if (needTmdbLookup.length > 0) {
        const tmdbClient = new TheMovieDb();
        const batchSize = 20;
        let tmdbFailures = 0;

        for (let i = 0; i < needTmdbLookup.length; i += batchSize) {
          const batch = needTmdbLookup.slice(i, i + batchSize);

          const promises = batch.map(async ({ tmdbId, itemType, year }) => {
            try {
              const tmdbResult =
                itemType === 'movie'
                  ? await tmdbClient.getMovie({ movieId: tmdbId })
                  : await tmdbClient.getTvShow({ tvId: tmdbId });

              const imdbId = tmdbResult.external_ids?.imdb_id;
              if (!imdbId) return undefined;

              // Use TMDB release date if available, otherwise fall back to Plex year
              let releaseYear = year;
              if ('release_date' in tmdbResult && tmdbResult.release_date) {
                releaseYear = parseInt(
                  tmdbResult.release_date.substring(0, 4),
                  10
                );
              } else if (
                'first_air_date' in tmdbResult &&
                tmdbResult.first_air_date
              ) {
                releaseYear = parseInt(
                  tmdbResult.first_air_date.substring(0, 4),
                  10
                );
              }

              return { imdbId, releaseYear };
            } catch {
              tmdbFailures++;
              return undefined;
            }
          });

          const results = await Promise.all(promises);
          for (const result of results) {
            if (result && !imdbData.has(result.imdbId)) {
              imdbData.set(result.imdbId, result);
            }
          }
        }

        if (tmdbFailures > 0) {
          logger.debug('Some TMDB lookups failed during prefetch', {
            label: 'OverlayLibrary',
            failures: tmdbFailures,
            attempted: needTmdbLookup.length,
          });
        }
      }

      logger.debug('Collected IMDb IDs for rating lookup', {
        label: 'OverlayLibrary',
        totalImdbIds: imdbData.size,
        fromPlex: plexImdbCount,
        fromTmdb: imdbData.size - plexImdbCount,
      });

      if (imdbData.size === 0) {
        // Map already initialized at function start
        return;
      }

      // Step 3: Check adaptive cache for existing ratings
      // Map already initialized at function start, just populate it
      const uncachedItems: {
        imdbId: string;
        releaseYear: number | undefined;
      }[] = [];
      let cacheHits = 0;
      let nullCacheHits = 0;

      for (const [imdbId, data] of imdbData) {
        const cachedRating = adaptiveCache.get<number | null>(imdbId);
        if (cachedRating !== undefined) {
          // Store in preloadedImdbRatings (including null) to prevent fallback API calls
          this.preloadedImdbRatings.set(imdbId, cachedRating);
          if (cachedRating === null) {
            nullCacheHits++;
          }
          cacheHits++;
        } else {
          // Need to fetch this one
          uncachedItems.push(data);
        }
      }

      logger.debug('Adaptive cache check complete', {
        label: 'OverlayLibrary',
        totalItems: imdbData.size,
        cacheHits,
        nullCacheHits,
        cacheMisses: uncachedItems.length,
      });

      // Step 4: Batch fetch only uncached IMDb ratings
      if (uncachedItems.length > 0) {
        try {
          const imdbApi = new ImdbRatingsAPI();
          const imdbIds = uncachedItems.map((item) => item.imdbId);
          const ratings = await imdbApi.getRatings(imdbIds);

          // Create lookup map for release years
          const releaseYearMap = new Map<string, number | undefined>();
          for (const item of uncachedItems) {
            releaseYearMap.set(item.imdbId, item.releaseYear);
          }

          // Track which IDs got ratings
          const receivedIds = new Set<string>();

          // Step 5: Store each rating with age-appropriate TTL
          for (const rating of ratings) {
            receivedIds.add(rating.imdbId);
            const releaseYear = releaseYearMap.get(rating.imdbId);
            const ttl = getAdaptiveTtl(releaseYear);

            if (rating.rating !== null) {
              this.preloadedImdbRatings.set(rating.imdbId, rating.rating);
              adaptiveCache.set(rating.imdbId, rating.rating, ttl);
            } else {
              // Cache null rating with adaptive TTL based on content age
              const nullTtl = getNullRatingTtl(releaseYear);
              this.preloadedImdbRatings.set(rating.imdbId, null);
              adaptiveCache.set(rating.imdbId, null, nullTtl);
            }
          }

          // Cache any IDs that weren't in the response as null
          for (const item of uncachedItems) {
            if (!receivedIds.has(item.imdbId)) {
              const nullTtl = getNullRatingTtl(item.releaseYear);
              this.preloadedImdbRatings.set(item.imdbId, null);
              adaptiveCache.set(item.imdbId, null, nullTtl);
            }
          }

          const elapsed = Date.now() - startTime;
          const apiCalls = Math.ceil(uncachedItems.length / 100);
          logger.info('Pre-fetched IMDb ratings successfully', {
            label: 'OverlayLibrary',
            totalImdbIds: imdbData.size,
            fromPlexGuids: plexImdbCount,
            fromTmdbLookup: imdbData.size - plexImdbCount,
            cacheHits,
            fetchedFromApi: uncachedItems.length,
            ratingsReceived: this.preloadedImdbRatings.size,
            batchApiCalls: apiCalls,
            elapsedMs: elapsed,
          });
        } catch (error) {
          // Don't fail the job if pre-fetch fails - items will fall back to individual calls
          logger.warn(
            'Failed to pre-fetch IMDb ratings, will use individual calls',
            {
              label: 'OverlayLibrary',
              error: error instanceof Error ? error.message : String(error),
            }
          );
          // Keep any cached ratings we found
        }
      } else {
        const elapsed = Date.now() - startTime;
        logger.info('All IMDb ratings served from cache', {
          label: 'OverlayLibrary',
          totalImdbIds: imdbData.size,
          cacheHits,
          nullCacheHits,
          elapsedMs: elapsed,
        });
      }
    } catch (error) {
      // Outer catch: handle any unexpected errors during prefetch setup
      // The Map is already initialized, so items can still use it (even if empty)
      const elapsed = Date.now() - startTime;
      logger.error('IMDb prefetch failed unexpectedly', {
        label: 'OverlayLibrary',
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        elapsedMs: elapsed,
        preloadedCount: this.preloadedImdbRatings?.size ?? 0,
      });
      // Don't rethrow - job can continue with individual API calls as fallback
    }
  }

  /** Resolve episode IMDb ratings and aggregate them by Plex season key. */
  public async fetchSeasonImdbRatings(
    plexApi: PlexAPI,
    seasonRatingKeys: readonly string[]
  ): Promise<Map<string, number>> {
    const uniqueSeasonKeys = [...new Set(seasonRatingKeys)];
    const episodeSeasonKeys = new Map<string, string>();
    const childMetadata = new Map<string, PlexMetadata>();
    const seasonBatchSize = 10;

    for (let i = 0; i < uniqueSeasonKeys.length; i += seasonBatchSize) {
      const seasonBatch = uniqueSeasonKeys.slice(i, i + seasonBatchSize);
      const results = await Promise.all(
        seasonBatch.map(async (seasonRatingKey) => {
          try {
            return {
              seasonRatingKey,
              children: await plexApi.getChildrenMetadata(seasonRatingKey),
            };
          } catch (error) {
            logger.warn('Failed to list season episodes for IMDb aggregation', {
              label: 'OverlayLibrary',
              seasonRatingKey,
              error: error instanceof Error ? error.message : String(error),
            });
            return { seasonRatingKey, children: [] as PlexMetadata[] };
          }
        })
      );

      for (const { seasonRatingKey, children } of results) {
        for (const child of children) {
          if (child.type !== 'episode') continue;
          episodeSeasonKeys.set(child.ratingKey, seasonRatingKey);
          childMetadata.set(child.ratingKey, child);
        }
      }
    }

    const episodeRatingKeys = [...episodeSeasonKeys.keys()];
    if (episodeRatingKeys.length === 0) return new Map();

    const batchMetadata = await plexApi.getMetadataBatch(episodeRatingKeys);
    const episodes: PlexLibraryItem[] = [];
    for (const episodeRatingKey of episodeRatingKeys) {
      const meta =
        batchMetadata.get(episodeRatingKey) ??
        childMetadata.get(episodeRatingKey);
      if (!meta) continue;

      episodes.push({
        ratingKey: meta.ratingKey,
        parentRatingKey: episodeSeasonKeys.get(episodeRatingKey),
        title: meta.title,
        year: (meta as { year?: number }).year,
        type: 'episode',
        guid: meta.guid || '',
        Guid: meta.Guid?.filter((guid) => guid.id?.startsWith('imdb://')),
        addedAt: meta.addedAt || 0,
        updatedAt: meta.updatedAt || 0,
      } as PlexLibraryItem);
    }

    await this.prefetchImdbRatings(episodes);
    const seasonRatings = calculateSeasonImdbRatings(
      episodes,
      this.preloadedImdbRatings
    );

    logger.info('Calculated season IMDb ratings from rated episodes', {
      label: 'OverlayLibrary',
      requestedSeasons: uniqueSeasonKeys.length,
      episodes: episodes.length,
      ratedSeasons: seasonRatings.size,
    });

    return seasonRatings;
  }

  /**
   * Resolve exact TMDB ratings for season and episode artwork. TMDB's season
   * details response includes every episode, so requests are deduplicated by
   * show/season and never fan out into one API call per episode.
   */
  public async fetchTmdbChildRatingContexts(
    plexApi: PlexAPI,
    items: readonly OverlayItemInput[],
    knownMetadata: ReadonlyMap<string, PlexMetadata> = new Map()
  ): Promise<{
    contexts: Map<string, Partial<OverlayRenderContext>>;
    failedRatingKeys: Set<string>;
  }> {
    const childItems = items.filter(
      (item) => item.target === 'season' || item.target === 'episode'
    );
    const contexts = new Map<string, Partial<OverlayRenderContext>>();
    const failedRatingKeys = new Set<string>();

    // Every child receives an explicit empty rating first. This prevents a
    // parent show's TMDB score from leaking into unrated/mismatched artwork.
    for (const item of childItems) {
      contexts.set(item.ratingKey, toTmdbRatingContext());
    }
    if (childItems.length === 0) return { contexts, failedRatingKeys };

    const metadata = new Map(knownMetadata);
    const requiredMetadataKeys = [
      ...new Set(
        childItems.flatMap((item) => [
          item.ratingKey,
          ...(item.contextFallbackRatingKey
            ? [item.contextFallbackRatingKey]
            : []),
        ])
      ),
    ];
    const missingMetadataKeys = requiredMetadataKeys.filter(
      (ratingKey) => !metadata.has(ratingKey)
    );
    if (missingMetadataKeys.length > 0) {
      const fetched = await plexApi.getMetadataBatch(missingMetadataKeys);
      for (const [ratingKey, value] of fetched) {
        metadata.set(ratingKey, value);
      }
    }

    type SeasonRequest = {
      tvId: number;
      seasonNumber: number;
      items: {
        item: OverlayItemInput;
        episodeNumber?: number;
      }[];
    };
    const requests = new Map<string, SeasonRequest>();

    for (const item of childItems) {
      const childMetadata = metadata.get(item.ratingKey);
      const parentMetadata = item.contextFallbackRatingKey
        ? metadata.get(item.contextFallbackRatingKey)
        : undefined;
      const tvId = extractTmdbId(parentMetadata?.Guid);
      const configuredSeasonNumber = item.contextOverrides?.seasonNumber;
      const seasonNumber =
        typeof configuredSeasonNumber === 'number'
          ? configuredSeasonNumber
          : item.target === 'season'
          ? childMetadata?.index
          : childMetadata?.parentIndex;
      const configuredEpisodeNumber = item.contextOverrides?.episodeNumber;
      const episodeNumber =
        item.target === 'episode'
          ? typeof configuredEpisodeNumber === 'number'
            ? configuredEpisodeNumber
            : childMetadata?.index
          : undefined;

      if (
        tvId === undefined ||
        seasonNumber === undefined ||
        !Number.isInteger(seasonNumber) ||
        seasonNumber < 0 ||
        (item.target === 'episode' &&
          (episodeNumber === undefined ||
            !Number.isInteger(episodeNumber) ||
            episodeNumber < 0))
      ) {
        logger.debug('TMDB child rating identity is incomplete', {
          label: 'OverlayLibrary',
          ratingKey: item.ratingKey,
          target: item.target,
          tvId,
          seasonNumber,
          episodeNumber,
        });
        continue;
      }

      const requestKey = `${tvId}:${seasonNumber}`;
      const request = requests.get(requestKey) ?? {
        tvId,
        seasonNumber,
        items: [],
      };
      request.items.push({ item, episodeNumber });
      requests.set(requestKey, request);
    }

    const tmdbClient = new TheMovieDb();
    await mapWithConcurrency([...requests.values()], 10, async (request) => {
      try {
        const season = await tmdbClient.getTvSeason({
          tvId: request.tvId,
          seasonNumber: request.seasonNumber,
        });

        for (const member of request.items) {
          contexts.set(
            member.item.ratingKey,
            member.item.target === 'season'
              ? getTmdbSeasonRatingContext(season)
              : getTmdbEpisodeRatingContext(
                  season,
                  member.episodeNumber as number
                )
          );
        }
      } catch (error) {
        for (const member of request.items) {
          failedRatingKeys.add(member.item.ratingKey);
        }
        logger.warn('Failed to fetch TMDB child ratings', {
          label: 'OverlayLibrary',
          tvId: request.tvId,
          seasonNumber: request.seasonNumber,
          affectedItems: request.items.length,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });

    logger.info('Resolved TMDB child ratings', {
      label: 'OverlayLibrary',
      requestedItems: childItems.length,
      seasonRequests: requests.size,
      ratedItems: [...contexts.values()].filter(
        (context) => context.tmdbRating !== undefined
      ).length,
      failedItems: failedRatingKeys.size,
    });

    return { contexts, failedRatingKeys };
  }

  /**
   * Pre-fetch TMDB release date info for all items in the library.
   * Uses concurrency-limited parallel fetching since TMDB has no batch API.
   * Results are cached with adaptive TTL based on content age.
   */
  private async prefetchTmdbReleaseDates(
    items: PlexLibraryItem[]
  ): Promise<void> {
    const startTime = Date.now();

    // Reuse existing Map if present to avoid wiping another library's data
    if (!this.preloadedTmdbReleaseDates) {
      this.preloadedTmdbReleaseDates = new Map();
    }

    try {
      const cacheEntry = cacheManager.getCache('tmdb-releases');
      if (!cacheEntry?.data) {
        logger.error(
          'TMDB releases cache not available - prefetch cannot proceed',
          {
            label: 'OverlayLibrary',
            cacheExists: !!cacheEntry,
          }
        );
        return;
      }
      const adaptiveCache = cacheEntry.data;

      // Filter to movies/shows only (skip episodes/seasons)
      const processableItems = items.filter(
        (item) => item.type === 'movie' || item.type === 'show'
      );

      if (processableItems.length === 0) {
        logger.debug('No items to prefetch TMDB release dates for', {
          label: 'OverlayLibrary',
        });
        return;
      }

      // Extract TMDB IDs from Plex GUIDs
      const tmdbItems: {
        tmdbId: number;
        mediaType: 'movie' | 'show';
        year?: number;
      }[] = [];
      const seen = new Set<string>();

      for (const item of processableItems) {
        if (!item.Guid || !Array.isArray(item.Guid)) continue;

        const tmdbGuid = item.Guid.find((g) => g.id?.startsWith('tmdb://'));
        if (tmdbGuid) {
          const match = tmdbGuid.id.match(/tmdb:\/\/(\d+)/);
          if (match) {
            const tmdbId = parseInt(match[1], 10);
            const mediaType = item.type === 'movie' ? 'movie' : 'show';
            const cacheKey = `${tmdbId}:${mediaType}`;

            if (!seen.has(cacheKey)) {
              seen.add(cacheKey);
              tmdbItems.push({ tmdbId, mediaType, year: item.year });
            }
          }
        }
      }

      logger.info('Pre-fetching TMDB release dates', {
        label: 'OverlayLibrary',
        totalItems: items.length,
        processableItems: processableItems.length,
        uniqueTmdbIds: tmdbItems.length,
      });

      if (tmdbItems.length === 0) {
        return;
      }

      // Release dates are region-preferred, so region is part of the persistent
      // cache key: a change to watchProviderRegion (or a deploy that changes the
      // extraction logic) must not be masked by entries keyed without it. The
      // in-memory preload map stays keyed `${tmdbId}:${mediaType}` to match the
      // lookup in fetchReleaseDateInfo.
      const region = getSettings().overlays?.watchProviderRegion || 'US';

      // Check cache for existing entries
      const uncachedItems: typeof tmdbItems = [];
      let cacheHits = 0;
      let nullCacheHits = 0;

      for (const item of tmdbItems) {
        const mapKey = `${item.tmdbId}:${item.mediaType}`;
        const cacheKey = `${mapKey}:${region}`;
        const cached = adaptiveCache.get<ReleaseDateInfo | null>(cacheKey);

        if (cached !== undefined) {
          this.preloadedTmdbReleaseDates.set(mapKey, cached);
          logger.debug('Prefetch: cache HIT', {
            label: 'OverlayLibrary',
            cacheKey,
            releaseDate: cached?.releaseDate ?? 'null',
            // fork#35: surface the time-sensitive dates so a stale next-episode
            // entry is greppable in the logs, not just a code read.
            nextEpisodeAirDate: cached?.nextEpisodeAirDate ?? 'none',
            nextSeasonAirDate: cached?.nextSeasonAirDate ?? 'none',
          });
          if (cached === null) {
            nullCacheHits++;
          }
          cacheHits++;
        } else {
          uncachedItems.push(item);
        }
      }

      logger.debug('TMDB release date cache check complete', {
        label: 'OverlayLibrary',
        totalItems: tmdbItems.length,
        cacheHits,
        nullCacheHits,
        cacheMisses: uncachedItems.length,
      });

      // Fetch uncached items with concurrency limit
      if (uncachedItems.length > 0) {
        const tmdbClient = new TheMovieDb();
        const concurrency = 10; // Parallel requests at a time
        let fetchSuccess = 0;
        let fetchFailures = 0;

        // Capture reference for use in async callbacks (TypeScript flow analysis)
        const preloadedMap = this.preloadedTmdbReleaseDates;

        // Process in batches with concurrency limit
        for (let i = 0; i < uncachedItems.length; i += concurrency) {
          const batch = uncachedItems.slice(i, i + concurrency);

          const promises = batch.map(async ({ tmdbId, mediaType, year }) => {
            const mapKey = `${tmdbId}:${mediaType}`;
            const cacheKey = `${mapKey}:${region}`;
            try {
              let releaseDateInfo: ReleaseDateInfo | null = null;

              if (mediaType === 'movie') {
                const movieDetails = await tmdbClient.getMovie({
                  movieId: tmdbId,
                });

                // Extract release date using the same logic as fetchReleaseDateInfo
                if (movieDetails.release_dates?.results) {
                  const determined = movieReleaseInfoFromTmdb(
                    movieDetails.release_dates.results,
                    region
                  );
                  if (determined) {
                    releaseDateInfo = determined;
                    logger.debug('Prefetch: determined release date', {
                      label: 'OverlayLibrary',
                      tmdbId,
                      releaseDate: determined.releaseDate,
                      isEstimated: determined.isEstimated,
                      releaseSource: determined.releaseSource,
                    });
                  }
                }

                // Fallback to simple release_date
                if (!releaseDateInfo && movieDetails.release_date) {
                  releaseDateInfo = {
                    releaseDate: movieDetails.release_date,
                    isEstimated: false,
                    releaseSource: 'tmdb',
                  };
                }
              } else {
                // TV show
                const showDetails = await tmdbClient.getTvShow({
                  tvId: tmdbId,
                });
                const nextEpisode = showDetails.next_episode_to_air;

                if (nextEpisode?.air_date) {
                  releaseDateInfo = {
                    // Set releaseDate from first_air_date (matches original fetchReleaseDateInfo)
                    releaseDate:
                      showDetails.first_air_date || nextEpisode.air_date,
                    nextEpisodeAirDate: nextEpisode.air_date,
                    seasonNumber: nextEpisode.season_number,
                    episodeNumber: nextEpisode.episode_number,
                    tvdbId: showDetails.external_ids?.tvdb_id,
                  };

                  // Check for season premiere
                  if (
                    nextEpisode.episode_number === 1 &&
                    nextEpisode.season_number > 0
                  ) {
                    releaseDateInfo.nextSeasonAirDate = nextEpisode.air_date;
                  }

                  releaseDateInfo.lastSeasonAirDate = latestAiredSeasonDate(
                    showDetails.seasons
                  );
                } else {
                  // TMDB doesn't have next_episode_to_air
                  // Don't cache null - let per-item call try Sonarr fallback
                  // This avoids suppressing the Sonarr fallback logic in fetchReleaseDateInfo
                  return; // Skip caching, will be handled per-item
                }
              }

              // Cache the result with adaptive TTL, capped for recent releases
              const baseTtl = getAdaptiveTtl(year);
              let ttl = capTtlForRecentRelease(
                releaseDateInfo?.releaseDate,
                baseTtl
              );
              // fork#35: the adaptive TTL is keyed on the show's release YEAR, but
              // the value cached here is the next episode air date. Cap the TTL so
              // the entry cannot outlive that date and serve a stale (undefined)
              // daysUntilNextEpisode. nextSeasonAirDate, when present, equals
              // nextEpisodeAirDate (season premiere), so this covers both.
              if (releaseDateInfo?.nextEpisodeAirDate) {
                ttl = capTtlForUpcomingDate(
                  releaseDateInfo.nextEpisodeAirDate,
                  ttl
                );
              }
              if (releaseDateInfo) {
                preloadedMap?.set(mapKey, releaseDateInfo);
                adaptiveCache.set(cacheKey, releaseDateInfo, ttl);
                fetchSuccess++;
              } else {
                // For movies without release dates, cache null
                const nullTtl = getNullRatingTtl(year);
                preloadedMap?.set(mapKey, null);
                adaptiveCache.set(cacheKey, null, nullTtl);
              }
            } catch (error) {
              fetchFailures++;
              // fork#35: a thrown fetch is NOT an authoritative "no release date"
              // - caching it as null (for either media type) strips a date
              // overlay until the null TTL expires AND makes the per-item path
              // return a preloaded null without setting fetchStatus.failed, so
              // the Mechanism-2 skip-guard is bypassed. Leave the item uncached
              // so the per-item live fetch runs and can set failed -> skip.
              logger.debug('TMDB prefetch failed for item', {
                label: 'OverlayLibrary',
                tmdbId,
                mediaType,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          });

          await Promise.all(promises);
        }

        const elapsed = Date.now() - startTime;
        logger.info('Pre-fetched TMDB release dates successfully', {
          label: 'OverlayLibrary',
          totalTmdbIds: tmdbItems.length,
          cacheHits,
          fetchedFromApi: uncachedItems.length,
          fetchSuccess,
          fetchFailures,
          preloadedCount: this.preloadedTmdbReleaseDates.size,
          elapsedMs: elapsed,
        });
      } else {
        const elapsed = Date.now() - startTime;
        logger.info('All TMDB release dates served from cache', {
          label: 'OverlayLibrary',
          totalTmdbIds: tmdbItems.length,
          cacheHits,
          nullCacheHits,
          elapsedMs: elapsed,
        });
      }
    } catch (error) {
      const elapsed = Date.now() - startTime;
      logger.error('TMDB release date prefetch failed unexpectedly', {
        label: 'OverlayLibrary',
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        elapsedMs: elapsed,
        preloadedCount: this.preloadedTmdbReleaseDates?.size ?? 0,
      });
      // Don't rethrow - job can continue with individual API calls as fallback
    }
  }

  /**
   * Calculate ETA using rolling average of recent item times
   * Returns null if not enough data, caps at 2 hours
   */
  private calculateEta(progress: LibraryProgress): number | null {
    const times = progress._recentItemTimes;

    // Need at least 5 samples and library must have 20+ items
    if (times.length < 5 || progress.totalItems < 20) {
      return null;
    }

    // Calculate average ms per item from rolling window
    const windowDuration = times[times.length - 1] - times[0];
    const avgMsPerItem = windowDuration / (times.length - 1);

    // Estimate remaining time
    const remaining = progress.totalItems - progress.currentItem;
    const etaMs = remaining * avgMsPerItem;

    // Cap at 2 hours (7200 seconds)
    return Math.min(7200, Math.round(etaMs / 1000));
  }

  /**
   * Get status for a specific library
   */
  public getLibraryStatus(
    libraryId: string
  ): LibraryStatus | { running: false } {
    // Clean up expired entries first
    this.cleanupCompletedJobs();

    const progress = this.runningLibraries.get(libraryId);
    if (!progress) {
      return { running: false };
    }

    const runningFor = Math.round((Date.now() - progress.startTime) / 1000);

    // Calculate progress percent (clamped 0-100)
    const rawPercent =
      progress.totalItems > 0
        ? (progress.currentItem / progress.totalItems) * 100
        : 0;
    const progressPercent = Math.min(100, Math.max(0, Math.round(rawPercent)));

    // Calculate ETA
    const estimatedSecondsRemaining = this.calculateEta(progress);

    // Return cloned status object
    return {
      running: progress.state === 'running' || progress.state === 'cancelling',
      state: progress.state,
      libraryName: progress.libraryName,
      startTime: progress.startTime,
      runningFor,
      totalItems: progress.totalItems,
      currentItem: progress.currentItem,
      currentTitle: progress.currentTitle,
      currentTarget: progress.currentTarget,
      targetProgress: cloneOverlayTargetProgress(progress.targetProgress),
      filteredCount: progress.filteredCount,
      successCount: progress.successCount,
      errorCount: progress.errorCount,
      skippedCount: progress.skippedCount,
      progressPercent,
      estimatedSecondsRemaining,
      itemErrors:
        progress.itemErrors.length > 0 ? [...progress.itemErrors] : undefined,
    };
  }

  /**
   * Get all running libraries with full status
   */
  public getAllRunningLibraries(): (LibraryStatus & { libraryId: string })[] {
    this.cleanupCompletedJobs();

    return Array.from(this.runningLibraries.entries())
      .map(([libraryId]) => {
        const status = this.getLibraryStatus(libraryId);
        if ('state' in status) {
          return { libraryId, ...status };
        }
        return null;
      })
      .filter((s): s is LibraryStatus & { libraryId: string } => s !== null);
  }

  /**
   * Initialize caches if needed (call at start of overlay job)
   * Note: We no longer clear caches here because they're either:
   * - Global (Radarr/Sonarr/Maintainerr/IMDb data) - shared across libraries
   * - Per-library scoped (requiredContextFields) - keyed by libraryId
   * Clearing would wipe another concurrent library's data.
   */
  private initializeCachesIfNeeded() {
    // Initialize global caches only if they don't exist
    // These are shared across concurrent library processing
    if (!this.radarrMoviesCache) {
      this.radarrMoviesCache = new Map();
    }
    if (!this.sonarrSeriesCache) {
      this.sonarrSeriesCache = new Map();
    }
    // preloadedImdbRatings is initialized on-demand
    // (Maintainerr collections are fetched per job; see maintainerrForJob)
    // requiredContextFieldsByLibrary is already initialized as a Map
  }

  /**
   * Build a map of item ratingKey → collection IDs for all agregarr and pre-existing collections.
   * Called once at the start of an overlay job for efficient per-item lookups.
   */
  private async buildCollectionMembershipMap(
    plexApi: PlexAPI
  ): Promise<Map<string, string[]>> {
    const membershipMap = new Map<string, string[]>();
    const settings = getSettings();

    // Gather all collections with ratingKeys: agregarr-created + pre-existing
    const collectionsToCheck: { id: string; ratingKey: string }[] = [];

    const agregarrConfigs = settings.plex.collectionConfigs || [];
    for (const config of agregarrConfigs) {
      if (config.collectionRatingKey) {
        collectionsToCheck.push({
          id: config.id,
          ratingKey: config.collectionRatingKey,
        });
      }
    }

    const { preExistingCollectionConfigService } = await import(
      '@server/lib/collections/services/PreExistingCollectionConfigService'
    );
    const preExistingConfigs = preExistingCollectionConfigService.getConfigs();
    for (const config of preExistingConfigs) {
      if (config.collectionRatingKey) {
        collectionsToCheck.push({
          id: config.id,
          ratingKey: config.collectionRatingKey,
        });
      }
    }

    logger.info('Building collection membership map for overlay conditions', {
      label: 'OverlayLibrary',
      totalCollections: collectionsToCheck.length,
    });

    for (const { id, ratingKey } of collectionsToCheck) {
      try {
        const itemRatingKeys = await plexApi.getCollectionItems(ratingKey);
        for (const itemKey of itemRatingKeys) {
          const existing = membershipMap.get(itemKey);
          if (existing) {
            existing.push(id);
          } else {
            membershipMap.set(itemKey, [id]);
          }
        }
      } catch (error) {
        logger.debug('Failed to fetch items for collection', {
          label: 'OverlayLibrary',
          collectionId: id,
          collectionRatingKey: ratingKey,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    logger.info('Collection membership map built', {
      label: 'OverlayLibrary',
      collectionsChecked: collectionsToCheck.length,
      itemsWithMembership: membershipMap.size,
    });

    return membershipMap;
  }

  /**
   * Refresh rank lookups for the collections that enabled templates reference
   * through a Collection Rank variable. Per-collection replacement keeps
   * concurrent library jobs from wiping each other's entries.
   */
  private async refreshCollectionRanks(
    plexApi: PlexAPI,
    templates: OverlayTemplate[]
  ): Promise<void> {
    const ids = extractRankCollectionIds(
      templates.map((template) => template.getTemplateData()),
      templates.map((template) => template.getApplicationCondition())
    );
    if (ids.size === 0) return;

    const settings = getSettings();
    const { preExistingCollectionConfigService } = await import(
      '@server/lib/collections/services/PreExistingCollectionConfigService'
    );
    const configs: RankCollectionConfig[] = [
      ...(settings.plex.collectionConfigs || []),
      ...preExistingCollectionConfigService.getConfigs(),
    ];

    await refreshRankCache(
      this.collectionRankCache,
      ids,
      configs,
      (ratingKey) => plexApi.getCollectionItemsOrThrow(ratingKey),
      (collectionId, error) =>
        logger.warn(
          'Failed to fetch collection order for rank; keeping last known ranks',
          {
            label: 'OverlayLibrary',
            collectionId,
            error: error instanceof Error ? error.message : String(error),
          }
        )
    );
  }

  /**
   * Apply overlays to all items in a library
   * Uses mutex-like behavior to prevent concurrent processing of the same library
   */
  async applyOverlaysToLibrary(
    libraryId: string,
    checkCancelled?: () => boolean,
    fetchMaintainerr = this.maintainerrForJob(),
    fetchSeerr = this.seerrForJob()
  ): Promise<void> {
    // Mutex: wait for any in-progress job to complete before starting
    // Loop to handle multiple waiters waking up simultaneously
    let existing = this.runningLibraries.get(libraryId);
    while (
      existing &&
      (existing.state === 'running' || existing.state === 'cancelling')
    ) {
      logger.warn('Library already being processed, waiting for completion', {
        label: 'OverlayLibrary',
        libraryId,
        libraryName: existing.libraryName,
        state: existing.state,
        startedAt: new Date(existing.startTime).toISOString(),
        runningFor: `${Math.round((Date.now() - existing.startTime) / 1000)}s`,
      });
      // Wait for existing job, catch errors so retries proceed after failures
      await existing._promise.catch(() => undefined);
      // Re-check in case another waiter started a new job
      existing = this.runningLibraries.get(libraryId);
    }

    // Clean up old completed jobs
    this.cleanupCompletedJobs();

    // Create a deferred promise to set in the map immediately
    // This prevents race conditions where two calls pass the check before either awaits
    let resolveDeferred!: () => void;
    let rejectDeferred!: (error: Error) => void;
    const deferredPromise = new Promise<void>((resolve, reject) => {
      resolveDeferred = resolve;
      rejectDeferred = reject;
    });

    // Initialize progress with all fields BEFORE any await (to prevent race condition)
    this.runningLibraries.set(libraryId, {
      libraryName: libraryId, // Will update after config fetch
      startTime: Date.now(),
      state: 'running',
      completedAt: undefined,
      totalItems: 0,
      currentItem: 0,
      currentTitle: '',
      currentTarget: null,
      targetProgress: createOverlayTargetProgress(),
      filteredCount: 0,
      successCount: 0,
      errorCount: 0,
      skippedCount: 0,
      itemErrors: [],
      itemOutcomes: [],
      omittedOutcomeCounts: {
        success: 0,
        error: 0,
        skipped: 0,
        filtered: 0,
      },
      _recentItemTimes: [],
      _promise: deferredPromise,
    });

    // Create cancellation checker that includes both external callback and internal set
    const combinedCheckCancelled = () => {
      if (checkCancelled && checkCancelled()) return true;
      return this.cancelledLibraries.has(libraryId);
    };

    try {
      // Get library configuration
      const configRepository = getRepository(OverlayLibraryConfig);
      const config = await configRepository.findOne({
        where: { libraryId },
      });

      // Update libraryName now that we have config
      this.updateProgress(libraryId, (p) => {
        p.libraryName = config?.libraryName || libraryId;
      });

      // Process the library
      await this.processLibraryOverlays(
        libraryId,
        config,
        combinedCheckCancelled,
        fetchMaintainerr,
        fetchSeerr
      );

      // Mark completed (stays in map for TTL period)
      // Set completedAt for ANY state to ensure TTL cleanup works
      const progress = this.runningLibraries.get(libraryId);
      if (progress) {
        // If still running, mark completed. If cancelling but finished, mark cancelled.
        if (progress.state === 'running') {
          progress.state = 'completed';
        } else if (progress.state === 'cancelling') {
          progress.state = 'cancelled';
        }
        // Always set completedAt for TTL cleanup
        progress.completedAt = Date.now();
        this.snapshotLastCompleted(libraryId, progress);
      }
      resolveDeferred();
    } catch (error) {
      // Mark failed
      const progress = this.runningLibraries.get(libraryId);
      if (progress) {
        progress.state = 'failed';
        progress.completedAt = Date.now();
        this.snapshotLastCompleted(libraryId, progress);
      }
      rejectDeferred(error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      // Clean up cancellation flag and per-library state
      this.cancelledLibraries.delete(libraryId);
      this.requiredContextFieldsByLibrary.delete(libraryId);
      this.aggregatedMediaByLibrary.delete(libraryId);
      // Clear global caches if no other jobs are running (prevents memory leak)
      this.clearGlobalCachesIfIdle();
    }
  }

  /**
   * Internal method to process library overlays
   */
  private async processLibraryOverlays(
    libraryId: string,
    config: OverlayLibraryConfig | null,
    checkCancelled: (() => boolean) | undefined,
    fetchMaintainerr: MaintainerrFetch,
    fetchSeerr: SeerrFetch
  ): Promise<void> {
    try {
      // Initialize caches at start of job (creates if needed, doesn't clear existing)
      this.initializeCachesIfNeeded();

      // Clear TMDB URL cache to avoid stale data from previous runs
      const { plexBasePosterManager } = await import(
        '@server/lib/overlays/PlexBasePosterManager'
      );
      plexBasePosterManager.clearTmdbUrlCache();

      // Also clean up expired TMDB poster files
      await plexBasePosterManager.cleanTmdbCache();

      logger.info('Starting overlay application for library', {
        label: 'OverlayLibrary',
        libraryId,
      });

      // Season cleanup has to run from the config-driven early returns below,
      // which are reached before the Plex client used to exist. Resolving it
      // lazily hoists it without cost: a library with no config and no tracked
      // seasons does zero Plex work and never builds a client. A library that
      // DOES have departed season rows will build one, so 'No admin user found'
      // becomes reachable from those branches - correctly, since there is then
      // real Plex work to do, and the throw happens before any deletion.
      let plexApiInstance: PlexAPI | undefined;
      const getPlexApi = async (): Promise<PlexAPI> => {
        if (!plexApiInstance) {
          const { getAdminUser } = await import(
            '@server/lib/collections/core/CollectionUtilities'
          );
          const admin = await getAdminUser();

          if (!admin) {
            throw new Error('No admin user found');
          }

          plexApiInstance = new PlexAPI({ plexToken: admin.plexToken });
        }

        return plexApiInstance;
      };

      if (!config) {
        logger.info('No overlay configuration for library', {
          label: 'OverlayLibrary',
          libraryId,
        });

        // Deleting the config row does not delete the season rows keyed to this
        // library, and nothing else ever visits them - so without this the
        // countdown poster would stay on Plex forever. `config` comes from a
        // findOne, which returns null only for a confirmed absent row, so this is
        // configuration, not a data read that could hiccup.
        await this.cleanupDepartedSeasonOverlays(
          getPlexApi,
          libraryId,
          new Set(),
          checkCancelled
        );
        return;
      }

      if (config.enabledOverlays.length === 0) {
        logger.info('No overlays enabled for library', {
          label: 'OverlayLibrary',
          libraryId,
        });

        // Configuration, not a data read: the user turned overlays off, so every
        // season we still overlay has departed by definition.
        await this.cleanupDepartedSeasonOverlays(
          getPlexApi,
          libraryId,
          new Set(),
          checkCancelled
        );
        return;
      }

      const mediaType = getOverlayLibraryType(libraryId, config.mediaType);
      const fullSyncTargets = normalizeOverlaySyncTargets(
        config.fullSyncTargets,
        mediaType
      );
      if (fullSyncTargets.length === 0) {
        logger.info('Full overlay sync disabled for library', {
          label: 'OverlayLibrary',
          libraryId,
        });
        return;
      }

      // Get enabled overlay templates
      const templateRepository = getRepository(OverlayTemplate);
      const enabledTemplateIds = config.enabledOverlays
        .filter((o) => o.enabled)
        .map((o) => o.templateId);

      const templates = await templateRepository.findByIds(enabledTemplateIds);

      if (templates.length === 0) {
        logger.info('No templates found for library', {
          label: 'OverlayLibrary',
          libraryId,
        });

        // Gate cleanup on the config JSON, never on the query result. An empty
        // enabledTemplateIds is the user disabling every overlay. An empty
        // findByIds against a non-empty id list is a transient DB read, and
        // restoring every season poster on the strength of one is not undoable.
        if (enabledTemplateIds.length === 0) {
          await this.cleanupDepartedSeasonOverlays(
            getPlexApi,
            libraryId,
            new Set(),
            checkCancelled
          );
        } else {
          logger.warn(
            'Enabled templates missing from database - skipping season cleanup',
            {
              label: 'OverlayLibrary',
              libraryId,
              enabledTemplateIds,
            }
          );
        }
        return;
      }

      const drawable = drawableTemplates(templates, config);

      // Sort templates by layer order
      const sortedTemplates = drawable.sort((a, b) => {
        const orderA =
          config.enabledOverlays.find((o) => o.templateId === a.id)
            ?.layerOrder || 0;
        const orderB =
          config.enabledOverlays.find((o) => o.templateId === b.id)
            ?.layerOrder || 0;
        return orderA - orderB;
      });
      const mainTemplates = fullSyncTargets.includes('main')
        ? sortedTemplates.filter((template) =>
            layerDrawsOn(template, 'main', config.layerOverrides)
          )
        : [];
      const seasonTemplates = sortedTemplates.filter((template) =>
        layerDrawsOn(template, 'season', config.layerOverrides)
      );
      const syncSeasons =
        mediaType === 'show' &&
        fullSyncTargets.includes('season') &&
        seasonTemplates.length > 0;
      const syncEpisodes =
        mediaType === 'show' &&
        fullSyncTargets.includes('episode') &&
        sortedTemplates.some((template) =>
          layerDrawsOn(template, 'episode', config.layerOverrides)
        );
      const seasonCountdown = sortedTemplates.some((template) =>
        drawsSeasonCountdown(template, config)
      );
      // Cleaning these up still needs Maintainerr's outage check
      const seasonsOutsideFullSync = !syncSeasons && seasonTemplates.length > 0;
      // An Off that leaves seasons no layer works like the toggle being off
      const seasonSubpass =
        !!config.enableMaintainerrSeasonOverlays &&
        (seasonCountdown ||
          seasonsOutsideFullSync ||
          !templates.some((template) => isOffForSeasons(template, config)));

      // Pre-analyze all enabled templates to determine which context fields are needed
      // This allows skipping expensive API calls (e.g., RT ratings) if no template uses them
      const templateDataArray = sortedTemplates.map((t) => t.getTemplateData());
      const applicationConditions = sortedTemplates.map((t) =>
        t.getApplicationCondition()
      );
      const requiredContextFields = extractUsedContextFields(
        templateDataArray,
        applicationConditions
      );
      const mainRequiredContextFields = extractUsedContextFields(
        mainTemplates.map((template) => template.getTemplateData()),
        mainTemplates.map((template) => template.getApplicationCondition())
      );
      const seasonRequiredContextFields = extractUsedContextFields(
        seasonTemplates.map((template) => template.getTemplateData()),
        seasonTemplates.map((template) => template.getApplicationCondition())
      );
      const needsSeasonImdbRatings =
        syncSeasons && seasonRequiredContextFields.has('imdbRating');
      const episodeTemplates = sortedTemplates.filter((template) =>
        layerDrawsOn(template, 'episode', config.layerOverrides)
      );
      const episodeRequiredContextFields = extractUsedContextFields(
        episodeTemplates.map((template) => template.getTemplateData()),
        episodeTemplates.map((template) => template.getApplicationCondition())
      );
      const needsEpisodeImdbRatings =
        syncEpisodes && episodeRequiredContextFields.has('imdbRating');
      const needsMainImdbRatings =
        mainRequiredContextFields.has('imdbRating') ||
        mainRequiredContextFields.has('isImdbTop250') ||
        mainRequiredContextFields.has('imdbTop250Rank');
      // Store per-library to avoid concurrent library processing overwriting each other's fields
      this.requiredContextFieldsByLibrary.set(libraryId, requiredContextFields);

      // Check which rating fields are needed by templates
      const needsImdbRatings =
        requiredContextFields.has('imdbRating') ||
        requiredContextFields.has('isImdbTop250') ||
        requiredContextFields.has('imdbTop250Rank');

      const needsRtRatings =
        requiredContextFields.has('rtCriticsScore') ||
        requiredContextFields.has('rtAudienceScore');

      logger.info('Applying overlays to library', {
        label: 'OverlayLibrary',
        libraryId,
        templateCount: sortedTemplates.length,
        templates: sortedTemplates.map((t) => t.name),
        requiredFields: Array.from(requiredContextFields),
        needsImdbRatings,
        needsRtRatings,
        syncTargets: fullSyncTargets,
      });

      const mainDrawsCountdown = drawsCountdown(
        'main',
        mainRequiredContextFields
      );
      // Skipped when nothing here draws a countdown
      const maintainerrResult: MaintainerrFetchResult =
        mainDrawsCountdown || seasonSubpass
          ? await fetchMaintainerr(libraryId)
          : { status: 'unavailable' };
      const maintainerrCollections =
        maintainerrResult.status === 'ok'
          ? maintainerrResult.collections
          : undefined;
      const skipMainOnOutage =
        maintainerrResult.status === 'unreachable' && mainDrawsCountdown;
      const seerrResult: SeerrJobResult = readsSeerrFields(
        mainRequiredContextFields
      )
        ? await fetchSeerr(libraryId)
        : { status: 'unavailable' };
      const seerrIndex =
        seerrResult.status === 'ok' ? seerrResult.index : undefined;
      const mainOutageMessage = skipMainOnOutage
        ? MAINTAINERR_OUTAGE_SKIP_MESSAGE
        : seerrResult.status === 'unreachable'
        ? SEERR_OUTAGE_SKIP_MESSAGE
        : undefined;

      // Get library items from Plex
      const plexApi = await getPlexApi();

      // Build collection membership map for condition evaluation
      // Only build if any enabled template uses a 'collection' condition field
      const { templatesReadContextField } = await import(
        '@server/utils/metadataHashing'
      );
      const collectionMembership = templatesReadContextField(
        sortedTemplates,
        'collection'
      )
        ? await this.buildCollectionMembershipMap(plexApi)
        : undefined;

      await this.refreshCollectionRanks(plexApi, sortedTemplates);

      // Fetch all items (handle pagination)
      let allItems: PlexLibraryItem[] = [];
      let offset = 0;
      const pageSize = 50;
      let hasMore = true;

      // Paginate through all library items
      while (hasMore) {
        const response = await plexApi.getLibraryContents(libraryId, {
          offset,
          size: pageSize,
        });

        allItems = allItems.concat(response.items);

        if (offset + pageSize >= response.totalSize) {
          hasMore = false;
        }

        offset += pageSize;
      }

      // Discover every selected artwork target before rendering starts. This
      // makes the full-sync total stable from the beginning instead of adding
      // seasons and episodes only after all show posters have completed.
      const mainItems =
        mainTemplates.length > 0
          ? allItems.filter(
              (item) => item.type !== 'episode' && item.type !== 'season'
            )
          : [];
      const [allSeasons, episodes] = await Promise.all([
        syncSeasons
          ? plexApi.getLibraryItemsByType(libraryId, 3)
          : Promise.resolve([] as PlexLibraryItem[]),
        syncEpisodes || needsSeasonImdbRatings
          ? plexApi.getLibraryItemsByType(libraryId, 4)
          : Promise.resolve([] as PlexLibraryItem[]),
      ]);
      const placeholderShowKeys = findPlaceholderShowKeys(allItems, allSeasons);
      const { kept: seasons, skipped: skippedSeasons } =
        await partitionPlaceholderSeasons(allSeasons, (showKey) =>
          placeholderShowKeys.has(showKey)
        );
      const skippedSeasonItems = buildOverlaySyncItems(
        skippedSeasons,
        'season'
      );
      let seasonItems = buildOverlaySyncItems(seasons, 'season');
      let fullSyncSeasonImdbRatings: Map<string, number> | undefined;
      const episodeItems = syncEpisodes
        ? buildOverlaySyncItems(episodes, 'episode')
        : [];
      let childItems = [...seasonItems, ...episodeItems];

      // Set the overall and target totals together so API consumers never see
      // a root-only total for a TV full sync.
      this.updateProgress(libraryId, (p) => {
        p.targetProgress.main.totalItems = mainItems.length;
        p.targetProgress.season.totalItems =
          seasonItems.length + skippedSeasonItems.length;
        p.targetProgress.episode.totalItems = episodeItems.length;
        p.totalItems =
          mainItems.length + childItems.length + skippedSeasonItems.length;
        for (const item of skippedSeasonItems) {
          this.recordProgressOutcome(
            p,
            item,
            'skipped',
            PLACEHOLDER_SEASON_SKIP_MESSAGE
          );
        }
      });

      if (skippedSeasonItems.length > 0) {
        logger.info('Skipped placeholder seasons without their own poster', {
          label: 'OverlayLibrary',
          libraryId,
          skipped: skippedSeasonItems.length,
        });
      }

      logger.info('Processing library items', {
        label: 'OverlayLibrary',
        libraryId,
        mainItems: mainItems.length,
        seasonItems: seasonItems.length,
        episodeItems: episodeItems.length,
        totalItems: mainItems.length + childItems.length,
      });

      const nothingToList =
        mainTemplates.length === 0 && !syncSeasons && !syncEpisodes;
      // With overrides, seasons can still need the subpass or cleanup below
      const seasonsNeedPass =
        nothingToList &&
        !!config.layerOverrides?.length &&
        (seasonCountdown || seasonTemplates.length === 0);

      // Handle empty library - mark completed immediately
      if (
        mainItems.length === 0 &&
        childItems.length === 0 &&
        !seasonsNeedPass
      ) {
        logger.info('Library has no selected artwork to process', {
          label: 'OverlayLibrary',
          libraryId,
          fullSyncTargets,
          syncSeasons,
          syncEpisodes,
        });
        // Deliberately no season cleanup here. This is a *data* read, and a Plex
        // hiccup that returns an empty listing is indistinguishable from a truly
        // empty library - restoring every tracked season poster off the back of
        // one would be a mass, unrecoverable write.
        return;
      }

      // ========================================================================
      // PHASE 1: Batch pre-fetch data for performance optimization
      // Only prefetch if templates actually use these fields
      // ========================================================================
      if (
        needsMainImdbRatings ||
        needsSeasonImdbRatings ||
        needsEpisodeImdbRatings
      ) {
        await this.prefetchImdbRatings([
          ...(needsMainImdbRatings ? mainItems : []),
          ...(needsSeasonImdbRatings || needsEpisodeImdbRatings
            ? episodes
            : []),
        ]);

        if (needsSeasonImdbRatings) {
          fullSyncSeasonImdbRatings = calculateSeasonImdbRatings(
            episodes,
            this.preloadedImdbRatings
          );
          seasonItems = buildOverlaySyncItems(
            seasons,
            'season',
            fullSyncSeasonImdbRatings
          );
          childItems = [...seasonItems, ...episodeItems];

          logger.info('Calculated full-sync season IMDb ratings', {
            label: 'OverlayLibrary',
            libraryId,
            seasons: seasons.length,
            ratedSeasons: fullSyncSeasonImdbRatings.size,
            episodes: episodes.length,
          });
        }
      } else {
        logger.info('Skipping IMDb prefetch - no templates use IMDb ratings', {
          label: 'OverlayLibrary',
          libraryId,
        });
      }

      // Check if any templates need release date info
      const needsReleaseDates = RELEASE_DATE_CONTEXT_FIELDS.some((field) =>
        requiredContextFields.has(field)
      );

      if (needsReleaseDates) {
        await this.prefetchTmdbReleaseDates(mainItems);
      } else {
        logger.info('Skipping TMDB prefetch - no templates use release dates', {
          label: 'OverlayLibrary',
          libraryId,
        });
      }

      // Batch-fetch full metadata for all applicable items in a single Plex call.
      // This replaces N sequential getMetadata() calls (~200ms each) with 1 bulk request.
      const overlayRatingKeys = mainItems.map((i) => i.ratingKey);
      const batchMetadata =
        overlayRatingKeys.length > 0
          ? await plexApi.getMetadataBatch(overlayRatingKeys)
          : new Map<string, PlexMetadata>();

      // Episode media scanning: aggregate episode-level resolution/HDR/DV to show posters
      if (config.enableEpisodeScanning && mediaType === 'show') {
        // Every show-poster template, not just this run's: quick sync renders
        // show posters from the cache this scan writes.
        const showPosterTemplates = sortedTemplates.filter(
          (template) =>
            layerDrawsOn(template, 'main', config.layerOverrides) ||
            layerDrawsOn(template, 'season', config.layerOverrides) ||
            // Off for shows, its season countdown still needs the details
            (layerOverrideState(template.id, 'main', config.layerOverrides) ===
              'off' &&
              drawsSeasonCountdown(template, config))
        );
        await this.runEpisodeScan(
          plexApi,
          libraryId,
          requiredContextFields,
          extractUsedContextFields(
            showPosterTemplates.map((template) => template.getTemplateData()),
            showPosterTemplates.map((template) =>
              template.getApplicationCondition()
            )
          ),
          !!config.qualityMonitoredSeasonsOnly
        );
      }

      // Process each item (concurrency-limited)
      const rawConcurrency = Number(getSettings().overlays?.overlayConcurrency);
      const concurrency =
        Number.isFinite(rawConcurrency) && rawConcurrency >= 1
          ? Math.min(10, Math.floor(rawConcurrency))
          : 1;
      let cancelled = false;

      const processItem = async (item: PlexLibraryItem) => {
        this.updateProgress(libraryId, (p) => {
          p.currentTitle = item.title || '';
          p.currentTarget = 'main';
        });

        if (mainOutageMessage) {
          this.updateProgress(libraryId, (p) => {
            this.recordProgressOutcome(
              p,
              { ratingKey: item.ratingKey, title: item.title, target: 'main' },
              'skipped',
              mainOutageMessage
            );
          });
          return;
        }

        try {
          const fullMetadata =
            batchMetadata.get(item.ratingKey) ??
            (await plexApi.getMetadata(item.ratingKey));

          const itemWithFullMetadata = {
            ...item,
            Media: fullMetadata.Media,
            Label: fullMetadata.Label,
          };

          const result = await this.applyOverlaysToItem(
            plexApi,
            itemWithFullMetadata,
            mainTemplates,
            mediaType,
            libraryId,
            config.libraryName,
            maintainerrCollections,
            seasonFallbackFor(config),
            undefined,
            undefined,
            undefined,
            undefined,
            false,
            collectionMembership,
            !!config.enableEpisodeScanning &&
              !!config.qualityMonitoredSeasonsOnly,
            undefined,
            undefined,
            seerrIndex
          );

          this.updateProgress(libraryId, (p) => {
            this.recordProgressOutcome(
              p,
              {
                ratingKey: item.ratingKey,
                title: item.title,
                filePath: fullMetadata.Media?.[0]?.Part?.[0]?.file,
                target: 'main',
              },
              result.skipped ? 'skipped' : 'success'
            );
          });
        } catch (error) {
          this.updateProgress(libraryId, (p) => {
            this.recordProgressOutcome(
              p,
              {
                ratingKey: item.ratingKey,
                title: item.title,
                filePath: item.Media?.[0]?.Part?.[0]?.file,
                target: 'main',
              },
              'error',
              error instanceof Error ? error.message : String(error)
            );
          });

          logger.error('Failed to apply overlays to item', {
            label: 'OverlayLibrary',
            itemTitle: item.title,
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error ? error.stack : undefined,
            errorDetails: error,
          });
        }
      };

      const active: Promise<void>[] = [];
      try {
        for (const item of mainItems) {
          if (checkCancelled?.()) {
            cancelled = true;
            break;
          }
          const p = processItem(item).finally(() => {
            active.splice(active.indexOf(p), 1);
          });
          active.push(p);
          if (active.length >= concurrency) {
            await Promise.race(active);
          }
        }
      } finally {
        await Promise.allSettled(active);
      }

      if (cancelled) {
        const progress = this.runningLibraries.get(libraryId);
        if (progress) {
          progress.state = 'cancelling';
        }
        logger.info('Overlay application cancelled during library processing', {
          label: 'OverlayLibrary',
          libraryId,
          processedItems: progress?.currentItem || 0,
          totalItems: mainItems.length + childItems.length,
        });
        if (progress) {
          progress.state = 'cancelled';
          progress.completedAt = Date.now();
        }
        return;
      }

      if (mediaType === 'show') {
        if (childItems.length > 0 && !checkCancelled?.()) {
          const completedChildItems = new Set<string>();
          const childItemKey = (item: OverlayItemInput) =>
            `${item.target || 'main'}:${item.ratingKey}`;
          const childBatchOptions: OverlayBatchOptions = {
            checkCancelled,
            skipRankRefresh: true,
            fetchMaintainerr,
            fetchSeerr,
            placeholderShowKeys,
            onItemStart: (item) => {
              this.updateProgress(libraryId, (p) => {
                p.currentTarget = item.target || 'main';
                p.currentTitle =
                  item.title || `${item.target || 'main'} ${item.ratingKey}`;
              });
            },
            onItemComplete: (outcome, item, message) => {
              completedChildItems.add(childItemKey(item));
              this.updateProgress(libraryId, (p) => {
                const target = item.target || 'main';
                p.currentTarget = target;
                p.currentTitle = item.title || `${target} ${item.ratingKey}`;
                this.recordProgressOutcome(p, item, outcome, message);
              });
            },
          };

          for (
            let offset = 0;
            offset < childItems.length && !checkCancelled?.();
            offset += OverlayLibraryService.CHILD_OVERLAY_BATCH_SIZE
          ) {
            const childBatch = childItems.slice(
              offset,
              offset + OverlayLibraryService.CHILD_OVERLAY_BATCH_SIZE
            );
            const target = childBatch[0]?.target || 'main';

            this.updateProgress(libraryId, (p) => {
              p.currentTarget = target;
              p.currentTitle = `Preparing ${target} metadata (${offset + 1}-${
                offset + childBatch.length
              } of ${childItems.length})`;
            });

            logger.info('Processing child overlay batch', {
              label: 'OverlayLibrary',
              libraryId,
              target,
              batchStart: offset + 1,
              batchSize: childBatch.length,
              totalChildItems: childItems.length,
            });

            try {
              await this.applyOverlaysToCollectionItems(
                childBatch,
                libraryId,
                childBatchOptions
              );
            } catch (error) {
              const message =
                error instanceof Error ? error.message : String(error);
              for (const item of childBatch) {
                if (completedChildItems.has(childItemKey(item))) continue;
                completedChildItems.add(childItemKey(item));
                this.updateProgress(libraryId, (p) => {
                  this.recordProgressOutcome(p, item, 'error', message);
                });
              }
              throw error;
            }
          }
        }

        if (checkCancelled?.()) {
          const progress = this.runningLibraries.get(libraryId);
          if (progress) {
            progress.state = 'cancelled';
            progress.completedAt = Date.now();
          }
          return;
        }
      }

      // Seasons never appear in the library listing above; Maintainerr nominates
      // them by ratingKey. Opt-in, show libraries only.
      if (mediaType === 'show' && seasonSubpass) {
        const seasonResult = await this.applyMaintainerrSeasonOverlays(
          plexApi,
          libraryId,
          config,
          sortedTemplates,
          maintainerrResult,
          fullSyncSeasonImdbRatings,
          checkCancelled,
          collectionMembership,
          fetchSeerr
        );

        // Cancellation is checked BEFORE resolutionComplete: a run can resolve
        // every candidate key and still be cancelled before it processed each
        // active season, which leaves the active set accurate but the run
        // incomplete. Cleaning up from there is a write we never asked for.
        if (seasonResult.cancelled) {
          return; // Cancellation state already recorded by the subpass
        }

        // Quick sync draws these without a countdown, so nothing here redraws them
        const keepQuickSeasonPosters =
          seasonsNeedPass &&
          normalizeOverlaySyncTargets(
            config.quickSyncTargets,
            mediaType
          ).includes('season') &&
          seasonTemplates.some(drawsWithoutCountdown);
        const countdownTurnedOff =
          !seasonCountdown &&
          templates.some(
            (template) =>
              isOffForSeasons(template, config) && readsCountdown(template)
          );

        if (keepQuickSeasonPosters) {
          logger.info(
            'Skipping departed season restore - only quick sync draws the season layers',
            { label: 'MaintainerrSeasonOverlay', libraryId }
          );
        } else if (
          !shouldRestoreDepartedSeasonOverlays(syncSeasons, {
            enabled: true,
            resolutionComplete: seasonResult.resolutionComplete,
          })
        ) {
          if (syncSeasons) {
            // The normal season pass already removed departed countdown layers
            // and the Maintainerr pass re-composed only active countdowns.
            logger.info(
              'Skipping departed season restore - full season sync owns the poster',
              {
                label: 'MaintainerrSeasonOverlay',
                libraryId,
              }
            );
          } else {
            logger.info(
              'Skipping season overlay cleanup - season resolution was incomplete',
              {
                label: 'MaintainerrSeasonOverlay',
                libraryId,
                activeSeasons: seasonResult.activeSeasonKeys.size,
              }
            );
          }
        } else {
          await this.cleanupDepartedSeasonOverlays(
            getPlexApi,
            libraryId,
            // Leaving seasons still carry a countdown that was turned Off
            countdownTurnedOff ? new Set() : seasonResult.activeSeasonKeys,
            checkCancelled
          );
        }
      } else {
        // The toggle is off (or this is not a show library, or an override left
        // the subpass nothing to draw), which is a deterministic statement of
        // intent. Full season sync now owns these rows, so its result must be
        // retained rather than restored to the base.
        if (
          shouldRestoreDepartedSeasonOverlays(syncSeasons, { enabled: false })
        ) {
          await this.cleanupDepartedSeasonOverlays(
            getPlexApi,
            libraryId,
            new Set(),
            checkCancelled
          );
        }
      }

      // Get final counts from progress
      const finalProgress = this.runningLibraries.get(libraryId);
      logger.info('Completed overlay application for library', {
        label: 'OverlayLibrary',
        libraryId,
        successCount: finalProgress?.successCount || 0,
        errorCount: finalProgress?.errorCount || 0,
        skippedCount: finalProgress?.skippedCount || 0,
        filteredCount: finalProgress?.filteredCount || 0,
      });
    } catch (error) {
      logger.error('Failed to apply overlays to library', {
        label: 'OverlayLibrary',
        libraryId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    // Note: runningLibraries cleanup is handled by the caller (applyOverlaysToLibrary)
  }

  /**
   * Apply the root poster plus the season/episode artwork named by a
   * Posterizarr Sonarr callback. Child rating keys are resolved from Plex here
   * so the callback cannot nominate an unrelated library item.
   */
  async applyPosterizarrTriggeredOverlays(
    input: {
      ratingKey: string;
      mediaType?: 'movie' | 'show';
      seasonNumber?: number;
      episodeNumber?: number;
    },
    libraryId: string
  ): Promise<void> {
    const config = await getRepository(OverlayLibraryConfig).findOne({
      where: { libraryId },
    });
    if (!config?.enabledOverlays.some((overlay) => overlay.enabled)) {
      logger.debug(
        'Skipping Posterizarr overlays: no enabled library overlays',
        {
          label: 'Posterizarr Trigger',
          libraryId,
        }
      );
      return;
    }

    // Item callbacks share the quick-sync opt-in, not the full-library scope.
    const mediaType = getOverlayLibraryType(libraryId, config.mediaType);
    const targets = normalizeOverlaySyncTargets(
      config.quickSyncTargets,
      mediaType
    );
    if (targets.length === 0) {
      logger.debug('Skipping Posterizarr overlays: Quick sync scope is empty', {
        label: 'Posterizarr Trigger',
        libraryId,
      });
      return;
    }

    const items: OverlayItemInput[] = targets.includes('main')
      ? [{ ratingKey: input.ratingKey, target: 'main' }]
      : [];
    const syncSeasons = targets.includes('season');
    const syncEpisodes = targets.includes('episode');

    if (
      mediaType === 'show' &&
      input.seasonNumber !== undefined &&
      (syncSeasons || (syncEpisodes && input.episodeNumber !== undefined))
    ) {
      const { getAdminUser } = await import(
        '@server/lib/collections/core/CollectionUtilities'
      );
      const admin = await getAdminUser();
      if (!admin) throw new Error('No admin user found');

      const plexApi = new PlexAPI({ plexToken: admin.plexToken });
      const seasons = await plexApi.getChildrenMetadata(input.ratingKey);
      const season = seasons.find(
        (candidate) =>
          candidate.type === 'season' && candidate.index === input.seasonNumber
      );

      if (!season) {
        logger.warn('Posterizarr trigger season was not found in Plex', {
          label: 'Posterizarr Trigger',
          ratingKey: input.ratingKey,
          seasonNumber: input.seasonNumber,
        });
      } else {
        const skipSeason =
          syncSeasons &&
          (
            await partitionPlaceholderSeasons(
              [season as unknown as PlexLibraryItem],
              plexPlaceholderShowResolver(plexApi)
            )
          ).skipped.length > 0;
        if (skipSeason) {
          logger.debug('Skipping placeholder season without its own poster', {
            label: 'Posterizarr Trigger',
            ratingKey: season.ratingKey,
          });
        }
        if (syncSeasons && !skipSeason) {
          items.push({
            ratingKey: season.ratingKey,
            target: 'season',
            contextFallbackRatingKey: input.ratingKey,
            contextOverrides: { seasonNumber: input.seasonNumber },
          });
        }

        if (syncEpisodes && input.episodeNumber !== undefined) {
          const episodes = await plexApi.getChildrenMetadata(season.ratingKey);
          const episode = episodes.find(
            (candidate) =>
              candidate.type === 'episode' &&
              candidate.index === input.episodeNumber
          );

          if (!episode) {
            logger.warn('Posterizarr trigger episode was not found in Plex', {
              label: 'Posterizarr Trigger',
              ratingKey: input.ratingKey,
              seasonNumber: input.seasonNumber,
              episodeNumber: input.episodeNumber,
            });
          } else {
            items.push({
              ratingKey: episode.ratingKey,
              target: 'episode',
              contextFallbackRatingKey: input.ratingKey,
              contextOverrides: {
                seasonNumber: input.seasonNumber,
                episodeNumber: input.episodeNumber,
              },
            });
          }
        }
      }
    }

    if (items.length === 0) {
      logger.debug(
        'Skipping Posterizarr overlays: no items match Quick sync scope',
        {
          label: 'Posterizarr Trigger',
          libraryId,
          ratingKey: input.ratingKey,
          targets,
        }
      );
      return;
    }
    await this.applyOverlaysToCollectionItems(items, libraryId);
  }

  /**
   * Apply overlays to specific collection items only
   * Used by "Apply overlays during sync" feature
   *
   * @param items - Either an array of rating keys (string[]) or items with context overrides (OverlayItemInput[])
   * @param libraryId - The Plex library ID
   */
  async applyOverlaysToCollectionItems(
    items: string[] | OverlayItemInput[],
    libraryId: string,
    options: OverlayBatchOptions = {}
  ): Promise<void> {
    this.activeStandaloneBatches++;
    try {
      // Initialize caches at start of job (creates if needed, doesn't clear existing)
      this.initializeCachesIfNeeded();

      // Normalize input to OverlayItemInput[]
      let normalizedItems: OverlayItemInput[] = items.map((item) =>
        typeof item === 'string' ? { ratingKey: item } : item
      );
      const reportOutcome = (
        outcome: OverlayItemOutcome,
        item: OverlayItemInput,
        message?: string,
        transient?: boolean
      ) => options.onItemComplete?.(outcome, item, message, transient);

      logger.info('Applying overlays to collection items', {
        label: 'OverlayLibrary',
        itemCount: normalizedItems.length,
        libraryId,
      });

      // Get library configuration for templates
      const configRepository = getRepository(OverlayLibraryConfig);
      const config = await configRepository.findOne({
        where: { libraryId },
      });

      // Early return if no overlays configured (same logic as applyOverlaysToLibrary)
      if (!config || config.enabledOverlays.length === 0) {
        logger.info(
          'No overlays enabled for library, skipping overlay application',
          {
            label: 'OverlayLibrary',
            libraryId,
          }
        );
        for (const item of normalizedItems) {
          reportOutcome(
            'filtered',
            item,
            'No overlays are configured for this library'
          );
        }
        return;
      }

      // Get enabled overlay templates
      const templateRepository = getRepository(OverlayTemplate);
      const enabledTemplateIds = config.enabledOverlays
        .filter((o) => o.enabled)
        .map((o) => o.templateId);

      const templates = await templateRepository.findByIds(enabledTemplateIds);

      if (templates.length === 0) {
        logger.info(
          'No templates found for library, skipping overlay application',
          {
            label: 'OverlayLibrary',
            libraryId,
          }
        );
        for (const item of normalizedItems) {
          reportOutcome(
            'error',
            item,
            'Enabled overlay templates could not be loaded'
          );
        }
        return;
      }

      const drawable = drawableTemplates(templates, config);

      // Sort templates by layer order
      const sortedTemplates = drawable.sort((a, b) => {
        const orderA =
          config.enabledOverlays.find((o) => o.templateId === a.id)
            ?.layerOrder || 0;
        const orderB =
          config.enabledOverlays.find((o) => o.templateId === b.id)
            ?.layerOrder || 0;
        return orderA - orderB;
      });

      // Get admin user for Plex API
      const { getAdminUser } = await import(
        '@server/lib/collections/core/CollectionUtilities'
      );
      const admin = await getAdminUser();

      if (!admin) {
        throw new Error('No admin user found');
      }

      const plexApi = new PlexAPI({ plexToken: admin.plexToken });
      const knownPlaceholderShows = options.placeholderShowKeys;
      const isPlaceholderShow = knownPlaceholderShows
        ? (showKey: string) => knownPlaceholderShows.has(showKey)
        : plexPlaceholderShowResolver(plexApi);

      // Build collection membership map if any template uses collection conditions
      const { templatesReadContextField } = await import(
        '@server/utils/metadataHashing'
      );
      const collectionMembership = templatesReadContextField(
        sortedTemplates,
        'collection'
      )
        ? await this.buildCollectionMembershipMap(plexApi)
        : undefined;

      if (!options.skipRankRefresh) {
        await this.refreshCollectionRanks(plexApi, sortedTemplates);
      }

      const mediaType = getOverlayLibraryType(libraryId, config.mediaType);

      // Batch-fetch metadata for all items in a single Plex call
      const itemRatingKeys = [
        ...new Set(
          normalizedItems.flatMap((item) => [
            item.ratingKey,
            ...(item.contextFallbackRatingKey
              ? [item.contextFallbackRatingKey]
              : []),
          ])
        ),
      ];
      const batchMeta = await plexApi.getMetadataBatch(itemRatingKeys);

      // A one-item manual request must still infer season/episode artwork when
      // Plex resets the batch connection. The normal loop already has an
      // individual fallback, but that happens after target selection.
      const soleUnresolvedItem =
        normalizedItems.length === 1 &&
        !normalizedItems[0].target &&
        !batchMeta.has(normalizedItems[0].ratingKey)
          ? normalizedItems[0]
          : undefined;
      if (soleUnresolvedItem) {
        try {
          const metadata = await plexApi.getMetadata(
            soleUnresolvedItem.ratingKey
          );
          batchMeta.set(soleUnresolvedItem.ratingKey, metadata);
        } catch {
          // The processing loop reports the authoritative item-level error.
        }
      }

      // A rating key selected manually does not carry an artwork target. Infer
      // it from Plex so this endpoint works for root posters, seasons, and
      // episode title cards. Preserve explicit webhook/full-sync overrides.
      normalizedItems = normalizedItems.map((overlayItem) => {
        if (overlayItem.target) return overlayItem;
        const metadata = batchMeta.get(overlayItem.ratingKey);
        if (!metadata) return overlayItem;

        const inferred = buildSpecificOverlayItem(
          metadata as unknown as PlexLibraryItem
        );
        return {
          ...inferred,
          ...overlayItem,
          title: overlayItem.title ?? inferred.title,
          target: inferred.target,
          contextFallbackRatingKey:
            overlayItem.contextFallbackRatingKey ??
            inferred.contextFallbackRatingKey,
          contextOverrides: {
            ...inferred.contextOverrides,
            ...overlayItem.contextOverrides,
          },
        };
      });

      // Child items inherit show-level context. Fetch an inferred parent that
      // was not present in the first batch before context construction begins.
      const missingFallbackKeys = [
        ...new Set(
          normalizedItems
            .map((item) => item.contextFallbackRatingKey)
            .filter(
              (key): key is string =>
                typeof key === 'string' && !batchMeta.has(key)
            )
        ),
      ];
      if (missingFallbackKeys.length > 0) {
        const fallbackMetadata = await plexApi.getMetadataBatch(
          missingFallbackKeys
        );
        for (const [ratingKey, metadata] of fallbackMetadata) {
          batchMeta.set(ratingKey, metadata);
        }
      }

      // Convert batch metadata to PlexLibraryItem[] for prefetch
      const plexItems: PlexLibraryItem[] = [];
      for (const meta of batchMeta.values()) {
        if (meta) {
          plexItems.push({
            ratingKey: meta.ratingKey,
            parentRatingKey: meta.parentRatingKey,
            grandparentRatingKey: meta.grandparentRatingKey,
            title: meta.title,
            year: (meta as { year?: number }).year,
            type: meta.type,
            guid: meta.guid || '',
            // Child TMDB GUIDs are in the season/episode namespace. IMDb GUIDs
            // remain useful for episode-specific ratings.
            Guid:
              meta.type === 'episode'
                ? meta.Guid?.filter((guid) => guid.id?.startsWith('imdb://'))
                : meta.type === 'season'
                ? undefined
                : meta.Guid,
            Media: meta.Media,
            Label: meta.Label,
            parentIndex: meta.parentIndex,
            index: meta.index,
            userRating: meta.userRating,
            addedAt: meta.addedAt || 0,
            updatedAt: meta.updatedAt || 0,
            editionTitle: (meta as { editionTitle?: string }).editionTitle,
          } as PlexLibraryItem);
        }
      }

      // Prefetch IMDb ratings and TMDB release dates for collection items
      // (mirrors the library-level prefetch in applyOverlaysToLibrary)
      const batchTargets = new Set<OverlayArtworkTarget>(
        normalizedItems.map((item) => item.target || 'main')
      );
      const batchTemplates = sortedTemplates.filter((template) =>
        Array.from(batchTargets).some((target) =>
          layerDrawsOn(template, target, config.layerOverrides)
        )
      );
      const templateDataArray = batchTemplates.map((t) => t.getTemplateData());
      const applicationConditions = batchTemplates.map((t) =>
        t.getApplicationCondition()
      );
      const requiredContextFields = extractUsedContextFields(
        templateDataArray,
        applicationConditions
      );
      const childTemplates = batchTemplates.filter((template) =>
        normalizedItems.some(
          (item) =>
            (item.target === 'season' || item.target === 'episode') &&
            layerDrawsOn(template, item.target, config.layerOverrides)
        )
      );
      const childRequiredContextFields = extractUsedContextFields(
        childTemplates.map((template) => template.getTemplateData()),
        childTemplates.map((template) => template.getApplicationCondition())
      );
      const episodeImdbTemplateIds = new Set(
        batchTemplates
          .filter(
            (template) =>
              layerDrawsOn(template, 'episode', config.layerOverrides) &&
              extractUsedContextFields(
                [template.getTemplateData()],
                [template.getApplicationCondition()]
              ).has('imdbRating')
          )
          .map((template) => template.id)
      );
      // The season subpass draws countdowns over the season posters this batch renders
      const seasonSubpass =
        !!config.enableMaintainerrSeasonOverlays &&
        readsMaintainerrFields(
          await this.templateFields(
            sortedTemplates.filter((t) => !isOffForSeasons(t, config))
          )
        );
      const fetchMaintainerr =
        options.fetchMaintainerr ?? this.sharedMaintainerrFetch();
      const fetchSeerr = options.fetchSeerr ?? this.sharedSeerrFetch();
      const previousRequiredContextFields =
        this.requiredContextFieldsByLibrary.get(libraryId);
      this.requiredContextFieldsByLibrary.set(libraryId, requiredContextFields);

      try {
        let tmdbChildRatingFailures = new Set<string>();
        if (usesTmdbRatingFields(childRequiredContextFields)) {
          const tmdbRatings = await this.fetchTmdbChildRatingContexts(
            plexApi,
            normalizedItems,
            batchMeta
          );
          tmdbChildRatingFailures = tmdbRatings.failedRatingKeys;
          normalizedItems = normalizedItems.map((item) => {
            const tmdbContext = tmdbRatings.contexts.get(item.ratingKey);
            return tmdbContext
              ? {
                  ...item,
                  contextOverrides: {
                    ...item.contextOverrides,
                    ...tmdbContext,
                  },
                }
              : item;
          });
        }

        const unresolvedSeasonRatingKeys = normalizedItems
          .filter(
            (item) =>
              (item.target || 'main') === 'season' &&
              requiredContextFields.has('imdbRating') &&
              !Object.prototype.hasOwnProperty.call(
                item.contextOverrides ?? {},
                'imdbRating'
              )
          )
          .map((item) => item.ratingKey);

        if (unresolvedSeasonRatingKeys.length > 0) {
          const seasonImdbRatings = await this.fetchSeasonImdbRatings(
            plexApi,
            unresolvedSeasonRatingKeys
          );
          const unresolvedKeys = new Set(unresolvedSeasonRatingKeys);
          normalizedItems = normalizedItems.map((item) =>
            unresolvedKeys.has(item.ratingKey)
              ? {
                  ...item,
                  contextOverrides: {
                    ...item.contextOverrides,
                    // Explicit undefined prevents the parent show's rating from
                    // leaking into a season with no rated episodes.
                    imdbRating: seasonImdbRatings.get(item.ratingKey),
                  },
                }
              : item
          );
        }

        const needsImdbRatings =
          requiredContextFields.has('imdbRating') ||
          requiredContextFields.has('isImdbTop250') ||
          requiredContextFields.has('imdbTop250Rank');

        const needsReleaseDates = RELEASE_DATE_CONTEXT_FIELDS.some((field) =>
          requiredContextFields.has(field)
        );

        if (needsImdbRatings && plexItems.length > 0) {
          await this.prefetchImdbRatings(plexItems);
        }
        if (needsReleaseDates && plexItems.length > 0) {
          await this.prefetchTmdbReleaseDates(plexItems);
        }

        const fallbackContexts = new Map<
          string,
          Partial<OverlayRenderContext>
        >();
        const sonarrFailedShows = new Set<string>();
        for (const fallbackRatingKey of new Set(
          normalizedItems
            .map((item) => item.contextFallbackRatingKey)
            .filter((key): key is string => Boolean(key))
        )) {
          const fallbackMetadata = batchMeta.get(fallbackRatingKey);
          if (!fallbackMetadata) continue;
          const sonarrContext = await inheritedSonarrContext(
            fallbackMetadata.Guid,
            childRequiredContextFields,
            this.sonarrSeriesCache
          );
          if (!sonarrContext) sonarrFailedShows.add(fallbackRatingKey);

          const fallbackItem = {
            ...fallbackMetadata,
            ratingKey: fallbackMetadata.ratingKey,
            title: fallbackMetadata.title,
            year: (fallbackMetadata as { year?: number }).year,
            type: fallbackMetadata.type,
            guid: fallbackMetadata.guid || '',
            Guid: fallbackMetadata.Guid,
            Media: fallbackMetadata.Media,
            Label: fallbackMetadata.Label,
            userRating: fallbackMetadata.userRating,
            addedAt: fallbackMetadata.addedAt || 0,
            updatedAt: fallbackMetadata.updatedAt || 0,
          } as PlexLibraryItem;
          const fallbackResult = await buildRenderContext(
            fallbackItem,
            fallbackItem.type === 'movie' ? 'movie' : 'show',
            false,
            undefined,
            this.preloadedImdbRatings,
            requiredContextFields,
            seasonFallbackFor(config)
          );
          fallbackContexts.set(fallbackRatingKey, {
            ...(fallbackResult.criticalApiFailed ? {} : fallbackResult.context),
            ...sonarrContext,
          });
        }

        // Load episode-derived quality data (resolution/HDR/DV) for show
        // libraries from the persisted episode-media cache so background and
        // collection syncs keep quality badges. runEpisodeScan is the
        // authoritative writer; here we only read it (memoised per library, no
        // Plex calls). See getAggregatedMediaFromCache for the trade-offs.
        const aggregatedMedia =
          config.enableEpisodeScanning && mediaType === 'show'
            ? this.aggregatedMediaByLibrary.get(libraryId) ??
              (await this.getAggregatedMediaFromCache(
                libraryId,
                !!config.qualityMonitoredSeasonsOnly
              ))
            : undefined;

        // Process each item
        let successCount = 0;
        let errorCount = 0;
        let maintainerrOutageSkips = 0;

        for (const overlayItem of normalizedItems) {
          if (options.checkCancelled?.()) break;
          options.onItemStart?.(overlayItem);
          let outcomeItem = overlayItem;

          const {
            ratingKey,
            target = 'main',
            contextFallbackRatingKey,
            contextOverrides,
          } = overlayItem;
          try {
            if (tmdbChildRatingFailures.has(ratingKey)) {
              errorCount++;
              reportOutcome(
                'error',
                outcomeItem,
                'TMDB season rating lookup failed; artwork was left unchanged',
                true
              );
              continue;
            }

            // Use batch-prefetched metadata, falling back to individual fetch on miss
            let itemMetadata = batchMeta.get(ratingKey);
            if (!itemMetadata) {
              const safe = await plexApi.getMetadataSafe(ratingKey);
              if (safe.status === 'error') {
                throw new TransientOverlayError('Plex metadata lookup failed');
              }
              itemMetadata = safe.status === 'ok' ? safe.meta : undefined;
            }

            if (itemMetadata) {
              outcomeItem = {
                ...overlayItem,
                filePath:
                  overlayItem.filePath ??
                  itemMetadata.Media?.[0]?.Part?.[0]?.file,
              };
              const expectedType = target === 'main' ? mediaType : target;
              if (itemMetadata.type !== expectedType) {
                logger.warn('Skipping overlay item with mismatched target', {
                  label: 'OverlayLibrary',
                  ratingKey,
                  target,
                  itemType: itemMetadata.type,
                });
                reportOutcome(
                  'filtered',
                  outcomeItem,
                  `Expected ${expectedType} metadata but Plex returned ${itemMetadata.type}`
                );
                continue;
              }

              if (
                target === 'season' &&
                (
                  await partitionPlaceholderSeasons(
                    [itemMetadata],
                    isPlaceholderShow
                  )
                ).skipped.length > 0
              ) {
                logger.info(
                  'Skipped placeholder seasons without their own poster',
                  {
                    label: 'OverlayLibrary',
                    libraryId,
                    ratingKey: outcomeItem.ratingKey,
                    skipped: 1,
                  }
                );
                reportOutcome(
                  'skipped',
                  outcomeItem,
                  PLACEHOLDER_SEASON_SKIP_MESSAGE
                );
                continue;
              }

              const itemTemplates = sortedTemplates.filter((template) =>
                layerDrawsOn(template, target, config.layerOverrides)
              );
              if (itemTemplates.length === 0) {
                reportOutcome(
                  'filtered',
                  outcomeItem,
                  `No enabled overlay template targets ${target} artwork`
                );
                continue;
              }

              // Convert to PlexLibraryItem format (cast to satisfy type requirements)
              const item = {
                ...itemMetadata,
                ratingKey: itemMetadata.ratingKey,
                parentRatingKey: itemMetadata.parentRatingKey,
                grandparentRatingKey: itemMetadata.grandparentRatingKey,
                title: itemMetadata.title,
                year: (itemMetadata as { year?: number }).year,
                type: itemMetadata.type,
                guid: itemMetadata.guid || '',
                Guid:
                  itemMetadata.type === 'episode'
                    ? itemMetadata.Guid?.filter((guid) =>
                        guid.id?.startsWith('imdb://')
                      )
                    : itemMetadata.type === 'season'
                    ? undefined
                    : itemMetadata.Guid,
                Media: itemMetadata.Media,
                Label: itemMetadata.Label,
                parentIndex: itemMetadata.parentIndex,
                index: itemMetadata.index,
                userRating: itemMetadata.userRating,
                addedAt: itemMetadata.addedAt || 0,
                updatedAt: itemMetadata.updatedAt || 0,
                editionTitle: (itemMetadata as { editionTitle?: string })
                  .editionTitle,
              } as PlexLibraryItem;

              const inheritedContext = contextFallbackRatingKey
                ? fallbackContexts.get(contextFallbackRatingKey)
                : undefined;
              const episodeRating =
                target === 'episode' && episodeImdbTemplateIds.size > 0
                  ? getEpisodeRatingEligibility(
                      item.Guid,
                      this.preloadedImdbRatings
                    )
                  : undefined;
              const missingEpisodeImdbRating =
                target === 'episode' &&
                episodeImdbTemplateIds.size > 0 &&
                !episodeRating?.eligible;
              const templatesToApply = missingEpisodeImdbRating
                ? itemTemplates.filter(
                    (template) => !episodeImdbTemplateIds.has(template.id)
                  )
                : itemTemplates;
              const restoreMissingEpisodeRating =
                missingEpisodeImdbRating && templatesToApply.length === 0;

              const posterDrawsCountdown = drawsCountdown(
                target,
                await this.templateFields(templatesToApply),
                seasonSubpass
              );
              const maintainerrResult = posterDrawsCountdown
                ? await fetchMaintainerr(libraryId)
                : undefined;
              // Decided from the target's whole set: IMDb filtering must not hide a Seerr dependency
              const seerrResult = readsSeerrFields(
                await this.templateFields(itemTemplates)
              )
                ? await fetchSeerr(libraryId)
                : undefined;
              if (maintainerrResult?.status === 'unreachable') {
                logger.debug(
                  'Skipping overlay application - Maintainerr unreachable',
                  { label: 'OverlayLibrary', ratingKey, target }
                );
                maintainerrOutageSkips++;
                reportOutcome(
                  'skipped',
                  outcomeItem,
                  MAINTAINERR_OUTAGE_SKIP_MESSAGE,
                  true
                );
                continue;
              }
              if (seerrResult?.status === 'unreachable') {
                logger.debug(
                  'Skipping overlay application - Seerr unreachable',
                  { label: 'OverlayLibrary', ratingKey, target }
                );
                reportOutcome(
                  'skipped',
                  outcomeItem,
                  SEERR_OUTAGE_SKIP_MESSAGE,
                  true
                );
                continue;
              }
              if (
                sonarrFailedShows.has(contextFallbackRatingKey ?? '') &&
                usesSeriesSonarrFields(
                  await this.templateFields(templatesToApply)
                )
              ) {
                logger.debug(
                  'Skipping overlay application - Sonarr lookup for the show failed',
                  { label: 'OverlayLibrary', ratingKey, target }
                );
                reportOutcome(
                  'skipped',
                  outcomeItem,
                  SONARR_LOOKUP_SKIP_MESSAGE,
                  true
                );
                continue;
              }
              const seerrIndex =
                seerrResult?.status === 'ok' ? seerrResult.index : undefined;
              let seerrChildFields: SeerrFields | undefined;
              if (seerrIndex && (target === 'season' || target === 'episode')) {
                const seasonNumber =
                  typeof contextOverrides?.seasonNumber === 'number'
                    ? contextOverrides.seasonNumber
                    : target === 'season'
                    ? itemMetadata.index
                    : itemMetadata.parentIndex;
                const showKey =
                  contextFallbackRatingKey ??
                  (target === 'season'
                    ? itemMetadata.parentRatingKey
                    : itemMetadata.grandparentRatingKey);
                const show = showKey
                  ? this.showTmdbIdFrom(batchMeta, showKey)
                  : undefined;
                if (!show || seasonNumber == null) {
                  reportOutcome(
                    'skipped',
                    outcomeItem,
                    SEERR_SHOW_SKIP_MESSAGE,
                    true
                  );
                  continue;
                }
                seerrChildFields = seerrFieldsForItem(seerrIndex, show.tmdbId, {
                  mediaType: 'tv',
                  seasonNumber,
                });
              }
              const contextFallbacks =
                target === 'episode'
                  ? {
                      ...inheritedContext,
                      // Never let the parent show's score qualify an episode.
                      // A numeric episode score is the only value allowed back.
                      imdbRating: episodeRating?.rating,
                    }
                  : inheritedContext;

              if (missingEpisodeImdbRating) {
                // Prevent buildRenderContext from attempting an individual
                // lookup and tripping its critical-failure guard. Batch miss,
                // null, and missing GUID remove only IMDb-dependent templates;
                // TMDB and technical episode overlays remain eligible.
                item.Guid = undefined;
                logger.debug(
                  'Episode has no usable IMDb rating; skipping IMDb templates',
                  {
                    label: 'OverlayLibrary',
                    ratingKey,
                    imdbId: episodeRating?.imdbId,
                  }
                );
              }

              const result = await this.applyOverlaysToItem(
                plexApi,
                item,
                templatesToApply,
                mediaType,
                libraryId,
                config.libraryName,
                // Season posters get theirs from the subpass
                target !== 'season' && maintainerrResult?.status === 'ok'
                  ? maintainerrResult.collections
                  : undefined,
                seasonFallbackFor(config),
                seerrChildFields
                  ? { ...contextOverrides, ...seerrChildFields }
                  : contextOverrides,
                aggregatedMedia,
                undefined,
                contextFallbacks,
                restoreMissingEpisodeRating,
                collectionMembership,
                !!config.enableEpisodeScanning &&
                  !!config.qualityMonitoredSeasonsOnly,
                options.placeholderShowKeys,
                batchMeta.has(contextFallbackRatingKey ?? '')
                  ? batchMeta.get(contextFallbackRatingKey ?? '')?.Guid ?? []
                  : undefined,
                target === 'main' ? seerrIndex : undefined
              );
              if (result.skipped) {
                reportOutcome(
                  'skipped',
                  outcomeItem,
                  undefined,
                  result.transient
                );
              } else {
                successCount++;
                reportOutcome('success', outcomeItem);
              }
            } else {
              errorCount++;
              reportOutcome(
                'error',
                outcomeItem,
                'Plex metadata was not found for this item'
              );
            }
          } catch (error) {
            errorCount++;
            reportOutcome(
              'error',
              outcomeItem,
              error instanceof Error ? error.message : String(error),
              error instanceof TransientOverlayError
            );
            logger.error('Failed to apply overlays to collection item', {
              label: 'OverlayLibrary',
              ratingKey,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }

        logger.info('Completed overlay application for collection items', {
          label: 'OverlayLibrary',
          successCount,
          errorCount,
          maintainerrOutageSkips,
          totalItems: normalizedItems.length,
        });
      } finally {
        if (previousRequiredContextFields) {
          this.requiredContextFieldsByLibrary.set(
            libraryId,
            previousRequiredContextFields
          );
        } else {
          this.requiredContextFieldsByLibrary.delete(libraryId);
        }
      }
    } catch (error) {
      logger.error('Failed to apply overlays to collection items', {
        label: 'OverlayLibrary',
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.activeStandaloneBatches--;
      this.clearGlobalCachesIfIdle();
    }
  }

  /**
   * Apply overlays to a single Plex item
   *
   * NOTE: configuredLibraryType is the library's configured type, but PlexBasePosterManager
   * will use item.type for TMDB API calls to prevent fetching wrong posters
   *
   * @param seasonFallback - Whether a show with no Maintainerr schedule of its own
   *   may inherit one from its seasons, and which season's date it takes. Derived
   *   from the library config by every caller (see `seasonFallbackFor`) so the
   *   "Show poster countdown" setting reaches the countdown by one route;
   *   NO_SEASON_FALLBACK is the safe value for a caller with no config to hand.
   * @param requireOverlayMatch - When true, an item whose conditions match no
   *   template is skipped before any poster work. Callers that visit items only
   *   because an external source nominated them (the Maintainerr season subpass)
   *   must set this: without it a condition-miss still re-encodes, re-uploads and
   *   locks the poster with no visible overlay. Existing callers omit it and keep
   *   today's behaviour, where a zero-match item resets to its base poster.
   * @param restoreTrackedBaseForEmptyTemplates - When true with an empty template
   *   list, skip never-overlaid items but restore the saved base artwork for items
   *   this service previously overlaid. Used by the episode-rating eligibility
   *   policy so unrated episodes stay clean without re-uploading every fresh card.
   */
  private templateFieldCache = new WeakMap<OverlayTemplate[], Set<string>>();

  private async templateFields(
    templates: OverlayTemplate[]
  ): Promise<Set<string>> {
    let fields = this.templateFieldCache.get(templates);
    if (!fields) {
      fields = extractUsedContextFields(
        templates.map((t) => t.getTemplateData()),
        templates.map((t) => t.getApplicationCondition())
      );
      this.templateFieldCache.set(templates, fields);
    }
    return fields;
  }

  private async applyOverlaysToItem(
    plexApi: PlexAPI,
    item: PlexLibraryItem,
    templates: OverlayTemplate[],
    configuredLibraryType: 'movie' | 'show',
    libraryId: string,
    libraryName: string,
    maintainerrCollections: MaintainerrCollection[] | undefined,
    seasonFallback: SeasonFallback,
    contextOverrides?: Partial<OverlayRenderContext>,
    aggregatedMediaOverride?: Map<string, AggregatedMediaInfo>,
    requireOverlayMatch?: boolean,
    contextFallbacks?: Partial<OverlayRenderContext>,
    restoreTrackedBaseForEmptyTemplates = false,
    collectionMembership?: Map<string, string[]>,
    qualityMonitoredSeasonsOnly = false,
    placeholderShowKeys?: ReadonlySet<string>,
    parentShowGuids?: readonly { id?: string }[],
    seerrIndex?: SeerrRequestIndex
  ): Promise<OverlayApplyResult> {
    try {
      // CRITICAL: Derive actual media type from item.type, not library config
      // This prevents TMDB API namespace mismatches that cause wrong posters
      const actualMediaType: 'movie' | 'show' =
        item.type === 'movie' ? 'movie' : 'show';

      // Warn if there's a mismatch between item type and library config
      if (actualMediaType !== configuredLibraryType) {
        logger.warn('Item type does not match library configuration', {
          label: 'OverlayLibrary',
          itemTitle: item.title,
          ratingKey: item.ratingKey,
          itemType: item.type,
          configuredLibraryType,
          usingType: actualMediaType,
        });
      }

      // Get metadata tracking for this item
      const metadataService = (
        await import('@server/lib/metadata/MetadataTrackingService')
      ).default;
      const metadata = await metadataService.getItemMetadata(item.ratingKey);

      if (
        restoreTrackedBaseForEmptyTemplates &&
        templates.length === 0 &&
        getUnratedEpisodeAction(Boolean(metadata?.ourOverlayPosterUrl)) ===
          'keep-clean'
      ) {
        logger.debug(
          'Episode has no usable IMDb rating and no tracked overlay; keeping clean base card',
          {
            label: 'OverlayLibrary',
            itemTitle: item.title,
            ratingKey: item.ratingKey,
          }
        );
        return { skipped: true };
      }

      // Extract TMDB ID from item GUIDs
      let tmdbId: number | undefined;
      if (item.Guid && Array.isArray(item.Guid)) {
        const tmdbGuid = item.Guid.find((g) => g.id?.includes('tmdb://'));
        if (tmdbGuid) {
          const match = tmdbGuid.id.match(/tmdb:\/\/(\d+)/);
          if (match) {
            tmdbId = parseInt(match[1]);
          }
        }
      }

      // Check if this is a placeholder (async version with API call for suspicious items)
      const { placeholderContextService } = await import(
        '@server/lib/placeholders/services/PlaceholderContextService'
      );
      const plexMetadata = item as {
        type: string;
        guid?: string;
        editionTitle?: string;
        Guid?: { id: string }[];
        childCount?: number;
        Children?: { Metadata?: unknown[]; Directory?: unknown[] };
        seasonCount?: number;
        leafCount?: number;
        ratingKey?: string;
      };

      logger.debug('Calling async placeholder detection', {
        label: 'OverlayLibrary',
        itemTitle: item.title,
        ratingKey: item.ratingKey,
        leafCount: plexMetadata.leafCount,
        type: plexMetadata.type,
      });

      const isPlaceholder =
        (await isPlaceholderSpecialsSeason(
          item,
          showPosterPlaceholderResolver(
            plexApi,
            this.sonarrSeriesCache,
            placeholderShowKeys
          )
        )) ||
        (await placeholderContextService.isPlaceholderItemAsync(
          plexMetadata,
          plexApi['plexClient'] as {
            query: (path: string) => Promise<{
              MediaContainer?: { Directory?: unknown[]; Metadata?: unknown[] };
            }>;
          }
        ));

      logger.debug('Async placeholder detection result', {
        label: 'OverlayLibrary',
        itemTitle: item.title,
        ratingKey: item.ratingKey,
        isPlaceholder,
      });

      // Build base context for dynamic fields
      const contextResult = await buildRenderContext(
        item,
        actualMediaType,
        isPlaceholder,
        maintainerrCollections,
        this.preloadedImdbRatings,
        this.requiredContextFieldsByLibrary.get(libraryId),
        seasonFallback,
        seerrIndex
      );

      // If critical APIs failed (e.g., IMDb timeout), skip this item to avoid
      // regenerating the poster with incomplete data (which would strip overlays)
      if (contextResult.criticalApiFailed) {
        logger.info('Skipping overlay application - critical API failed', {
          label: 'OverlayLibrary',
          itemTitle: item.title,
          ratingKey: item.ratingKey,
        });
        return { skipped: true, transient: true };
      }

      const baseContext = contextResult.context;

      // A show poster only pays for what the templates applied to it read; season and
      // episode templates in the same library do not turn on the show's episode lists.
      const libraryFields = this.requiredContextFieldsByLibrary.get(libraryId);
      const itemFields = await this.templateFields(templates);
      const childScope = sonarrChildScope(
        item,
        parentShowGuids ?? [],
        contextOverrides
      );
      // A whole-show placeholder's Specials season stands in for the show
      const standsInForShow = item.type === 'season' && isPlaceholder;
      // A real season reads its own dates from the show's, only when its templates use them
      const ownSeasonFields =
        item.type === 'season' && childScope && !standsInForShow
          ? ownSeasonDateFields(itemFields)
          : undefined;
      const gatingFields =
        ownSeasonFields ??
        (item.type === 'show' || item.type === 'movie'
          ? itemFields
          : libraryFields);

      // Fetch release date information for ALL items with TMDB ID
      // Uses preloaded data from batch prefetch when available
      let releaseDateContext: Partial<OverlayRenderContext> = {};
      let releaseDateInfo: ReleaseDateInfo | undefined;
      const releaseTmdbId =
        standsInForShow || ownSeasonFields
          ? extractTmdbId(parentShowGuids)
          : tmdbId;
      if (releaseTmdbId) {
        const releaseDateFetch = { failed: false, sonarrFailed: false };
        releaseDateInfo = await fetchReleaseDateInfo(
          releaseTmdbId,
          actualMediaType,
          this.sonarrSeriesCache,
          // The season air dates come from the live fetch only
          ownSeasonFields ? undefined : this.preloadedTmdbReleaseDates,
          releaseDateFetch,
          usesSonarrPremiere(gatingFields),
          usesSonarrNextEpisode(gatingFields)
        );

        // fork#35 (Mechanism 2): a transient TMDB/Sonarr failure returns
        // undefined the same as "no upcoming date exists". If this library's
        // overlays actually depend on a release-date field, skip the item rather
        // than re-render without it and strip a date-driven overlay - mirroring
        // the criticalApiFailed IMDb guard above. Scoped to required fields so a
        // genuinely date-less show still clears and unrelated poster/quality
        // updates are not blocked by an unrelated date-API blip.
        // TMDB can number the next episode into another season, so without Sonarr a
        // season renders only its premiere, and only when TMDB dates that season.
        const dateFetchFailed = ownSeasonFields
          ? (releaseDateFetch.failed || releaseDateFetch.sonarrFailed) &&
            !(
              readsOnlySeasonPremiere(ownSeasonFields) &&
              childScope &&
              releaseDateInfo?.seasonAirDates?.[childScope.scope.seasonNumber]
            )
          : releaseDateFetch.failed;
        if (
          dateFetchFailed &&
          shouldSkipOnReleaseDateFetchFailure(gatingFields)
        ) {
          logger.info(
            'Skipping overlay application - release date fetch failed',
            {
              label: 'OverlayLibrary',
              itemTitle: item.title,
              ratingKey: item.ratingKey,
            }
          );
          return { skipped: true, transient: true };
        }

        if (releaseDateInfo) {
          // Shared read-time derivation: clears a next-episode countdown whose
          // date has already passed (fork#35), used identically here and by the
          // overlay-test route so the two cannot diverge.
          releaseDateContext = itemReleaseDateContext(
            releaseDateInfo,
            standsInForShow,
            ownSeasonFields && childScope?.scope.seasonNumber
          );
          logger.debug('Release date calculation', {
            label: 'OverlayLibrary',
            itemTitle: item.title,
            ratingKey: item.ratingKey,
            releaseDate: releaseDateInfo.releaseDate,
            computedDaysAgo: releaseDateContext.daysAgo,
            computedDaysUntilRelease: releaseDateContext.daysUntilRelease,
            computedDaysUntilNextEpisode:
              releaseDateContext.daysUntilNextEpisode,
            nextEpisodeAirDate: releaseDateContext.nextEpisodeAirDate,
            serverTimezone: process.env.TZ,
            nowUtc: new Date().toISOString(),
          });
        }
      }

      let sonarrEpisodeContext: Partial<OverlayRenderContext> = {};
      const isShowItem = actualMediaType === 'show' && !!tmdbId;
      const episodeListNeeded = isShowItem
        ? needsSonarrEpisodeList(
            gatingFields,
            !!releaseDateInfo?.nextEpisodeAirDate &&
              isAirDateUpcoming(releaseDateInfo.nextEpisodeAirDate)
          )
        : !!childScope &&
          needsSonarrEpisodeList(
            itemFields,
            !!releaseDateContext.nextEpisodeAirDate
          );
      const parentKey =
        item.type === 'season'
          ? item.parentRatingKey
          : (item as { grandparentRatingKey?: string }).grandparentRatingKey;
      const needsParentShow =
        !!ownSeasonFields ||
        (standsInForShow &&
          RELEASE_DATE_CONTEXT_FIELDS.some((f) => itemFields.has(f))) ||
        (((episodeListNeeded && !isShowItem) ||
          usesSeriesSonarrFields(itemFields)) &&
          (getSettings().sonarr ?? []).some((sonarr) => sonarr.hostname));
      if (needsParentShow && parentKey && !parentShowGuids) {
        logger.info(
          'Skipping overlay application - parent show metadata unavailable',
          {
            label: 'OverlayLibrary',
            itemTitle: item.title,
            ratingKey: item.ratingKey,
          }
        );
        return { skipped: true, transient: true };
      }
      if (episodeListNeeded) {
        const episodeFetch = { failed: false };
        sonarrEpisodeContext = !isShowItem
          ? await fetchSonarrEpisodeContext(
              childScope?.tmdbId,
              childScope?.tvdbId,
              this.sonarrSeriesCache,
              episodeFetch,
              nextEpisodeTargets(releaseDateInfo, childScope?.tvdbId),
              childScope?.scope
            )
          : await fetchSonarrEpisodeContext(
              tmdbId,
              releaseDateInfo?.tvdbId,
              this.sonarrSeriesCache,
              episodeFetch,
              nextEpisodeTargets(releaseDateInfo)
            );
        if (episodeFetch.failed) {
          logger.info(
            'Skipping overlay application - Sonarr episode list fetch failed',
            {
              label: 'OverlayLibrary',
              itemTitle: item.title,
              ratingKey: item.ratingKey,
            }
          );
          return { skipped: true, transient: true };
        }
      }

      // Check monitoring status for ALL items with TMDB ID
      let monitoringContext: Partial<OverlayRenderContext> = {};
      let radarrDates: RadarrReleaseDates = {};
      let sonarrMonitoredSeasons: number[] | undefined;
      if (tmdbId) {
        const {
          radarrDigitalRelease,
          radarrPhysicalRelease,
          sonarrMonitoredSeasons: monitoredSeasons,
          sonarrLookupFailed,
          sonarrSeasons,
          ...status
        } = await checkMonitoringStatus(
          tmdbId,
          actualMediaType,
          this.radarrMoviesCache,
          this.sonarrSeriesCache
        );
        monitoringContext = status;
        if (isPlaceholder && actualMediaType === 'show' && status.hasFile) {
          Object.assign(
            monitoringContext,
            await placeholderSonarrStatus(tmdbId, sonarrSeasons)
          );
        }
        radarrDates = { radarrDigitalRelease, radarrPhysicalRelease };
        sonarrMonitoredSeasons = monitoredSeasons;
        // Rendering the whole-series rollup instead would flip the badge
        // until Sonarr is back.
        if (
          qualityMonitoredSeasonsOnly &&
          item.type === 'show' &&
          sonarrLookupFailed
        ) {
          logger.info(
            'Skipping overlay application - Sonarr lookup for monitored seasons failed',
            {
              label: 'OverlayLibrary',
              itemTitle: item.title,
              ratingKey: item.ratingKey,
            }
          );
          return { skipped: true, transient: true };
        }
      }

      // Merge contexts: base → release dates → monitoring → explicit overrides
      // Set isPlaceholder and downloaded at the end so they're always present

      // CRITICAL: If *arr reports hasFile=true, the item CANNOT be a placeholder
      // This overrides incorrect placeholder detection (e.g., corrupted metadata)
      let actualIsPlaceholder = isPlaceholder;
      if (monitoringContext.hasFile === true) {
        actualIsPlaceholder = false; // *arr has files, so it's definitely not a placeholder
      }
      if (actualIsPlaceholder && actualMediaType === 'movie') {
        const preferred = preferRadarrReleaseDate(releaseDateInfo, radarrDates);
        if (preferred && preferred !== releaseDateInfo) {
          releaseDateContext = deriveReleaseDateContext(preferred);
        }
      }

      // For downloaded: placeholders are never downloaded, real items check *arr hasFile status
      let downloaded: boolean;
      if (actualIsPlaceholder) {
        downloaded = false; // Placeholders are never downloaded
      } else if (typeof monitoringContext.hasFile === 'boolean') {
        downloaded = monitoringContext.hasFile; // Real monitored items use *arr hasFile status
      } else {
        downloaded = true; // Real items not in *arr are assumed downloaded (they exist in Plex)
      }

      const episodeAggregation = buildEpisodeAggregationContext(
        item.type,
        item.ratingKey,
        baseContext,
        aggregatedMediaOverride ?? this.aggregatedMediaByLibrary.get(libraryId),
        qualityMonitoredSeasonsOnly ? sonarrMonitoredSeasons : undefined
      );

      // Collection membership for condition evaluation
      const collection = collectionMembership?.get(item.ratingKey);

      const context: OverlayRenderContext = {
        ...contextFallbacks,
        ...baseContext,
        isPlaceholder: actualIsPlaceholder,
        downloaded,
        ...episodeAggregation,
        ...contextOverrides,
        ...releaseDateContext,
        ...sonarrEpisodeContext,
        ...monitoringContext,
        ...(collection ? { collection } : {}),
        ...buildItemRankContext(item.ratingKey, this.collectionRankCache),
      };

      // Filter templates by conditions to get only templates that will actually be applied
      // CRITICAL: Hash must be based on MATCHING templates, not all enabled templates
      // This ensures hash changes when different templates match due to context changes
      const matchingTemplates = templates.filter((template) => {
        const condition = template.getApplicationCondition();
        return evaluateCondition(condition, context);
      });
      const jpegQuality = normalizeOverlayJpegQuality(
        getSettings().overlays?.jpegQuality
      );
      const outputFormat = overlayOutputFormat();

      // Nominated-item callers bail out here: no matching template means there is
      // nothing to draw, and everything below (hash, base poster, upload, lock)
      // would rewrite the poster for no visible gain.
      if (requireOverlayMatch && matchingTemplates.length === 0) {
        logger.debug('No template conditions matched, skipping item', {
          label: 'OverlayLibrary',
          itemTitle: item.title,
          ratingKey: item.ratingKey,
          itemType: item.type,
        });
        return { skipped: true };
      }

      // Calculate overlay input hash for metadata tracking
      // Extract which context fields are actually used by MATCHING templates
      // CRITICAL: Hash uses matching template IDs + variable field values + condition field values
      // Template IDs capture which templates match, field values capture all data affecting rendering
      const {
        ALWAYS_HASHED_FIELDS,
        buildElementVectors,
        calculateOverlayInputHash,
        extractMappedIconFields,
      } = await import('@server/utils/metadataHashing');

      const templateDataArray = matchingTemplates.map((t) =>
        t.getTemplateData()
      );
      const usedFields = new Set(ALWAYS_HASHED_FIELDS);
      const elementVectors = buildElementVectors(
        matchingTemplates.map((t) => ({
          id: t.id,
          templateData: t.getTemplateData(),
        })),
        context
      );

      const mappedIconFields = extractMappedIconFields(templateDataArray);
      let mappedIconMappings: Record<string, IconMapping[]> | undefined;
      if (mappedIconFields.size > 0) {
        const { getMergedMappings } = await import(
          '@server/lib/overlays/UserMappingsService'
        );
        mappedIconMappings = {};
        for (const field of mappedIconFields) {
          mappedIconMappings[field] = getMergedMappings(field);
        }
      }

      const renderOptions =
        outputFormat === 'jpeg'
          ? { format: 'jpeg', jpegQuality, chromaSubsampling: '4:4:4' }
          : { format: 'webp', marker: 1 };
      const templateIds = matchingTemplates.map((t) => t.id).sort();
      const overlayInputHash = calculateOverlayInputHash({
        templateIds,
        templateData: templateDataArray,
        usedFields,
        context: context as Record<string, unknown>,
        mappedIconMappings,
        elementVectors,
        renderOptions,
      });

      // Debug logging for hash comparison
      logger.debug('Overlay hash comparison', {
        label: 'OverlayLibrary',
        itemTitle: item.title,
        ratingKey: item.ratingKey,
        oldHash: metadata?.lastOverlayInputHash,
        newHash: overlayInputHash,
        matchingTemplateIds: matchingTemplates.map((t) => t.id).sort(),
        matchingTemplateNames: matchingTemplates.map((t) => t.name),
        usedFields: Array.from(usedFields),
        contextValues: {
          downloaded: context.downloaded,
          hasFile: context.hasFile,
          isMonitored: context.isMonitored,
          inSonarr: context.inSonarr,
          missingEpisodeCount: context.missingEpisodeCount,
          daysAgo: context.daysAgo,
          isPlaceholder: context.isPlaceholder,
          // fork#35: the fields behind next-episode/next-season overlays, so a
          // dropped date overlay is diagnosable from this line alone.
          nextEpisodeAirDate: context.nextEpisodeAirDate,
          daysUntilNextEpisode: context.daysUntilNextEpisode,
          nextSeasonAirDate: context.nextSeasonAirDate,
          daysUntilNextSeason: context.daysUntilNextSeason,
        },
      });

      // Default to the safe upload path if the ownership check fails. This
      // prevents a transient Plex error from leaving an old overlay in place.
      let currentPosterIsOurs = true;

      // Resolved once so the change gate and the fetch below agree.
      const settings = getSettings();
      const { source: posterSource, tried: posterSourceTrail } =
        resolveBasePosterSourceWithTrail(item, settings);

      // OPTIMIZATION: Check if overlay inputs changed BEFORE downloading poster
      // This prevents expensive poster downloads when nothing has changed
      try {
        const currentPosterUrl = await plexApi.getCurrentPosterUrl(
          item.ratingKey
        );

        const overlayInputsChanged =
          metadata?.lastOverlayInputHash !== overlayInputHash;

        // Check if Plex poster changed using normalized comparison
        // This handles different URL formats (upload://, /library/metadata/, http://...)
        const { posterUrlsMatch, extractThumbId } = await import(
          '@server/utils/posterUrlHelpers'
        );
        const plexPosterMissing = !posterUrlsMatch(
          metadata?.ourOverlayPosterUrl,
          currentPosterUrl
        );
        currentPosterIsOurs = !plexPosterMissing;

        // Debug logging for poster URL comparison
        logger.debug('Poster URL comparison', {
          label: 'OverlayLibrary',
          itemTitle: item.title,
          storedUrl: metadata?.ourOverlayPosterUrl,
          currentUrl: currentPosterUrl,
          storedThumbId: extractThumbId(metadata?.ourOverlayPosterUrl),
          currentThumbId: extractThumbId(currentPosterUrl),
          urlsMatch: !plexPosterMissing,
          plexPosterMissing,
        });

        // Also check if base poster source changed (TMDB vs Plex)
        const basePosterSourceChanged =
          metadata?.basePosterSource !== posterSource;

        // For local poster source, stat the local poster file so a new or
        // updated poster.jpg is picked up even when nothing else changed.
        // Cheap check (directory listing + stat) - no download, no file read.
        let localPosterChanged = false;
        if (posterSource === 'local' && tmdbId) {
          const { plexBasePosterManager } = await import(
            '@server/lib/overlays/PlexBasePosterManager'
          );
          localPosterChanged =
            await plexBasePosterManager.hasLocalPosterChanged(
              libraryId,
              libraryName,
              item.title,
              item.year,
              tmdbId,
              metadata?.localPosterModifiedTime
            );
        }

        if (
          !overlayInputsChanged &&
          !plexPosterMissing &&
          !basePosterSourceChanged &&
          !localPosterChanged
        ) {
          logger.debug('Nothing changed, skipping overlay application', {
            label: 'OverlayLibrary',
            itemTitle: item.title,
            ratingKey: item.ratingKey,
            overlayInputsChanged: false,
            plexPosterMissing: false,
            basePosterSourceChanged: false,
            localPosterChanged: false,
          });
          return { skipped: true }; // Skip this item - no need to download poster
        }

        logger.info('Applying overlays - changes detected', {
          label: 'OverlayLibrary',
          itemTitle: item.title,
          overlayInputsChanged,
          plexPosterMissing,
          basePosterSourceChanged,
          localPosterChanged,
        });
      } catch (metaError) {
        logger.warn('Metadata check failed, proceeding with overlay', {
          label: 'MetadataTracking',
          error:
            metaError instanceof Error ? metaError.message : String(metaError),
        });
        // Fall through to apply overlay
      }

      // ONLY download poster if we've determined changes exist
      // Get base poster with change detection
      const { plexBasePosterManager, NoBasePosterError } = await import(
        '@server/lib/overlays/PlexBasePosterManager'
      );

      let basePosterResult: {
        posterBuffer: Buffer;
        basePosterChanged: boolean;
        sourceUrl: string;
        filename: string;
        fileModTime?: number | null;
      };

      try {
        basePosterResult = await plexBasePosterManager.getBasePosterForOverlay(
          plexApi,
          item,
          libraryId,
          libraryName,
          configuredLibraryType,
          posterSource,
          {
            basePosterSource: metadata?.basePosterSource,
            originalPlexPosterUrl: metadata?.originalPlexPosterUrl,
            ourOverlayPosterUrl: metadata?.ourOverlayPosterUrl,
            basePosterFilename: metadata?.basePosterFilename,
            localPosterModifiedTime: metadata?.localPosterModifiedTime,
          },
          tmdbId,
          posterSourceTrail
        );
      } catch (error) {
        // Re-throw to let caller track this as a failure
        // Previously this was silently returning, causing failed items to be counted as success
        const message = `Failed to get base poster for "${item.title}": ${
          error instanceof Error ? error.message : String(error)
        }`;
        // A non-Plex 2xx reply (e.g. a proxy page) reads as "no poster", so check Plex answers
        const noPoster =
          error instanceof NoBasePosterError &&
          (await plexApi.getMetadataSafe(item.ratingKey)).status !== 'error';
        throw noPoster
          ? new Error(message)
          : new TransientOverlayError(message, { cause: error });
      }

      const posterBuffer = basePosterResult.posterBuffer;

      if (hasAgregarrOverlayMarker(posterBuffer)) {
        logger.warn(OVERLAID_BASE_MESSAGE, {
          label: 'OverlayLibrary',
          itemTitle: item.title,
          ratingKey: item.ratingKey,
        });
        return { skipped: true };
      }

      // Batch render: collect overlay elements from all matching templates,
      // then composite everything in a single sharp operation.
      // This avoids repeated lossy WebP decode/encode cycles between templates.
      let templatesApplied = 0;
      const allOverlays: OverlayOptions[] = [];

      // Get poster dimensions once (shared across all templates)
      const { width: posterWidth, height: posterHeight } =
        await overlayTemplateRenderer.getPosterDimensions(posterBuffer);

      for (const template of templates) {
        // Check if application condition is met
        const condition = template.getApplicationCondition();
        if (!evaluateCondition(condition, context)) {
          continue;
        }

        const templateData = template.getTemplateData();
        const templateOverlays =
          await overlayTemplateRenderer.renderOverlayElements(
            posterWidth,
            posterHeight,
            templateData,
            context
          );

        if (templateOverlays?.length) {
          allOverlays.push(...templateOverlays);
          templatesApplied++;
        }
      }

      if (allOverlays.length === 0 && !currentPosterIsOurs) {
        logger.info('No overlay elements rendered - skipping upload', {
          label: 'OverlayLibrary',
          itemTitle: item.title,
          ratingKey: item.ratingKey,
          matchingTemplates: matchingTemplates.length,
        });
        return { skipped: true };
      }

      // Use the same format snapshot for the hash, encode, and upload filename.
      const currentBuffer = await overlayTemplateRenderer.compositeOverlays(
        posterBuffer,
        allOverlays,
        jpegQuality,
        outputFormat
      );

      // Save to temporary file
      const tempDir = os.tmpdir();
      const tempFilePath = path.join(
        tempDir,
        `overlay-${item.ratingKey}-${Date.now()}.${
          outputFormat === 'jpeg' ? 'jpg' : 'webp'
        }`
      );

      await fs.writeFile(tempFilePath, currentBuffer);

      try {
        // Upload modified poster back to Plex
        try {
          await plexApi.uploadPosterFromFile(item.ratingKey, tempFilePath);
        } catch (error) {
          throw new TransientOverlayError(
            error instanceof Error ? error.message : String(error),
            { cause: error }
          );
        }

        // Lock poster to prevent Plex from auto-updating it during library scans
        try {
          await plexApi.lockPoster(item.ratingKey);
          logger.debug('Locked poster after overlay application', {
            label: 'OverlayLibrary',
            itemTitle: item.title,
            ratingKey: item.ratingKey,
          });
        } catch (lockError) {
          logger.warn('Failed to lock poster after overlay application', {
            label: 'OverlayLibrary',
            itemTitle: item.title,
            ratingKey: item.ratingKey,
            error:
              lockError instanceof Error
                ? lockError.message
                : String(lockError),
          });
        }

        // Record overlay metadata tracking with base poster info
        try {
          const newPosterUrl = await plexApi.getCurrentPosterUrl(
            item.ratingKey
          );

          if (newPosterUrl) {
            await metadataService.recordOverlayApplicationWithBasePoster(
              item.ratingKey,
              libraryId,
              overlayInputHash,
              newPosterUrl,
              {
                basePosterSource: posterSource,
                originalPlexPosterUrl: basePosterResult.sourceUrl,
                basePosterFilename: basePosterResult.filename,
                localPosterModifiedTime: basePosterResult.fileModTime,
              },
              // Raw item.type on purpose - NOT actualMediaType. itemType must
              // preserve the exact Plex kind ('movie' | 'show' | 'season' |
              // 'episode') for
              // the season cleanup lifecycle's exact-match query;
              // actualMediaType deliberately collapses 'season' -> 'show' for
              // TMDB namespace resolution and would erase that distinction.
              item.type
            );
          }
        } catch (metaError) {
          logger.error('Failed to record overlay metadata, upload succeeded', {
            label: 'MetadataTracking',
            error:
              metaError instanceof Error
                ? metaError.message
                : String(metaError),
          });
        }

        // Manage "Overlay" label based on whether overlays were applied
        if (templatesApplied > 0) {
          // Add "Overlay" label to indicate this item has overlays
          try {
            await plexApi.addLabelToItem(item.ratingKey, 'Overlay');
            logger.debug('Added Overlay label', {
              label: 'OverlayLibrary',
              itemTitle: item.title,
              ratingKey: item.ratingKey,
              templatesApplied,
            });
          } catch (error) {
            // Log but don't fail the entire operation if label addition fails
            logger.warn('Failed to add Overlay label', {
              label: 'OverlayLibrary',
              itemTitle: item.title,
              ratingKey: item.ratingKey,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        } else {
          // Remove "Overlay" label since we've reset to default poster
          try {
            await plexApi.removeLabelFromItem(item.ratingKey, 'Overlay');
            logger.debug('Removed Overlay label - no templates applied', {
              label: 'OverlayLibrary',
              itemTitle: item.title,
              ratingKey: item.ratingKey,
            });
          } catch (error) {
            // Log but don't fail the entire operation if label removal fails
            logger.warn('Failed to remove Overlay label', {
              label: 'OverlayLibrary',
              itemTitle: item.title,
              ratingKey: item.ratingKey,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }

        logger.info('Applied overlays to item', {
          label: 'OverlayLibrary',
          itemTitle: item.title,
          templateCount: templates.length,
          templatesApplied,
        });

        return { skipped: false };
      } finally {
        // Clean up temp file
        await fs.unlink(tempFilePath).catch(() => {
          // Ignore cleanup errors
        });
      }
    } catch (error) {
      logger.error('Failed to apply overlays to item', {
        label: 'OverlayLibrary',
        itemTitle: item.title,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        errorDetails: error,
      });
      throw error;
    }
  }

  /**
   * Apply deletion-countdown overlays to the seasons Maintainerr has scheduled for
   * deletion.
   *
   * Plex's own library listing never surfaces seasons, so the main loop cannot see
   * them. Maintainerr nominates them by ratingKey instead, which makes this a
   * subpass rather than part of the main loop: it resolves each nominated key
   * against Plex, keeps the ones that live in this library, and renders only the
   * templates that actually consume `daysUntilAction`.
   *
   * Runs after the main loop so its progress counters extend an already-known
   * total. Processing only - departed seasons are handled by the cleanup pass.
   */
  private async applyMaintainerrSeasonOverlays(
    plexApi: PlexAPI,
    libraryId: string,
    config: OverlayLibraryConfig,
    sortedTemplates: OverlayTemplate[],
    maintainerrResult: MaintainerrFetchResult,
    fullSyncSeasonImdbRatings?: ReadonlyMap<string, number>,
    checkCancelled?: () => boolean,
    collectionMembership?: Map<string, string[]>,
    fetchSeerr?: SeerrFetch
  ): Promise<SeasonSubpassResult> {
    // A Maintainerr outage tells us nothing about which seasons departed, so we
    // neither process nor clean up. Leaving existing season overlays untouched is
    // the only safe read of "no data".
    if (maintainerrResult.status !== 'ok') {
      logger.warn(
        'Maintainerr unavailable - skipping season overlay subpass entirely',
        { label: 'OverlayLibrary', libraryId }
      );
      return {
        activeSeasonKeys: new Set(),
        resolutionComplete: false,
        cancelled: false,
      };
    }

    const collections = maintainerrResult.collections;
    const selection = collectSeasonCandidateKeys(collections);

    if (selection.legacyTypedCollections > 0) {
      // v2 users keep today's movie/show countdown and get no season overlays.
      logger.info(
        'Ignoring Maintainerr collections with a legacy numeric type; season overlays require Maintainerr 3.4.0+',
        {
          label: 'OverlayLibrary',
          libraryId,
          legacyTypedCollections: selection.legacyTypedCollections,
        }
      );
    }

    // A season Maintainerr tracks but does not identify is ambiguity, not absence.
    // Letting it read as absence would tell cleanup that every tracked season had
    // departed.
    let resolutionComplete = selection.mediaWithoutKey === 0;
    if (selection.mediaWithoutKey > 0) {
      logger.warn(
        'Maintainerr season collection has media entries without a Plex id; treating season resolution as incomplete',
        {
          label: 'OverlayLibrary',
          libraryId,
          mediaWithoutKey: selection.mediaWithoutKey,
        }
      );
    }

    const candidateKeys = selection.keys;

    logger.info('Maintainerr season subpass - candidates', {
      label: 'OverlayLibrary',
      libraryId,
      seasonCollections: selection.seasonCollections,
      candidateKeys: candidateKeys.size,
    });

    if (candidateKeys.size === 0) {
      // A healthy fetch with zero identifiable season members means every season
      // this library once tracked has departed.
      return {
        activeSeasonKeys: new Set(),
        resolutionComplete,
        cancelled: false,
      };
    }

    // Resolve candidates against Plex. getMetadataBatch swallows chunk errors into
    // a silently short map, so every miss is retried individually to tell a genuine
    // 404 apart from a transport failure.
    const keys = Array.from(candidateKeys);
    const batchMetadata = await plexApi.getMetadataBatch(keys);
    const resolved: PlexMetadata[] = [];

    for (const key of keys) {
      const batched = batchMetadata.get(key);
      if (batched) {
        resolved.push(batched);
        continue;
      }

      const safe = await plexApi.getMetadataSafe(key);
      if (safe.status === 'ok') {
        resolved.push(safe.meta);
      } else if (safe.status === 'error') {
        resolutionComplete = false;
      }
      // 'not_found' is a definite answer: the season is gone from Plex. It is not
      // active, and cleanup will drop any row we still hold for it.
    }

    const seasons = resolved.filter(
      (meta) =>
        meta.type === 'season' &&
        meta.librarySectionID?.toString() === libraryId
    );

    // Identical predicate to the one buildRenderContext uses for daysUntilAction,
    // over the identical collection array, so a season can never be processed here
    // and then render without a countdown.
    const countdownSeasons = seasons.filter(
      (meta) => computeDaysUntilAction(collections, meta.ratingKey) !== null
    );
    const activeSeasonKeys = new Set(countdownSeasons.map((s) => s.ratingKey));
    const { kept: activeSeasons, skipped: skippedSeasons } =
      await partitionPlaceholderSeasons(
        countdownSeasons,
        plexPlaceholderShowResolver(plexApi)
      );
    if (skippedSeasons.length > 0) {
      logger.info('Skipped placeholder seasons without their own poster', {
        label: 'OverlayLibrary',
        libraryId,
        skipped: skippedSeasons.length,
      });
    }

    // Countdown templates participate unless this library turned them Off for
    // seasons. When its full-sync scope also includes season artwork, include
    // its normal season templates so this final subpass composes the
    // rating/badges with the countdown rather than replacing the season overlay
    // produced immediately before it.
    const includeFullSeasonTemplates = normalizeOverlaySyncTargets(
      config.fullSyncTargets,
      getOverlayLibraryType(libraryId, config.mediaType)
    ).includes('season');
    const seasonTemplates = sortedTemplates.filter(
      (template) =>
        !isOffForSeasons(template, config) &&
        ((includeFullSeasonTemplates &&
          layerDrawsOn(template, 'season', config.layerOverrides)) ||
          readsCountdown(template))
    );

    logger.info('Maintainerr season subpass - resolved', {
      label: 'OverlayLibrary',
      libraryId,
      resolvedInLibrary: seasons.length,
      activeSeasons: activeSeasons.length,
      seasonTemplates: seasonTemplates.length,
      resolutionComplete,
    });

    if (seasonTemplates.length === 0 || activeSeasons.length === 0) {
      // Nothing to draw. Still report the active set so cleanup can restore the
      // seasons that have departed.
      return { activeSeasonKeys, resolutionComplete, cancelled: false };
    }

    const seasonRequiredContextFields = extractUsedContextFields(
      seasonTemplates.map((template) => template.getTemplateData()),
      seasonTemplates.map((template) => template.getApplicationCondition())
    );
    const seasonImdbRatings = seasonRequiredContextFields.has('imdbRating')
      ? fullSyncSeasonImdbRatings ??
        (getSettings().overlays?.posterizarrIntegrationEnabled
          ? await this.fetchSeasonImdbRatings(
              plexApi,
              activeSeasons.map((season) => season.ratingKey)
            )
          : undefined)
      : undefined;
    const seasonTmdbRatings = usesTmdbRatingFields(seasonRequiredContextFields)
      ? await this.fetchTmdbChildRatingContexts(
          plexApi,
          buildOverlaySyncItems(
            activeSeasons as unknown as PlexLibraryItem[],
            'season'
          ),
          batchMetadata
        )
      : undefined;

    const seerrResult: SeerrJobResult =
      fetchSeerr && readsSeerrFields(seasonRequiredContextFields)
        ? await fetchSeerr(libraryId)
        : { status: 'unavailable' };
    // Seasons read their dates from their show's
    const needsReleaseDates =
      !!ownSeasonDateFields(seasonRequiredContextFields) ||
      RELEASE_DATE_CONTEXT_FIELDS.some((field) =>
        seasonRequiredContextFields.has(field)
      );
    const parentShows =
      needsSonarrEpisodeList(seasonRequiredContextFields, false) ||
      usesSeriesSonarrFields(seasonRequiredContextFields) ||
      needsReleaseDates ||
      seerrResult.status === 'ok'
        ? await plexApi.getMetadataBatch([
            ...new Set(
              activeSeasons
                .map((season) => season.parentRatingKey)
                .filter((key): key is string => !!key)
            ),
          ])
        : undefined;
    const seasonShowTmdbIds = new Map<string, number | undefined>();
    if (seerrResult.status === 'ok' && parentShows) {
      for (const key of parentShows.keys()) {
        const show = this.showTmdbIdFrom(parentShows, key);
        if (show) seasonShowTmdbIds.set(key, show.tmdbId);
      }
    }
    // The same Sonarr status the season pass gives these seasons, or this pass undoes it
    const showSonarrContexts = new Map<
      string,
      Partial<OverlayRenderContext> | undefined
    >();
    for (const [key, show] of parentShows ?? []) {
      showSonarrContexts.set(
        key,
        await inheritedSonarrContext(
          show.Guid,
          seasonRequiredContextFields,
          this.sonarrSeriesCache
        )
      );
    }

    this.updateProgress(libraryId, (p) => {
      p.totalItems += activeSeasons.length;
      p.targetProgress.season.totalItems += activeSeasons.length;
    });

    for (const meta of activeSeasons) {
      if (checkCancelled && checkCancelled()) {
        const progress = this.runningLibraries.get(libraryId);
        if (progress) {
          progress.state = 'cancelling';
        }

        logger.info('Overlay application cancelled during season subpass', {
          label: 'OverlayLibrary',
          libraryId,
          processedItems: progress?.currentItem || 0,
        });

        if (progress) {
          progress.state = 'cancelled';
          progress.completedAt = Date.now();
        }

        return { activeSeasonKeys, resolutionComplete, cancelled: true };
      }

      // Display only. The item below keeps Plex's bare season title ("Season 1")
      // so the `{title}` overlay variable, and the hash computed over it, stay
      // exactly what Plex reports.
      const displayTitle = meta.parentTitle
        ? `${meta.parentTitle} - ${meta.title}`
        : meta.title;

      this.updateProgress(libraryId, (p) => {
        p.currentTitle = displayTitle;
        p.currentTarget = 'season';
      });

      const showUnread =
        seerrResult.status === 'ok' &&
        (meta.index == null ||
          !(
            meta.parentRatingKey && seasonShowTmdbIds.has(meta.parentRatingKey)
          ));
      const showSonarrFailed =
        !!meta.parentRatingKey &&
        showSonarrContexts.has(meta.parentRatingKey) &&
        !showSonarrContexts.get(meta.parentRatingKey);
      const skipMessage = showUnread
        ? SEERR_SHOW_SKIP_MESSAGE
        : seerrResult.status === 'unreachable'
        ? SEERR_OUTAGE_SKIP_MESSAGE
        : showSonarrFailed
        ? SONARR_LOOKUP_SKIP_MESSAGE
        : undefined;
      if (skipMessage) {
        this.updateProgress(libraryId, (p) => {
          this.recordProgressOutcome(
            p,
            {
              ratingKey: meta.ratingKey,
              title: displayTitle,
              target: 'season',
            },
            'skipped',
            skipMessage
          );
        });
        continue;
      }

      try {
        if (seasonTmdbRatings?.failedRatingKeys.has(meta.ratingKey)) {
          this.updateProgress(libraryId, (p) => {
            this.recordProgressOutcome(
              p,
              {
                ratingKey: meta.ratingKey,
                title: displayTitle,
                target: 'season',
              },
              'error',
              'TMDB season rating lookup failed; artwork was left unchanged'
            );
          });
          continue;
        }

        // Guid is deliberately absent. A season's Plex Guid holds a TMDB id from
        // TMDB's season namespace, which resolves to an unrelated show on the
        // endpoints this code calls. Every TMDB and Sonarr branch downstream is
        // gated on a tmdbId, so omitting it makes them all no-op, except that
        // the season's dates are fetched by the show's id.
        const item: PlexLibraryItem = {
          ratingKey: meta.ratingKey,
          parentRatingKey: meta.parentRatingKey,
          title: meta.title,
          guid: '',
          type: 'season',
          addedAt: meta.addedAt,
          updatedAt: meta.updatedAt,
          // `index` is the season number. `parentIndex` is deliberately omitted:
          // on a season Plex sets it to the SHOW's index (1 for Season 1 and for
          // Season 6 alike), and buildRenderContext would read it as the season
          // number. Leaving it out means a missing seasonNumber rather than a
          // silently wrong one if the override below is ever dropped.
          index: meta.index,
          leafCount: meta.leafCount,
          Label: meta.Label,
          Media: [],
        };

        const result = await this.applyOverlaysToItem(
          plexApi,
          item,
          seasonTemplates,
          'show',
          libraryId,
          config.libraryName,
          collections,
          // A season is matched by its own ratingKey, never by the show-level
          // fallback, so the setting only has to be honest rather than special.
          seasonFallbackFor(config),
          // buildRenderContext reads a show item's `index` as an episode number.
          // Correct both fields here rather than withholding `index` from the item,
          // so the context says what a season actually is. `episodeNumber` must be
          // spread as an explicit undefined, not omitted, or the leaked value
          // survives the merge. contextOverrides is the last writer for these two
          // fields only because the spreads after it never set them for a season:
          // monitoringContext is tmdbId-gated and a season has no tmdbId, and a
          // season's release dates omit them.
          {
            seasonNumber: meta.index,
            episodeNumber: undefined,
            ...(seasonImdbRatings
              ? { imdbRating: seasonImdbRatings.get(meta.ratingKey) }
              : {}),
            ...(seasonTmdbRatings
              ? seasonTmdbRatings.contexts.get(meta.ratingKey)
              : {}),
            ...(seerrResult.status === 'ok' && meta.parentRatingKey
              ? seerrFieldsForItem(
                  seerrResult.index,
                  seasonShowTmdbIds.get(meta.parentRatingKey),
                  { mediaType: 'tv', seasonNumber: meta.index }
                )
              : {}),
          },
          // Falls back to this full sync's per-season episode aggregation.
          undefined,
          // Maintainerr nominated this season; if no template condition matches it,
          // leave its poster alone.
          true,
          showSonarrContexts.get(meta.parentRatingKey ?? ''),
          false,
          collectionMembership,
          false,
          undefined,
          meta.parentRatingKey && parentShows?.has(meta.parentRatingKey)
            ? parentShows.get(meta.parentRatingKey)?.Guid ?? []
            : undefined
        );

        this.updateProgress(libraryId, (p) => {
          this.recordProgressOutcome(
            p,
            {
              ratingKey: meta.ratingKey,
              title: displayTitle,
              target: 'season',
            },
            result.skipped ? 'skipped' : 'success'
          );
        });
      } catch (error) {
        this.updateProgress(libraryId, (p) => {
          this.recordProgressOutcome(
            p,
            {
              ratingKey: meta.ratingKey,
              title: displayTitle,
              target: 'season',
            },
            'error',
            error instanceof Error ? error.message : String(error)
          );
        });

        logger.error('Failed to apply overlays to season', {
          label: 'OverlayLibrary',
          libraryId,
          ratingKey: meta.ratingKey,
          seasonTitle: displayTitle,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { activeSeasonKeys, resolutionComplete, cancelled: false };
  }

  /**
   * Restore the base poster of every season this library still tracks that no
   * longer has a live Maintainerr countdown, then stop tracking it.
   *
   * Recovery data - the metadata row and the stored base poster - is destroyed
   * only on a confirmed restore or a confirmed 404. Anything ambiguous keeps
   * both and retries next run. This mirrors Maintainerr's own revertItemInternal,
   * including its refinement that an *inconclusive* existence check still
   * attempts the restore: a redundant upload is cheap, a discarded base poster is
   * permanent. The one divergence is the no-backup case, where Maintainerr stops
   * tracking and we keep the row and retry - a stuck poster is the same outcome
   * either way, and keeping the row is the only version that can still heal.
   *
   * The restore reads the stored base poster directly (see restoreSeasonBasePoster)
   * rather than re-resolving it from the live Plex poster, so a row with a stale
   * ourOverlayPosterUrl can never have its own countdown overlay mistaken for a
   * base and written back as one.
   *
   * The CALLER decides whether running this is safe at all. An empty active set
   * means "restore everything", so it must only ever be reached from a
   * configuration-driven decision, never from a data read that could come back
   * empty because Plex or Maintainerr hiccuped.
   */
  private async cleanupDepartedSeasonOverlays(
    getPlexApi: () => Promise<PlexAPI>,
    libraryId: string,
    activeSeasonKeys: Set<string>,
    checkCancelled?: () => boolean
  ): Promise<void> {
    const metadataService = (
      await import('@server/lib/metadata/MetadataTrackingService')
    ).default;

    // Every tracked season, with no filter on the poster URL fields: the row is
    // the tracking, and a row whose fields were cleared by an earlier reset still
    // owns a stored base poster that has to be collected.
    const tracked = await metadataService.getOverlaidSeasonMetadata(libraryId);
    const departed = tracked.filter(
      (row) => !activeSeasonKeys.has(row.plexItemRatingKey)
    );

    if (departed.length === 0) {
      return;
    }

    logger.info('Restoring departed season overlays', {
      label: 'MaintainerrSeasonOverlay',
      libraryId,
      trackedSeasons: tracked.length,
      departedSeasons: departed.length,
    });

    // Only now is a Plex client worth building: the common case is a library that
    // has never tracked a season and returns above after one indexed query.
    const plexApi = await getPlexApi();
    const { plexBasePosterManager } = await import(
      '@server/lib/overlays/PlexBasePosterManager'
    );

    let restored = 0;
    let untracked = 0;
    let deferred = 0;
    let mismatched = 0;

    for (const row of departed) {
      const ratingKey = row.plexItemRatingKey;

      if (checkCancelled?.()) {
        logger.info('Season overlay cleanup cancelled', {
          label: 'MaintainerrSeasonOverlay',
          libraryId,
          restored,
          untracked,
          deferred,
          mismatched,
          remaining:
            departed.length - restored - untracked - deferred - mismatched,
        });
        return;
      }

      try {
        const existence = await plexApi.getMetadataSafe(ratingKey);
        const decision = classifySeasonCleanupAction(existence, libraryId);

        if (decision.action === 'untrack') {
          // Confirmed gone from Plex. Nothing to restore it onto, and nothing
          // will ever ask again, so the recovery data goes too.
          await plexBasePosterManager.deleteStoredBasePoster(
            libraryId,
            ratingKey
          );
          await metadataService.deleteItemMetadata(ratingKey);
          untracked++;

          logger.info(
            'Season no longer in Plex - stopped tracking its overlay',
            {
              label: 'MaintainerrSeasonOverlay',
              libraryId,
              ratingKey,
            }
          );
          continue;
        }

        if (decision.action === 'mismatch') {
          mismatched++;
          logger.warn(
            'Tracked season ratingKey no longer resolves to this season - skipping restore',
            {
              label: 'MaintainerrSeasonOverlay',
              libraryId,
              ratingKey,
              foundType: decision.foundType,
              foundLibrarySectionID: decision.foundLibrarySectionID,
            }
          );
          continue;
        }

        // Restore, including on an ambiguous existence check. This throws on any
        // failure of the critical path, landing in the catch below with the row
        // and the stored poster both intact.
        await restoreSeasonBasePoster(
          plexApi,
          libraryId,
          ratingKey,
          decision.title
        );

        // The upload succeeded, so Plex now holds the base poster and the stored
        // copy is no longer the only one. Delete the file BEFORE the row: it
        // throws on a real IO error, and a surviving file with no row would let a
        // stale base be baked into a future overlay via the first-time path.
        // The reverse order would trade that for a silently wrong poster, which
        // is the worse failure.
        await plexBasePosterManager.deleteStoredBasePoster(
          libraryId,
          ratingKey
        );

        try {
          await metadataService.deleteItemMetadata(ratingKey);
        } catch (rowError) {
          // The only unrecoverable ordering branch: poster restored, backup gone,
          // row still here. Every later run will attempt a restore that can no
          // longer find a backup and defer forever. Nothing is wrong on Plex - the
          // season already has its base poster - but the row needs a human. Say so
          // loudly rather than leaving an unexplained warn on every run.
          logger.error(
            'Season poster restored and its stored base poster deleted, but the tracked row could not be removed - delete it by hand or cleanup will defer on it every run',
            {
              label: 'MaintainerrSeasonOverlay',
              libraryId,
              ratingKey,
              error:
                rowError instanceof Error ? rowError.message : String(rowError),
            }
          );
          throw rowError;
        }

        restored++;
      } catch (error) {
        deferred++;
        logger.warn(
          'Failed to restore departed season overlay - keeping recovery data to retry next run',
          {
            label: 'MaintainerrSeasonOverlay',
            libraryId,
            ratingKey,
            error: error instanceof Error ? error.message : String(error),
          }
        );
      }
    }

    logger.info('Season overlay cleanup complete', {
      label: 'MaintainerrSeasonOverlay',
      libraryId,
      restored,
      untracked,
      deferred,
      mismatched,
    });
  }

  /**
   * Run episode media scan for a show library and store aggregated results.
   * Always fetches the lightweight episode list to detect new/changed/deleted episodes.
   * Only fetches stream-level detail for stale entries when HDR/DV fields are needed.
   */
  private async runEpisodeScan(
    plexApi: PlexAPI,
    libraryId: string,
    requiredContextFields: Set<string>,
    showPosterContextFields: Set<string>,
    retainShowEpisodes = false
  ): Promise<void> {
    const { PlexEpisodeMediaScanner, resolveFetchedEpisodeDetail } =
      await import('./PlexEpisodeMediaScanner');
    const {
      EpisodeMediaAggregator,
      mergedAddedAt,
      mergedResolution,
      mergedVersionCount,
      needsAddedAtResave,
      needsIdentityResave,
      needsResolutionResave,
      needsVersionCountResave,
      withFreshIdentity,
    } = await import('./EpisodeMediaAggregator');
    const { EpisodeMediaCacheService, keepCachedDetail } = await import(
      './EpisodeMediaCacheService'
    );

    const needsStreamDetail =
      requiredContextFields.has('hdr') ||
      requiredContextFields.has('dolbyVision') ||
      requiredContextFields.has('dolbyVisionProfile') ||
      requiredContextFields.has('bitDepth') ||
      requiredContextFields.has('colorTrc') ||
      requiredContextFields.has('episodeHdrCount') ||
      requiredContextFields.has('episodeHdrPercent') ||
      requiredContextFields.has('episodeDvCount') ||
      requiredContextFields.has('episodeDvPercent') ||
      // Show posters only: episode templates read their own streams, so an
      // episode Audio Codec badge must not pull stream detail library-wide.
      showPosterContextFields.has('audioProfile') ||
      showPosterContextFields.has('hdr10Plus');

    const settings = getSettings();
    const serverId = settings.plex?.machineId || 'default';

    const cacheService = new EpisodeMediaCacheService();
    const scanner = new PlexEpisodeMediaScanner(plexApi);

    // Always fetch lightweight episode list to detect new/changed/deleted episodes
    const freshLightweight = await scanner.scanLibraryEpisodes(
      libraryId,
      false
    );

    const { episodes: cachedEpisodes } = await cacheService.getCachedEpisodes(
      serverId,
      libraryId
    );

    // Compare against cache to find stale/missing entries
    const staleKeys = cacheService.getStaleRatingKeys(
      cachedEpisodes,
      freshLightweight
    );
    const cachedByKey = new Map(cachedEpisodes.map((c) => [c.ratingKey, c]));
    const currentKeys = new Set(freshLightweight.map((e) => e.ratingKey));

    const detailKeys = needsStreamDetail
      ? cacheService.getKeysNeedingStreamDetail(
          cachedEpisodes,
          freshLightweight
        )
      : new Set<string>();

    // Previous value comes from the cached row, so an omitted fresh addedAt keeps it.
    const freshAddedAtByKey = new Map(
      freshLightweight.map((ep) => [ep.ratingKey, ep.addedAt])
    );
    const freshVersionCountByKey = new Map(
      freshLightweight.map((ep) => [ep.ratingKey, ep.versionCount])
    );
    const freshResolutionByKey = new Map(
      freshLightweight.map((ep) => [ep.ratingKey, ep.resolution])
    );
    const freshByKey = new Map(
      freshLightweight.map((ep) => [ep.ratingKey, ep])
    );
    const withFreshFields = (eps: EpisodeMediaInfo[]): EpisodeMediaInfo[] =>
      eps.map((ep) => ({
        ...withFreshIdentity(ep, freshByKey.get(ep.ratingKey)),
        addedAt: mergedAddedAt(
          ep.ratingKey,
          cachedByKey.get(ep.ratingKey)?.addedAt ?? ep.addedAt,
          freshAddedAtByKey
        ),
        versionCount: mergedVersionCount(
          ep.ratingKey,
          ep.versionCount,
          freshVersionCountByKey
        ),
      }));
    const refreshResolution = (
      ep: EpisodeMediaInfo,
      cached: EpisodeMediaInfo
    ): EpisodeMediaInfo => ({
      ...ep,
      resolution: mergedResolution(
        ep.ratingKey,
        cached.resolution,
        freshResolutionByKey
      ),
    });

    let episodes: EpisodeMediaInfo[];

    if (
      staleKeys.size === 0 &&
      detailKeys.size === 0 &&
      cachedEpisodes.length >= freshLightweight.length
    ) {
      // All episodes are cached and fresh — filter to current episodes only
      episodes = withFreshFields(
        cachedEpisodes
          .filter((c) => currentKeys.has(c.ratingKey))
          .map((c) => refreshResolution(c, c))
      );
      logger.info('Using cached episode media data', {
        label: 'EpisodeScanner',
        libraryId,
        cachedCount: episodes.length,
      });

      // One-off resave: this branch never saves, so a changed or removed
      // addedAt (media otherwise unchanged) would never reach the cache.
      // Compare against the MERGED values in `episodes`, not the raw fresh
      // scan - an omission-preserved value must not look like a change.
      const mergedAddedAtByKey = new Map(
        episodes.map((e) => [e.ratingKey, e.addedAt])
      );
      const mergedVersionCountByKey = new Map(
        episodes.map((e) => [e.ratingKey, e.versionCount])
      );
      const mergedResolutionByKey = new Map(
        episodes.map((e) => [e.ratingKey, e.resolution])
      );
      if (
        needsIdentityResave(cachedEpisodes, freshByKey, currentKeys) ||
        needsAddedAtResave(cachedEpisodes, mergedAddedAtByKey, currentKeys) ||
        needsResolutionResave(
          cachedEpisodes,
          mergedResolutionByKey,
          currentKeys
        ) ||
        needsVersionCountResave(
          cachedEpisodes,
          mergedVersionCountByKey,
          currentKeys
        )
      ) {
        await cacheService.saveEpisodes(serverId, libraryId, episodes);
        logger.info(
          'Resaved episode addedAt, resolution and version count into cache',
          {
            label: 'EpisodeScanner',
            libraryId,
            count: episodes.length,
          }
        );
      }
    } else if (detailKeys.size > 0) {
      const keysToFetch = [...detailKeys];
      const batchStartTime = Date.now();
      const batchMetadata = await plexApi.getMetadataBatch(keysToFetch);
      logger.info('Batch metadata fetch complete', {
        label: 'EpisodeScanner',
        libraryId,
        requested: keysToFetch.length,
        batchSize: batchMetadata.size,
        durationMs: Date.now() - batchStartTime,
      });

      // Merge: reuse cached rows for fresh entries, and apply the freshly
      // fetched stream detail (or lack of it) for stale / detail-upgrade
      // entries. resolveFetchedEpisodeDetail owns the per-row hasStreamDetail
      // decision so an empty or missing stream can't masquerade as detailed.
      episodes = withFreshFields(
        freshLightweight.map((ep) => {
          if (!detailKeys.has(ep.ratingKey) && cachedByKey.has(ep.ratingKey)) {
            const cached = cachedByKey.get(ep.ratingKey)!;
            return refreshResolution(cached, cached);
          }
          const resolved = resolveFetchedEpisodeDetail(
            ep,
            batchMetadata.get(ep.ratingKey)
          );
          return resolved.resolution === UNKNOWN_RESOLUTION
            ? refreshResolution(resolved, cachedByKey.get(ep.ratingKey) ?? ep)
            : resolved;
        })
      );

      await cacheService.saveEpisodes(serverId, libraryId, episodes);
    } else {
      // No stream detail needed — use lightweight data
      episodes = withFreshFields(
        keepCachedDetail(freshLightweight, cachedByKey, staleKeys).map((ep) => {
          const cached = cachedByKey.get(ep.ratingKey);
          return cached && !staleKeys.has(ep.ratingKey)
            ? refreshResolution(ep, cached)
            : ep;
        })
      );
      if (staleKeys.size > 0) {
        await cacheService.saveEpisodes(serverId, libraryId, episodes);
      }
    }

    // Authoritative scan only, and only once the save above has succeeded.
    // A truncated or empty listing must not read as "everything was deleted".
    const listComplete =
      !scanner.listTruncated &&
      currentKeys.size + (scanner.trailerRatingKeys?.length ?? 0) > 0;
    if (!listComplete && cachedEpisodes.length > 0) {
      logger.warn('Skipping removal of deleted episodes from cache', {
        label: 'EpisodeScanner',
        libraryId,
        truncated: !!scanner.listTruncated,
        listed: currentKeys.size,
      });
    }
    const trailerKeys = new Set(scanner.trailerRatingKeys ?? []);
    const candidateKeys = listComplete
      ? cachedEpisodes
          .map((c) => c.ratingKey)
          .filter((key) => !currentKeys.has(key) && !trailerKeys.has(key))
          .slice(0, OverlayLibraryService.MAX_ABSENT_CHECKS)
      : [];
    const confirmedGone: string[] = [];
    for (const key of candidateKeys) {
      if ((await plexApi.getMetadataSafe(key)).status === 'not_found') {
        confirmedGone.push(key);
      }
    }
    await cacheService.deleteEpisodes(serverId, libraryId, [
      ...trailerKeys,
      ...confirmedGone,
    ]);
    if (confirmedGone.length > 0) {
      logger.info('Removed deleted episodes from episode media cache', {
        label: 'EpisodeScanner',
        libraryId,
        count: confirmedGone.length,
      });
    }
    await cacheService.cleanExpired(serverId, libraryId);

    const aggregator = new EpisodeMediaAggregator();
    const aggregated = aggregator.aggregateByShowAndSeason(
      episodes,
      retainShowEpisodes
    );

    this.aggregatedMediaByLibrary.set(libraryId, aggregated);
    // Fresh authoritative data written; drop the collection-path memo so it
    // re-reads the updated cache on its next call.
    this.aggregatedMediaCacheMemo.delete(libraryId);

    logger.info('Episode media aggregation complete', {
      label: 'EpisodeScanner',
      libraryId,
      episodeCount: episodes.length,
      entryCount: aggregated.size,
    });
  }

  /**
   * Load per-show episode media aggregation from the persisted cache without
   * re-scanning Plex. Used by the collection / quick-sync overlay path so
   * show-level quality badges survive background syncs (the symptom of #32).
   *
   * Design notes / trade-offs vs. the full runEpisodeScan path:
   * - No Plex API calls: reads only the cache runEpisodeScan already wrote. The
   *   result is memoised per library (short TTL, plus invalidation whenever
   *   runEpisodeScan rewrites the cache) so the many per-collection calls in one
   *   sync cycle don't each re-query and re-aggregate the whole library.
   * - Does NOT mutate the shared aggregatedMediaByLibrary map; the caller passes
   *   the returned map straight to applyOverlaysToItem, so it cannot race a
   *   concurrent full library scan writing that map.
   * - Reflects the cache as of the last scan. It does not re-filter to
   *   currently-existing episodes, so an episode deleted from Plex can still
   *   count toward a badge until the next full overlay run removes its row. Resolution
   *   comes from the lightweight scan and is correct immediately; HDR/DV only
   *   become correct once a full scan has written stream detail. Both windows
   *   close at the next runEpisodeScan.
   * - Returns undefined when the cache is empty (e.g. before the first scan), in
   *   which case items fall back to base context exactly as before.
   */
  async getAggregatedMediaFromCache(
    libraryId: string,
    retainShowEpisodes = false
  ): Promise<Map<string, AggregatedMediaInfo> | undefined> {
    const memo = this.aggregatedMediaCacheMemo.get(libraryId);
    if (
      memo &&
      memo.retainShowEpisodes === retainShowEpisodes &&
      Date.now() - memo.at < OverlayLibraryService.AGGREGATION_MEMO_TTL_MS
    ) {
      return memo.aggregated;
    }

    const { EpisodeMediaAggregator } = await import('./EpisodeMediaAggregator');
    const { EpisodeMediaCacheService } = await import(
      './EpisodeMediaCacheService'
    );

    const settings = getSettings();
    const serverId = settings.plex?.machineId || 'default';

    const cacheService = new EpisodeMediaCacheService();
    const { episodes } = await cacheService.getCachedEpisodes(
      serverId,
      libraryId
    );

    const aggregated =
      episodes.length === 0
        ? undefined
        : new EpisodeMediaAggregator().aggregateByShowAndSeason(
            episodes,
            retainShowEpisodes
          );

    this.aggregatedMediaCacheMemo.set(libraryId, {
      at: Date.now(),
      retainShowEpisodes,
      aggregated,
    });

    if (aggregated) {
      logger.info('Loaded episode media aggregation from cache', {
        label: 'OverlayLibrary',
        libraryId,
        episodeCount: episodes.length,
        entryCount: aggregated.size,
      });
    }

    return aggregated;
  }
}

export const overlayLibraryService = new OverlayLibraryService();
