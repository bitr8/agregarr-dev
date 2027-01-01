import PlexAPI from '@server/api/plexapi';
import {
  canonicaliseLegacy,
  nextRunAfter,
  reconcileSchedule,
  toSpec,
  type ScheduleSpec,
} from '@server/lib/collections/schedule/syncSchedule';
import type {
  CollectionConfig,
  CustomSyncSchedule,
  MultiSourceCombineMode,
  MultiSourceType,
} from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import schedule from 'node-schedule';
import { collectionSyncService } from './CollectionSyncService';

const WAKE_CAP_MS = 60 * 60 * 1000;

interface IndividualCollectionJob {
  collectionId: string;
  specKey: string;
  spec: ScheduleSpec;
  anchorAt?: string;
  due: Date | null;
  timer?: NodeJS.Timeout;
  cronJob?: schedule.Job;
  gen: number;
}

interface DesiredJob {
  spec: ScheduleSpec;
  anchorAt?: string;
  key: string;
}

interface QueuedCollectionSync {
  collectionId: string;
  collectionName: string;
  libraryId: string;
  priority: number; // Lower numbers = higher priority
  scheduledAt: Date;
}

interface LibraryQueue {
  libraryId: string;
  running: boolean;
  queue: QueuedCollectionSync[];
  currentCollection?: string;
  currentCollectionId?: string;
  rerun?: Set<string>;
}

interface ApiWaitingItem {
  collectionId: string;
  collectionName: string;
  libraryId: string;
  resolve: () => void;
  scheduledAt: Date;
}

interface ApiQueue {
  apiType: string;
  inUse: boolean;
  waitingQueue: ApiWaitingItem[];
}

/**
 * IndividualCollectionScheduler - Manages custom sync schedules for collections
 *
 * Preset schedules are one-shot timers (capped at one hour) computed from a
 * persisted anchor; custom cron schedules use recurring node-schedule jobs.
 */
export class IndividualCollectionScheduler {
  private static jobs: Map<string, IndividualCollectionJob> = new Map();
  private static initialized = false;
  private static genCounter = 0;
  private static libraryQueues: Map<string, LibraryQueue> = new Map();
  private static fullSyncRunning = false;
  private static apiQueues: Map<string, ApiQueue> = new Map();
  // Syncs started from a collection's sync button run outside the library queues
  private static manualSyncs: Set<Promise<unknown>> = new Set();

  private static desired(
    sched: CustomSyncSchedule | undefined
  ): DesiredJob | null {
    const spec = toSpec(sched);
    if (!spec) return null;
    if (spec.kind === 'cron') {
      return { spec, key: JSON.stringify([spec, null]) };
    }
    if (!sched?.anchorAt) return null;
    return {
      spec,
      anchorAt: sched.anchorAt,
      key: JSON.stringify([spec, sched.anchorAt]),
    };
  }

  /**
   * Give every enabled preset schedule an anchor; never triggers a sync
   */
  public static ensureAnchors(now: Date): number {
    const settings = getSettings();
    const configs = settings.plex.collectionConfigs || [];
    let changed = 0;
    const next = configs.map((c) => {
      try {
        const current = c.customSyncSchedule;
        if (!current?.enabled) return c;
        const canonical = canonicaliseLegacy(current);
        const spec = toSpec(canonical);
        if (!spec || spec.kind === 'cron') return c;
        const { schedule: reconciled } = reconcileSchedule(
          canonical,
          canonical,
          now,
          c.id,
          'past'
        );
        const keys = new Set([
          ...Object.keys(current),
          ...Object.keys(reconciled),
        ]);
        const same = [...keys].every(
          (k) =>
            (current as unknown as Record<string, unknown>)[k] ===
            (reconciled as unknown as Record<string, unknown>)[k]
        );
        if (same) return c;
        changed++;
        return { ...c, customSyncSchedule: reconciled };
      } catch (error) {
        logger.warn(`Could not seed schedule anchor for ${c.id}: ${error}`, {
          label: 'Individual Collection Scheduler',
          collectionId: c.id,
        });
        return c;
      }
    });
    if (changed > 0) {
      settings.plex.collectionConfigs = next;
      settings.save();
      logger.info(`Seeded schedule anchors for ${changed} collections`, {
        label: 'Individual Collection Scheduler',
        changed,
      });
    }
    return changed;
  }

