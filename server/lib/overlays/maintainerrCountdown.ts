import type {
  MaintainerrCollection,
  MaintainerrMedia,
} from '@server/api/maintainerr';
import { MaintainerrArrAction } from '@server/api/maintainerr';
import logger from '@server/logger';

/**
 * Result of a Maintainerr deletion-countdown lookup for a single Plex ratingKey:
 * how many days until Maintainerr acts on the item, and the collection that
 * yielded the selected action.
 */
export interface MaintainerrCountdown {
  /** deleteAfterDays minus days-since-added. Positive = remaining, negative = overdue. */
  days: number;
  /** The collection whose schedule produced `days`. */
  collection: MaintainerrCollection;
  /** Distinct child items matched via the tmdbId fallback (0 for direct ratingKey hits). */
  childItemsMatched: number;
}

/**
 * How a show poster may inherit a countdown from its seasons, when the show's own
 * ratingKey is in no collection.
 *
 * - `'off'` - never. Not a user setting: it is what a caller with no library config
 *   to read names, so a code path that never consulted the library cannot put a
 *   season's deletion date on a show poster.
 * - `'any'` - one leaving season is enough, and the show shows the SOONEST season's
 *   date. Every collection type except movie contributes. This is the default a library gets.
 * - `'all'` - the show only gets a countdown once every one of its seasons is
 *   scheduled, dated by the last or the first season to go (see `SeasonFallback`).
 *   Season-typed collections only.
 */
export type SeasonFallbackMode = 'off' | 'any' | 'all';

/**
 * The mode plus the date it picks. They travel together because a mode alone
 * cannot be acted on: 'all' has to know which end of the departure window the
 * show poster is dated by, and separating them lets a caller thread one and
 * forget the other.
 */
export interface SeasonFallback {
  mode: SeasonFallbackMode;
  /** Under 'all': date the show by the LAST season to go, not the first. */
  useLatestSeasonDate: boolean;
  /**
   * Only collections from this Plex library section count (under 'all', season
   * collections only).
   * Maintainerr stamps rows with the parent tmdbId, which another library's
   * copy of the show shares — without the scope, a foreign season key can make
   * the distinct count hit `totalSeasons` exactly and forge the proof.
   */
  librarySectionId?: number | string;
}

/** The fallback a caller with no library config may use: none. */
export const NO_SEASON_FALLBACK: SeasonFallback = {
  mode: 'off',
  useLatestSeasonDate: true,
};

/**
 * Read a library's "Show poster countdown" dropdown as a `SeasonFallback`.
 *
 * One setting, not two: the "Season deletion countdown" toggle gates the
 * season-poster subpass and departed-season cleanup only. A user who wants the
 * show poster marked without season posters being touched must be able to have
 * that, so the show-level fallback answers to its own control.
 *
 * Every caller that builds a show's render context goes through here, so the
 * dropdown cannot be honoured on one code path and ignored on another. An unset
 * config reads as 'any' with the latest date, which is the dropdown's default.
 */
export function seasonFallbackFor(config: {
  requireAllSeasonsLeaving?: boolean;
  useLatestSeasonDate?: boolean;
  libraryId?: number | string;
}): SeasonFallback {
  return {
    mode: config.requireAllSeasonsLeaving ? 'all' : 'any',
    // The column defaults to true, so an absent value means "not stored yet"
    // (a row read before the migration ran), never "earliest".
    useLatestSeasonDate: config.useLatestSeasonDate ?? true,
    librarySectionId: config.libraryId,
  };
}

/** Whether templates reading these context fields need Maintainerr's collections. */
export function readsMaintainerrFields(fields: ReadonlySet<string>): boolean {
  return fields.has('daysUntilAction') || fields.has('seasonsLeavingCount');
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;

// Actions that remove the item, the only ones Maintainerr draws a countdown for
const DELETING_ACTIONS: ReadonlySet<MaintainerrArrAction> = new Set([
  MaintainerrArrAction.DELETE,
  MaintainerrArrAction.UNMONITOR_DELETE_ALL,
  MaintainerrArrAction.UNMONITOR_DELETE_EXISTING,
  MaintainerrArrAction.DELETE_SHOW_IF_EMPTY,
]);

/**
 * True when a collection has a usable deletion schedule: it is active, its action
 * removes the item, and its `deleteAfterDays` can produce a real countdown rather
 * than a NaN or a never-expiring one.
 *
 * `computeDaysUntilAction` applies this to every collection it considers, so
 * callers that pre-filter collections before doing expensive work (the season
 * subpass fetches Plex metadata for candidate keys) share the exact same test and
 * cannot select an item the countdown would then reject.
 */
export function hasDeletionSchedule(
  collection: MaintainerrCollection
): boolean {
  const { deleteAfterDays } = collection;
  return (
    collection.isActive &&
    DELETING_ACTIONS.has(collection.arrAction) &&
    typeof deleteAfterDays === 'number' &&
    Number.isFinite(deleteAfterDays) &&
    deleteAfterDays > 0
  );
}

/** What `collectSeasonCandidateKeys` found in a Maintainerr payload. */
export interface SeasonCandidateSelection {
  /** Plex season ratingKeys to resolve. */
  keys: Set<string>;
  /** Season collections with a usable deletion schedule. */
  seasonCollections: number;
  /** Collections whose `type` was not a string (Maintainerr <3.4.0), all excluded. */
  legacyTypedCollections: number;
  /**
   * Media entries in a season collection that carried neither `mediaServerId` nor
   * `plexId`. Each is a season we know Maintainerr is tracking but cannot identify,
   * so the selection is ambiguous rather than empty.
   */
  mediaWithoutKey: number;
}

/**
 * Select the Plex season ratingKeys a Maintainerr payload nominates for a deletion
 * countdown.
 *
 * Only collections that are typed `'season'` AND carry a usable deletion schedule
 * contribute - the same test `computeDaysUntilAction` applies, so nothing is
 * fetched that the countdown would then reject.
 *
 * `mediaWithoutKey` matters more than it looks: an empty key set means "every
 * tracked season has departed", which is exactly the signal that authorises
 * restoring posters and dropping rows. A payload whose media entries all lack ids
 * would otherwise be indistinguishable from that. Counting them lets the caller
 * treat an unjoinable entry as ambiguity instead of a departure.
 */
export function collectSeasonCandidateKeys(
  collections: MaintainerrCollection[]
): SeasonCandidateSelection {
  const keys = new Set<string>();
  let seasonCollections = 0;
  let legacyTypedCollections = 0;
  let mediaWithoutKey = 0;

  for (const collection of collections) {
    // Maintainerr <3.4.0 sent a numeric type whose season value was never
    // verified. Excluded rather than guessed at.
    if (typeof collection.type !== 'string') {
      legacyTypedCollections++;
      continue;
    }

    if (collection.type !== 'season' || !hasDeletionSchedule(collection)) {
      continue;
    }

    seasonCollections++;
    for (const media of collection.media) {
      const key = mediaKey(media);
      if (key) {
        keys.add(key);
      } else {
        mediaWithoutKey++;
      }
    }
  }

  return { keys, seasonCollections, legacyTypedCollections, mediaWithoutKey };
}

/**
 * `deleteAfterDays - daysSinceAdded` for one media row, or null when its `addDate`
 * will not parse. Callers drop a null rather than letting it become a NaN
 * countdown that renders as "leaving in NaN days".
 */
function rowDays(
  collection: MaintainerrCollection,
  media: MaintainerrMedia
): number | null {
  const addedTime = new Date(media.addDate).getTime();
  if (Number.isNaN(addedTime)) {
    return null;
  }

  const daysSinceAdded = Math.floor((Date.now() - addedTime) / MS_PER_DAY);
  return collection.deleteAfterDays - daysSinceAdded;
}

/** The Plex ratingKey a media row points at (v3 `mediaServerId`, v2 `plexId`). */
function mediaKey(media: MaintainerrMedia): string | undefined {
  return media.mediaServerId || media.plexId?.toString();
}

/**
 * Compute the Maintainerr deletion countdown for a Plex item.
 *
 * Joins the item's ratingKey against every collection's media list (v3
 * `mediaServerId` or v2 `plexId`) and, for each collection with a valid deletion
 * schedule, computes `deleteAfterDays - daysSinceAdded`. When the item belongs to
 * multiple collections, the one acting SOONEST (lowest daysUntilAction) wins.
 *
 * A collection only contributes when `hasDeletionSchedule` accepts it and the
 * media entry has a parseable `addDate`, so an unusable value can never surface
 * as a NaN countdown. Returns null when the item is in no collection with a
 * countdown.
 *
 * A show whose own ratingKey is in no collection may still inherit a countdown
 * from its seasons: Maintainerr stamps season rows with the parent series'
 * tmdbId, which is the only join available. `opts.seasonFallback` decides whether
 * and how (see `SeasonFallbackMode`); it defaults to `'off'`, so a caller that
 * has not consulted the library config cannot leak a season's date onto a show.
 * A direct ratingKey hit always wins outright: the show has its own schedule and
 * what its seasons are doing is beside the point. That holds even when the hit
 * yields no usable date. A show Maintainerr is scheduling by an unreadable
 * `addDate` gets no countdown at all, rather than quietly falling through to a
 * season's date that describes something else.
 *
 * This is the single source of truth for the countdown: `buildRenderContext`
 * calls it to set `context.daysUntilAction`, and the season subpass calls it to
 * decide which seasons are still "active" — the render predicate and the
 * active-set predicate cannot drift.
 */
export function computeDaysUntilAction(
  collections: MaintainerrCollection[],
  ratingKey: string,
  opts?: {
    mediaType?: string;
    tmdbId?: number;
    seasonFallback?: SeasonFallback;
    /** The show's Plex `childCount`. Required by `'all'`, ignored otherwise. */
    totalSeasons?: number;
  }
): MaintainerrCountdown | null {
  const direct: { collection: MaintainerrCollection; days: number }[] = [];
  // Tracked separately from `direct`, which only holds rows that produced a
  // date: the fallback is barred by the EXISTENCE of a schedule for this item,
  // not by our success in reading it.
  let directMatched = false;

  for (const collection of collections) {
    if (!hasDeletionSchedule(collection)) {
      continue;
    }

    for (const media of collection.media) {
      if (mediaKey(media) !== ratingKey) {
        continue;
      }

      directMatched = true;
      const days = rowDays(collection, media);
      if (days !== null) {
        direct.push({ collection, days });
      }
    }
  }

  if (directMatched) {
    if (direct.length === 0) {
      return null;
    }

    // Item may be in multiple collections; the one acting soonest wins.
    const best = direct.reduce((min, curr) =>
      curr.days < min.days ? curr : min
    );
    return { ...best, childItemsMatched: 0 };
  }

  const fallback = opts?.seasonFallback ?? NO_SEASON_FALLBACK;
  if (fallback.mode === 'off' || opts?.mediaType !== 'show' || !opts?.tmdbId) {
    return null;
  }

  return fallback.mode === 'all'
    ? allSeasonsCountdown(collections, opts.tmdbId, opts.totalSeasons, fallback)
    : anySeasonCountdown(collections, opts.tmdbId, fallback);
}

/**
 * `'any'` fallback: the soonest date among every row Maintainerr tags with this
 * show's tmdbId, across the show-relevant collection types (episode-typed
 * collections included, as they were before the sub-toggle existed). Movie
 * collections are skipped (TMDB movie and TV ids are separate namespaces) and,
 * when `librarySectionId` is set, so are other libraries' collections.
 *
 * `childItemsMatched` counts DISTINCT keys from season-typed collections only,
 * so a season sitting in two collections is one departing season, not two, and
 * an episode row never masquerades as a season (`seasonsLeavingCount` is named
 * for what it counts). Episode rows still drive the date; so do rows Maintainerr
 * sent without a key, which cannot be counted because they are indistinguishable
 * from each other.
 */
function anySeasonCountdown(
  collections: MaintainerrCollection[],
  tmdbId: number,
  fallback: SeasonFallback
): MaintainerrCountdown | null {
  const { librarySectionId } = fallback;
  const matches: { collection: MaintainerrCollection; days: number }[] = [];
  const childKeys = new Set<string>();
  let scopedOutCollections = 0;

  for (const collection of collections) {
    if (collection.type === 'movie' || !hasDeletionSchedule(collection)) {
      continue;
    }
    if (
      librarySectionId != null &&
      String(collection.libraryId) !== String(librarySectionId)
    ) {
      if (collection.media.some((m) => Number(m.tmdbId) === tmdbId)) {
        scopedOutCollections++;
      }
      continue;
    }

    for (const media of collection.media) {
      if (Number(media.tmdbId) !== tmdbId) {
        continue;
      }

      const days = rowDays(collection, media);
      if (days === null) {
        continue;
      }

      matches.push({ collection, days });
      const key = mediaKey(media);
      if (key && collection.type === 'season') {
        childKeys.add(key);
      }
    }
  }

  if (matches.length === 0) {
    if (scopedOutCollections > 0) {
      logger.debug(
        `Any-season countdown: every collection for tmdbId ${tmdbId} was outside library section ${librarySectionId} (${scopedOutCollections} scoped out)`,
        { label: 'Maintainerr Countdown' }
      );
    }
    return null;
  }

  const best = matches.reduce((min, curr) =>
    curr.days < min.days ? curr : min
  );
  return { ...best, childItemsMatched: childKeys.size };
}

/**
 * `'all'` fallback: a countdown only when EVERY season of the show is scheduled.
 * `useLatestSeasonDate` picks which end of the departure window the show is dated
 * by - the last season to leave (the day the show's listing disappears from Plex)
 * or the first (the day it starts getting shorter). Both answer real questions, so
 * the library chooses.
 *
 * Only season-typed collections count (same filter as `collectSeasonCandidateKeys`);
 * an episode-typed collection says nothing about whether a season is going.
 * Within a season the soonest collection wins, exactly as for a directly matched
 * item; across seasons the chosen end of those wins.
 *
 * Anything that stops us PROVING every season is leaving returns null rather than
 * a guess: no `totalSeasons` (Plex gave no `childCount`), a matched row with no
 * ratingKey to identify its season, or a distinct-season count that misses
 * `totalSeasons` in either direction. Short means a season is staying; long means
 * rows we cannot attribute (a stale season) inflated the join.
 *
 * The tmdbId join reaches every library, and another library's copy of the show
 * has different season ratingKeys — enough foreign keys and the distinct count
 * lands on `totalSeasons` exactly, proving "all leaving" for a show that is
 * keeping a season. `librarySectionId` scopes the join to the library being
 * rendered (string compare: Maintainerr sends string ids, Agregarr numbers).
 */
function allSeasonsCountdown(
  collections: MaintainerrCollection[],
  tmdbId: number,
  totalSeasons: number | undefined,
  fallback: SeasonFallback
): MaintainerrCountdown | null {
  if (!totalSeasons || totalSeasons <= 0) {
    return null;
  }

  const { useLatestSeasonDate, librarySectionId } = fallback;
  const bySeason = new Map<
    string,
    { collection: MaintainerrCollection; days: number }
  >();
  let scopedOutCollections = 0;

  for (const collection of collections) {
    if (collection.type !== 'season' || !hasDeletionSchedule(collection)) {
      continue;
    }
    if (
      librarySectionId != null &&
      String(collection.libraryId) !== String(librarySectionId)
    ) {
      if (collection.media.some((m) => Number(m.tmdbId) === tmdbId)) {
        scopedOutCollections++;
      }
      continue;
    }

    for (const media of collection.media) {
      if (Number(media.tmdbId) !== tmdbId) {
        continue;
      }

      const key = mediaKey(media);
      if (!key) {
        return null;
      }

      const days = rowDays(collection, media);
      if (days === null) {
        continue;
      }

      const soonest = bySeason.get(key);
      if (!soonest || days < soonest.days) {
        bySeason.set(key, { collection, days });
      }
    }
  }

  if (bySeason.size !== totalSeasons) {
    // A libraryId mismatch (legacy Maintainerr omitting it, or a numbering-space
    // drift) filters everything and reads as "nothing scheduled" — leave a trace
    if (bySeason.size === 0 && scopedOutCollections > 0) {
      logger.debug(
        `All-seasons countdown: every season collection for tmdbId ${tmdbId} was outside library section ${librarySectionId} (${scopedOutCollections} scoped out)`,
        { label: 'Maintainerr Countdown' }
      );
    }
    return null;
  }

  // Strict comparison in both directions, so a tie keeps the first season
  // encountered rather than flipping with the direction.
  const chosen = [...bySeason.values()].reduce((best, curr) => {
    const beats = useLatestSeasonDate
      ? curr.days > best.days
      : curr.days < best.days;
    return beats ? curr : best;
  });
  return { ...chosen, childItemsMatched: bySeason.size };
}