  /**
   * Initialize the scheduler by setting up jobs for existing collections
   */
  public static async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    try {
      try {
        this.ensureAnchors(new Date());
      } catch (error) {
        logger.error(`Failed to seed schedule anchors: ${error}`, {
          label: 'Individual Collection Scheduler',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      this.reconcileJobs();
      this.initialized = true;

      logger.info('IndividualCollectionScheduler initialized successfully', {
        label: 'Individual Collection Scheduler',
        activeJobs: this.jobs.size,
      });
    } catch (error) {
      logger.error(
        `Failed to initialize IndividualCollectionScheduler: ${error}`,
        {
          label: 'Individual Collection Scheduler',
          error: error instanceof Error ? error.message : String(error),
        }
      );
    }
  }

  public static async refreshAllJobs(): Promise<void> {
    this.reconcileJobs();
  }

  /**
   * Diff the jobs against current configs: arm new or changed schedules,
   * cancel removed ones, leave unchanged ones alone. Synchronous on purpose.
   */
  public static reconcileJobs(now: Date = new Date()): void {
    const configs = getSettings().plex.collectionConfigs || [];
    const wanted = new Map<string, DesiredJob>();
    for (const c of configs) {
      try {
        const d = this.desired(c.customSyncSchedule);
        if (d) wanted.set(c.id, d);
      } catch (error) {
        logger.warn(`Ignoring malformed schedule for ${c.id}: ${error}`, {
          label: 'Individual Collection Scheduler',
          collectionId: c.id,
        });
      }
    }

    for (const id of [...this.jobs.keys()]) {
      if (!wanted.has(id)) this.cancelCollectionSync(id);
    }

    for (const [id, d] of wanted) {
      const existing = this.jobs.get(id);
      if (existing && existing.specKey === d.key) continue;
      if (existing) this.cancelCollectionSync(id);
      this.armNew(id, d, now);
    }
  }

  private static armNew(id: string, d: DesiredJob, now: Date): void {
    const entry: IndividualCollectionJob = {
      collectionId: id,
      specKey: d.key,
      spec: d.spec,
      anchorAt: d.anchorAt,
      due: null,
      gen: ++this.genCounter,
    };

    try {
      if (d.spec.kind === 'cron') {
        const job = schedule.scheduleJob(d.spec.expr, () => {
          void this.queueCollectionSync(id);
        });
        if (!job) throw new Error('Failed to create scheduled job');
        entry.cronJob = job;
        this.jobs.set(id, entry);
        logger.info('Scheduled individual collection sync (cron)', {
          label: 'Individual Collection Scheduler',
          collectionId: id,
          cronExpression: d.spec.expr,
        });
        return;
      }

      const due = nextRunAfter(d.spec, d.anchorAt as string, now);
      if (!due) throw new Error('No next run could be computed');
      entry.due = due;
      this.jobs.set(id, entry);
      this.armTimer(entry);
      logger.info('Scheduled individual collection sync', {
        label: 'Individual Collection Scheduler',
        collectionId: id,
        anchorAt: d.anchorAt,
        due: due.toISOString(),
      });
    } catch (error) {
      logger.error(`Failed to schedule collection sync for ${id}: ${error}`, {
        label: 'Individual Collection Scheduler',
        collectionId: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private static armTimer(entry: IndividualCollectionJob): void {
    const delay = Math.min(
      Math.max((entry.due as Date).getTime() - Date.now(), 0),
      WAKE_CAP_MS
    );
    entry.timer = setTimeout(
      () => this.onWake(entry.collectionId, entry.gen),
      delay
    );
  }

  private static onWake(id: string, gen: number): void {
    const entry = this.jobs.get(id);
    if (!entry || entry.gen !== gen || !entry.due) return;

    const now = new Date();
    const config = (getSettings().plex.collectionConfigs || []).find(
      (c) => c.id === id
    );
    const desired = this.desired(config?.customSyncSchedule);
    if (!desired) {
      this.cancelCollectionSync(id);
      return;
    }
    if (desired.key !== entry.specKey) {
      this.reconcileJobs(now);
      return;
    }
    if (now.getTime() < entry.due.getTime()) {
      this.armTimer(entry);
      return;
    }

    const next = nextRunAfter(entry.spec, entry.anchorAt as string, now);
    if (!next) {
      this.cancelCollectionSync(id);
      return;
    }
    entry.due = next;
    this.armTimer(entry);
    void this.queueCollectionSync(id);
  }

  /**
   * The only immediate-sync entry point: used by routes after a save
   */
  public static syncNowOnce(collectionId: string): Promise<void> {
    return this.queueCollectionSync(collectionId, true);
  }

  /**
   * Cancel individual sync for a collection
   */
  public static cancelCollectionSync(collectionId: string): void {
    const existingJob = this.jobs.get(collectionId);
    if (existingJob) {
      if (existingJob.timer) clearTimeout(existingJob.timer);
      existingJob.cronJob?.cancel();
      existingJob.gen = -1;
      this.jobs.delete(collectionId);

      logger.info(`Cancelled individual collection sync`, {
        label: 'Individual Collection Scheduler',
        collectionId,
      });
    }
  }

  /**
   * Track a sync started from a collection's sync button until it settles,
   * so a full sync waits for it like a queued one
   */
  public static trackManualSync(sync: Promise<unknown>): void {
    this.manualSyncs.add(sync);
    const settle = () => this.manualSyncs.delete(sync);
    sync.then(settle, settle);
  }

  public static get manualSyncCount(): number {
    return this.manualSyncs.size;
  }

  /**
   * True while a queued, scheduled or button-started individual sync is pending or running
   */
  public static anyIndividualSyncRunning(): boolean {
    return (
      this.manualSyncs.size > 0 ||
      Array.from(this.libraryQueues.values()).some(
        (queue) => queue.running || queue.queue.length > 0
      )
    );
  }

  /**
   * Set full sync running status to prevent individual syncs
   */
  public static setFullSyncRunning(running: boolean): void {
    this.fullSyncRunning = running;
    logger.debug(
      `Full sync status changed: ${running ? 'running' : 'stopped'}`,
      {
        label: 'Individual Collection Scheduler',
      }
    );
  }

  /**
   * Check if full sync is currently running
   */
  public static isFullSyncRunning(): boolean {
    return this.fullSyncRunning;
  }

  /**
   * Wait for API to become available, then acquire lock
   */
  public static async waitForApiAccess(
    apiType: string,
    collectionId: string,
    collectionName: string,
    libraryId: string
  ): Promise<void> {
    return new Promise((resolve) => {
      // Get or create API queue
      let apiQueue = this.apiQueues.get(apiType);
      if (!apiQueue) {
        apiQueue = {
          apiType,
          inUse: false,
          waitingQueue: [],
        };
        this.apiQueues.set(apiType, apiQueue);
      }

      // If API is not in use, acquire it immediately
      if (!apiQueue.inUse) {
        apiQueue.inUse = true;
        logger.debug(`API acquired immediately: ${apiType}`, {
          label: 'Individual Collection Scheduler',
          apiType,
          collectionId,
          collectionName,
        });
        resolve();
        return;
      }

      // API is in use, add to waiting queue
      const waitingItem: ApiWaitingItem = {
        collectionId,
        collectionName,
        libraryId,
        resolve,
        scheduledAt: new Date(),
      };

      apiQueue.waitingQueue.push(waitingItem);

      logger.info(
        `Collection waiting for API access: ${collectionName} (${apiType} API, position ${apiQueue.waitingQueue.length} in queue)`,
        {
          label: 'Individual Collection Scheduler',
          apiType,
          collectionId,
          collectionName,
          queuePosition: apiQueue.waitingQueue.length,
        }
      );
    });
  }

  /**
   * Release API and process next item in waiting queue
   */
  public static releaseApiAccess(apiType: string): void {
    const apiQueue = this.apiQueues.get(apiType);
    if (!apiQueue) {
      return;
    }

    // Process next waiting item
    const nextItem = apiQueue.waitingQueue.shift();
    if (nextItem) {
      logger.info(
        `API access granted to next waiting collection: ${nextItem.collectionName} (${apiType} API)`,
        {
          label: 'Individual Collection Scheduler',
          apiType,
          collectionId: nextItem.collectionId,
          collectionName: nextItem.collectionName,
          waitingQueueRemaining: apiQueue.waitingQueue.length,
        }
      );
      // Keep API in use for the next item
      nextItem.resolve();
    } else {
      // No more waiting items, release the API
      apiQueue.inUse = false;
      logger.debug(`API released: ${apiType}`, {
        label: 'Individual Collection Scheduler',
        apiType,
      });
    }
  }

  /**
   * Check if an API is currently in use
   */
  public static isApiInUse(apiType: string): boolean {
    const apiQueue = this.apiQueues.get(apiType);
    return apiQueue?.inUse || false;
  }

  /**
   * Get all APIs currently in use
   */
  public static getApisInUse(): string[] {
    return Array.from(this.apiQueues.entries())
      .filter(([, queue]) => queue.inUse)
      .map(([apiType]) => apiType);
  }

  /**
   * Get API queue status for debugging
   */
  public static getApiQueuesStatus(): {
    apiType: string;
    inUse: boolean;
    waitingCount: number;
    waitingCollections: string[];
  }[] {
    return Array.from(this.apiQueues.entries()).map(([apiType, queue]) => ({
      apiType,
      inUse: queue.inUse,
      waitingCount: queue.waitingQueue.length,
      waitingCollections: queue.waitingQueue.map((item) => item.collectionName),
    }));
  }

  /**
   * Queue a collection for sync with collision detection and library-based queuing
   */
  private static async queueCollectionSync(
    collectionId: string,
    rerunIfRunning = false
  ): Promise<void> {
    try {
      // Get collection configuration
      const settings = getSettings();
      const collectionConfig = settings.plex.collectionConfigs?.find(
        (config) => config.id === collectionId
      );

      if (!collectionConfig) {
        logger.warn(
          `Collection config not found for queued sync: ${collectionId}`,
          {
            label: 'Individual Collection Scheduler',
            collectionId,
          }
        );
        this.cancelCollectionSync(collectionId);
        return;
      }

      // Note: API lock is acquired in processLibraryQueue() just before execution,
      // not here. Acquiring it here causes deadlock when scheduled sync triggers
      // during full sync (both waiting on same lock).

      const libraryId = collectionConfig.libraryId;

      // Get or create library queue
      let libraryQueue = this.libraryQueues.get(libraryId);
      if (!libraryQueue) {
        libraryQueue = {
          libraryId,
          running: false,
          queue: [],
        };
        this.libraryQueues.set(libraryId, libraryQueue);
      }

      if (!collectionConfig.customSyncSchedule?.enabled) {
        return;
      }

      // Check if this collection is already queued or currently running
      const alreadyQueued =
        libraryQueue.currentCollectionId === collectionId ||
        libraryQueue.queue.some((item) => item.collectionId === collectionId);

      if (alreadyQueued) {
        if (
          rerunIfRunning &&
          libraryQueue.currentCollectionId === collectionId
        ) {
          (libraryQueue.rerun ??= new Set()).add(collectionId);
        }
        logger.debug(
          `Collection already queued for sync: ${collectionConfig.name}`,
          {
            label: 'Individual Collection Scheduler',
            collectionId,
            libraryId,
          }
        );
        return;
      }

      // Add to queue
      const queuedSync: QueuedCollectionSync = {
        collectionId,
        collectionName: collectionConfig.name,
        libraryId,
        priority: Date.now(), // FIFO ordering
        scheduledAt: new Date(),
      };

      libraryQueue.queue.push(queuedSync);
      libraryQueue.queue.sort((a, b) => a.priority - b.priority);

      // Log differently if queuing during main sync
      if (this.fullSyncRunning) {
        logger.info(
          `Queued collection sync (will process after main sync completes): ${collectionConfig.name} (queue position: ${libraryQueue.queue.length})`,
          {
            label: 'Individual Collection Scheduler',
            collectionId,
            libraryId,
            queueSize: libraryQueue.queue.length,
            deferredUntilMainSyncComplete: true,
          }
        );
      } else {
        logger.info(
          `Queued collection sync: ${collectionConfig.name} (queue position: ${libraryQueue.queue.length})`,
          {
            label: 'Individual Collection Scheduler',
            collectionId,
            libraryId,
            queueSize: libraryQueue.queue.length,
          }
        );
      }

      // Process queue for this library if not already running
      await this.processLibraryQueue(libraryId);
    } catch (error) {
      logger.error(
        `Failed to queue collection sync for ${collectionId}: ${error}`,
        {
          label: 'Individual Collection Scheduler',
          collectionId,
          error: error instanceof Error ? error.message : String(error),
        }
      );
    }
  }

  /**
   * Process the queue for a specific library
   */
  private static async processLibraryQueue(libraryId: string): Promise<void> {
    const libraryQueue = this.libraryQueues.get(libraryId);
    if (
      !libraryQueue ||
      libraryQueue.running ||
      libraryQueue.queue.length === 0
    ) {
      return;
    }

    libraryQueue.running = true;

    try {
      while (!this.fullSyncRunning) {
        const nextSync = libraryQueue.queue.shift();
        if (!nextSync) {
          // Queue is empty
          break;
        }

        libraryQueue.currentCollection = nextSync.collectionName;
        libraryQueue.currentCollectionId = nextSync.collectionId;

        // Acquire API lock here, just before execution, not at queue time.
        // This prevents deadlock when scheduled sync triggers during full sync.
        const settings = getSettings();
        const collectionConfig = settings.plex.collectionConfigs?.find(
          (config) => config.id === nextSync.collectionId
        );

        if (!collectionConfig) {
          logger.warn(
            `Collection config not found during queue processing: ${nextSync.collectionId}`,
            {
              label: 'Individual Collection Scheduler',
              collectionId: nextSync.collectionId,
            }
          );
          libraryQueue.rerun?.delete(nextSync.collectionId);
          libraryQueue.currentCollectionId = undefined;
          continue;
        }

        if (!collectionConfig.customSyncSchedule?.enabled) {
          libraryQueue.rerun?.delete(nextSync.collectionId);
          libraryQueue.currentCollectionId = undefined;
          continue;
        }

        const apiType = collectionConfig.type;
        await this.waitForApiAccess(
          apiType,
          nextSync.collectionId,
          nextSync.collectionName,
          nextSync.libraryId
        );

        const stillEnabled = getSettings().plex.collectionConfigs?.find(
          (config) => config.id === nextSync.collectionId
        )?.customSyncSchedule?.enabled;
        if (!stillEnabled) {
          this.releaseApiAccess(apiType);
          libraryQueue.rerun?.delete(nextSync.collectionId);
          libraryQueue.currentCollectionId = undefined;
          continue;
        }

        logger.info(
          `Processing queued collection sync: ${nextSync.collectionName} (${libraryQueue.queue.length} remaining in queue)`,
          {
            label: 'Individual Collection Scheduler',
            collectionId: nextSync.collectionId,
            libraryId,
            queueRemaining: libraryQueue.queue.length,
          }
        );

        await this.executeCollectionSync(nextSync.collectionId, apiType);
        libraryQueue.currentCollectionId = undefined;

        if (libraryQueue.rerun?.delete(nextSync.collectionId)) {
          libraryQueue.queue.push({ ...nextSync, priority: Date.now() });
        }

        // Brief pause between collections in the same library to prevent overwhelming Plex
        if (libraryQueue.queue.length > 0) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }

      if (this.fullSyncRunning && libraryQueue.queue.length > 0) {
        logger.info(
          `Stopping library queue processing: full sync started (${libraryQueue.queue.length} collections still queued)`,
          {
            label: 'Individual Collection Scheduler',
            libraryId,
            queueRemaining: libraryQueue.queue.length,
          }
        );
      }
    } catch (error) {
      logger.error(
        `Error processing library queue for ${libraryId}: ${error}`,
        {
          label: 'Individual Collection Scheduler',
          libraryId,
          error: error instanceof Error ? error.message : String(error),
        }
      );
    } finally {
      libraryQueue.running = false;
      libraryQueue.currentCollection = undefined;
      libraryQueue.currentCollectionId = undefined;
    }
  }

  /**
   * Execute sync for a specific collection
   */
  private static async executeCollectionSync(
    collectionId: string,
    lockedApiType: string
  ): Promise<void> {
    try {
      const settings = getSettings();
      let collectionConfig = settings.plex.collectionConfigs?.find(
        (config) => config.id === collectionId
      );

      if (!collectionConfig) {
        logger.warn(
          `Collection config not found for scheduled sync: ${collectionId}`,
          {
            label: 'Individual Collection Scheduler',
            collectionId,
          }
        );
        // Cancel the job since the collection no longer exists
        this.cancelCollectionSync(collectionId);
        return;
      }

      const apiType = collectionConfig.type;

      logger.info(
        `Executing scheduled sync for collection: ${collectionConfig.name} (API: ${apiType})`,
        {
          label: 'Individual Collection Scheduler',
          collectionId,
          collectionName: collectionConfig.name,
          apiType,
        }
      );

      // Get admin user for Plex API (same approach as full sync)
      const { getAdminUser } = await import(
        '@server/lib/collections/core/CollectionUtilities'
      );
      const admin = await getAdminUser();

      if (!admin?.plexToken) {
        throw new Error('No admin Plex token found');
      }

      const plexClient = new PlexAPI({
        plexToken: admin.plexToken,
        plexSettings: settings.plex,
      });

      const allCollections = await plexClient.getAllCollections();

      // Use shared library cache for better matching
      const { libraryCacheService } = await import('./LibraryCacheService');
      const libraryCache = await libraryCacheService.getCache(plexClient);

      const freshConfig = getSettings().plex.collectionConfigs?.find(
        (config) => config.id === collectionId
      );
      if (!freshConfig?.customSyncSchedule?.enabled) {
        logger.info(
          `Skipping scheduled sync, collection removed or disabled during prep: ${collectionId}`,
          { label: 'Individual Collection Scheduler', collectionId }
        );
        return;
      }
      if (freshConfig.type !== lockedApiType) {
        logger.info(
          `Collection source changed during prep, re-queuing under its new source: ${collectionId}`,
          { label: 'Individual Collection Scheduler', collectionId }
        );
        await this.queueCollectionSync(collectionId, true);
        return;
      }
      collectionConfig = freshConfig;

      // Determine if this is multi-source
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
      };
      const isMultiSource =
        extendedConfig.isMultiSource &&
        (extendedConfig.sources?.length ?? 0) > 0;

      let result;
      if (isMultiSource) {
        // Use multi-source orchestrator
        const { MultiSourceOrchestrator } = await import(
          './MultiSourceOrchestrator'
        );
        const orchestrator = new MultiSourceOrchestrator();

        // Convert to MultiSourceCollectionConfig format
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
            (extendedConfig.combineMode as MultiSourceCombineMode) ||
            'list_order',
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

      // Update sync status based on result (all methods save internally)
      if (result.error) {
        settings.setCollectionSyncError(collectionId, result.error);
      } else if (result.warning) {
        settings.setCollectionSyncWarning(collectionId, result.warning);
      } else {
        settings.markCollectionSynced(collectionId, 'collection');
      }

      // Sync Plex collection ordering after collection sync
      const { HubSyncService } = await import(
        '@server/lib/collections/plex/HubSyncService'
      );
      const hubSyncService = new HubSyncService();
      await hubSyncService.syncUnifiedOrdering(plexClient);

      logger.info(
        `Scheduled collection sync completed: ${collectionConfig.name}`,
        {
          label: 'Individual Collection Scheduler',
          collectionId,
          collectionName: collectionConfig.name,
          result,
        }
      );
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      logger.error(
        `Scheduled collection sync failed for ${collectionId}: ${errorMessage}`,
        {
          label: 'Individual Collection Scheduler',
          collectionId,
          error: errorMessage,
        }
      );
      const settings = getSettings();
      settings.setCollectionSyncError(collectionId, errorMessage);
    } finally {
      // Release the lock taken, even if the config was deleted or retyped mid-sync
      this.releaseApiAccess(lockedApiType);
    }
  }

  /**
   * Clear all scheduled jobs
   */
  public static clearAllJobs(): void {
    for (const id of [...this.jobs.keys()]) {
      this.cancelCollectionSync(id);
    }
  }

  /**
   * Get status of all scheduled jobs
   */
  public static getJobsStatus(): {
    collectionId: string;
    customCron?: string;
    nextRun: Date | null;
    due: Date | null;
  }[] {
    return [...this.jobs.values()].map((jobInfo) => ({
      collectionId: jobInfo.collectionId,
      customCron: jobInfo.spec.kind === 'cron' ? jobInfo.spec.expr : undefined,
      nextRun: jobInfo.due ?? jobInfo.cronJob?.nextInvocation() ?? null,
      due: jobInfo.due,
    }));
  }

  /**
   * Check if a collection has an active individual sync schedule
   */
  public static hasActiveJob(collectionId: string): boolean {
    return this.jobs.has(collectionId);
  }

  /**
   * Get status of all library queues and API locks
   */
  public static getLibraryQueuesStatus(): {
    libraryId: string;
    running: boolean;
    currentCollection?: string;
    queueSize: number;
    queuedCollections: string[];
  }[] {
    const status: {
      libraryId: string;
      running: boolean;
      currentCollection?: string;
      queueSize: number;
      queuedCollections: string[];
    }[] = [];

    for (const [libId, queue] of this.libraryQueues) {
      status.push({
        libraryId: libId,
        running: queue.running,
        currentCollection: queue.currentCollection,
        queueSize: queue.queue.length,
        queuedCollections: queue.queue.map((q) => q.collectionName),
      });
    }

    return status;
  }

  /**
   * Clear all queues (for emergency stop or restart)
   */
  public static clearAllQueues(): void {
    let totalCleared = 0;
    for (const [libraryId, queue] of this.libraryQueues) {
      const queueSize = queue.queue.length;
      totalCleared += queueSize;

      if (queueSize > 0) {
        logger.debug(
          `Clearing queue for library ${libraryId}: ${queueSize} items`,
          {
            label: 'Individual Collection Scheduler',
            libraryId,
            queueSize,
          }
        );
      }

      queue.queue = [];
      queue.rerun = undefined;
      queue.running = false;
      queue.currentCollection = undefined;
      queue.currentCollectionId = undefined;
    }

    // Clear all API queues as well
    const apiQueuesStatus = this.getApiQueuesStatus();
    let totalWaitingCleared = 0;

    for (const [apiType, apiQueue] of this.apiQueues) {
      totalWaitingCleared += apiQueue.waitingQueue.length;
      // Reject all waiting promises to prevent hanging
      for (const waitingItem of apiQueue.waitingQueue) {
        // We can't really reject them gracefully since they're waiting for resolve()
        // But clearing the queue will prevent them from ever resolving
        logger.debug(
          `Clearing waiting collection: ${waitingItem.collectionName}`,
          {
            label: 'Individual Collection Scheduler',
            apiType,
            collectionId: waitingItem.collectionId,
          }
        );
      }
    }

    this.apiQueues.clear();

    logger.info(`Cleared all individual collection queues and API queues`, {
      label: 'Individual Collection Scheduler',
      totalCleared,
      librariesCleared: this.libraryQueues.size,
      apiQueuesCleared: apiQueuesStatus.length,
      totalWaitingCleared,
    });
  }

  /**
   * Wait for individual syncs to complete before allowing full sync
   * No timeout - waits indefinitely (consistent with main sync behavior)
   * Main sync flag will cause individual syncs to exit their processing loops
   */
  public static async waitForIndividualSyncsToComplete(
    shouldStop: () => boolean = () => false,
    timeoutMs = Infinity
  ): Promise<boolean> {
    const checkInterval = 1000; // Check every second
    let lastLogTime = Date.now();
    const logIntervalMs = 10000; // Log status every 10 seconds to avoid spam
    const deadline = Date.now() + timeoutMs;

    let anyRunning = true;
    while (anyRunning) {
      if (shouldStop() || Date.now() >= deadline) return false;
      anyRunning = this.anyIndividualSyncRunning();

      if (!anyRunning) {
        logger.debug('All individual collection syncs have completed', {
          label: 'Individual Collection Scheduler',
        });
        return true;
      }

      // Log status periodically (not every second to avoid spam)
      const now = Date.now();
      if (now - lastLogTime >= logIntervalMs) {
        logger.debug('Waiting for individual collection syncs to complete...', {
          label: 'Individual Collection Scheduler',
          manualSyncs: this.manualSyncs.size,
          runningQueues: Array.from(this.libraryQueues.values())
            .filter((q) => q.running || q.queue.length > 0)
            .map((q) => ({
              libraryId: q.libraryId,
              queueSize: q.queue.length,
              running: q.running,
              currentCollection: q.currentCollection,
            })),
        });
        lastLogTime = now;
      }

      await new Promise((resolve) => setTimeout(resolve, checkInterval));
    }
    return true;
  }

  /**
   * Process all pending queues that accumulated during main sync
   * Called after main sync completes to handle collections that were queued
   */
  public static async processPendingQueues(): Promise<void> {
    const queuesWithPendingItems = Array.from(this.libraryQueues.entries())
      .filter(([, queue]) => queue.queue.length > 0 && !queue.running)
      .map(([libraryId]) => libraryId);

    if (queuesWithPendingItems.length === 0) {
      logger.debug('No pending individual collection syncs to process', {
        label: 'Individual Collection Scheduler',
      });
      return;
    }

    logger.info(
      `Processing ${queuesWithPendingItems.length} library queues with pending individual syncs`,
      {
        label: 'Individual Collection Scheduler',
        librariesWithPendingItems: queuesWithPendingItems.length,
        totalPendingCollections: Array.from(this.libraryQueues.values()).reduce(
          (sum, queue) => sum + queue.queue.length,
          0
        ),
      }
    );

    // Process each library queue with pending items
    for (const libraryId of queuesWithPendingItems) {
      try {
        await this.processLibraryQueue(libraryId);
      } catch (error) {
        logger.error(
          `Failed to process pending queue for library ${libraryId}: ${error}`,
          {
            label: 'Individual Collection Scheduler',
            libraryId,
            error: error instanceof Error ? error.message : String(error),
          }
        );
      }
    }

    logger.info('Finished processing pending individual collection syncs', {
      label: 'Individual Collection Scheduler',
    });
  }
}

// Export singleton instance
export const individualCollectionScheduler = IndividualCollectionScheduler;
