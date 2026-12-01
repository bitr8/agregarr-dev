import type {
  MaintainerrCollection,
  MaintainerrMedia,
} from '@server/api/maintainerr';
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
 * How a poster may inherit a countdown from its children, when its own ratingKey
 * is in no collection: a show from its seasons, a season from its episodes.
 *
 * - `'off'` - never. Not a user setting: it is what a caller with no library config
 *   to read names, so a code path that never consulted the library cannot put a
 *   child's deletion date on a parent poster.
 * - `'any'` - one leaving child is enough, and the poster shows the SOONEST date.
 *   For a show every collection type contributes; for a season, episode-typed
 *   collections.
 * - `'all'` - the poster only gets a countdown once every one of its children is
 *   scheduled, dated by the last or the first to go (see `SeasonFallback`).
 *   Episode-typed collections for a season; for a show, each season counts through
 *   its own season-typed row or, failing that, through all of its episodes.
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
   * Under 'all': only season collections from this Plex library section count.
   * Maintainerr stamps rows with the parent tmdbId, which another library's
   * copy of the show shares — without the scope, a foreign season key can make
   * the distinct count hit `totalSeasons` exactly and forge the proof.
   */
  librarySectionId?: number | string;
  /** Episode -> season ratingKey from Plex; Maintainerr's episode rows don't name their season. */
  episodeSeasonKeys?: ReadonlyMap<string, string>;
  /** Seasons that have scheduled episodes, from Plex; lets a show under 'all' count them. */
  seasonDetails?: ReadonlyMap<string, SeasonDetails>;
}

/** A season's show ratingKey and episode count, as Plex reports them. */
export interface SeasonDetails {
  showKey?: string;
  leafCount?: number;
}

/** The fallback a caller with no library config may use: none. */
export const NO_SEASON_FALLBACK: SeasonFallback = {
  mode: 'off',
  useLatestSeasonDate: true,
};

/**
 * Read a library's "Maintainerr countdown" dropdown as a `SeasonFallback`, for both levels.
 *
 * Every caller that builds a render context goes through here, so the dropdown
 * cannot be honoured on one code path and ignored on another. A config with the
 * fields unset reads as 'any' with the latest date.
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

const MS_PER_DAY = 1000 * 60 * 60 * 24;

/**
 * True when a collection has a usable deletion schedule, i.e. a `deleteAfterDays`
 * that can produce a real countdown rather than a NaN or a never-expiring one.
 *
 * `computeDaysUntilAction` applies this to every collection it considers, so
 * callers that pre-filter collections before doing expensive work share the
 * exact same test and cannot select an item the countdown would then reject.
 */
export function hasDeletionSchedule(
  collection: MaintainerrCollection
): boolean {
  const { deleteAfterDays } = collection;
  return (
    typeof deleteAfterDays === 'number' &&
    Number.isFinite(deleteAfterDays) &&
    deleteAfterDays > 0
  );
}

/** A collection with no libraryId (legacy Maintainerr) is kept; Plex parentage decides. */
export function collectEpisodeRowKeys(
  collections: MaintainerrCollection[],
  librarySectionId: number | string
): Set<string> {
  const keys = new Set<string>();

  for (const collection of collections) {
    if (collection.type !== 'episode' || !hasDeletionSchedule(collection)) {
      continue;
    }
    if (
      collection.libraryId != null &&
      String(collection.libraryId) !== String(librarySectionId)
    ) {
      continue;
    }

    for (const media of collection.media) {
      const key = mediaKey(media);
      if (key) {
        keys.add(key);
      }
    }
  }

  return keys;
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
 * A collection only contributes when its `deleteAfterDays` is a finite positive
 * number and the media entry has a parseable `addDate`, so an unusable value can
 * never surface as a NaN countdown. Returns null when the item is in no
 * collection with a countdown.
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
 * A season in a collection uses its own date, since that row covers every episode.
 *
 * This is the single source of truth for the countdown: `buildRenderContext`
 * calls it to set `context.daysUntilAction`.
 */
export function computeDaysUntilAction(
  collections: MaintainerrCollection[],
  ratingKey: string,
  opts?: {
    mediaType?: string;
    /** The Plex item type. `'season'` selects the episode rollup. */
    itemType?: string;
    tmdbId?: number;
    seasonFallback?: SeasonFallback;
    /** The show's Plex `childCount`. Required by `'all'`, ignored otherwise. */
    totalSeasons?: number;
    /** The season's Plex `leafCount`. Required by `'all'` on a season. */
    totalEpisodes?: number;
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
  if (fallback.mode === 'off') {
    return null;
  }

  if (opts?.itemType === 'season') {
    return seasonEpisodesCountdown(
      collections,
      ratingKey,
      opts.totalEpisodes,
      fallback
    );
  }

  // An episode has nothing under it; without this it would take its show's rollup.
  if (opts?.itemType === 'episode' || opts?.mediaType !== 'show') {
    return null;
  }

  // The episode rollup joins on Plex parentage, so 'all' can run without a tmdbId.
  if (fallback.mode === 'all') {
    return allSeasonsCountdown(
      collections,
      ratingKey,
      opts.tmdbId,
      opts.totalSeasons,
      fallback
    );
  }
  return opts.tmdbId ? anySeasonCountdown(collections, opts.tmdbId) : null;
}

/**
 * `'any'` fallback: the soonest date among every row Maintainerr tags with this
 * show's tmdbId, across all collection types (episode-typed collections
 * included).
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
  tmdbId: number
): MaintainerrCountdown | null {
  const matches: { collection: MaintainerrCollection; days: number }[] = [];
  const childKeys = new Set<string>();

  for (const collection of collections) {
    if (!hasDeletionSchedule(collection)) {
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
 * A season counts through its row in a season-typed collection or, when it has
 * none, through its episodes: every one scheduled in episode-typed collections,
 * dated exactly as its own poster would be (`seasonEpisodesCountdown`). A season
 * with a row of its own never falls back to its episodes, as on the season poster.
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
  showKey: string,
  tmdbId: number | undefined,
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
    if (!tmdbId) {
      break;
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

  // Plex parentage, not tmdbId, picks the seasons: another library's copy shares the tmdbId.
  for (const [seasonKey, season] of fallback.seasonDetails ?? []) {
    if (
      season.showKey !== showKey ||
      bySeason.has(seasonKey) ||
      hasScheduledRow(collections, seasonKey)
    ) {
      continue;
    }

    const rolledUp = seasonEpisodesCountdown(
      collections,
      seasonKey,
      season.leafCount,
      fallback
    );
    if (rolledUp) {
      bySeason.set(seasonKey, rolledUp);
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

/** True when the item has a row of its own, whether or not its date is readable. */
function hasScheduledRow(
  collections: MaintainerrCollection[],
  ratingKey: string
): boolean {
  return collections.some(
    (collection) =>
      hasDeletionSchedule(collection) &&
      collection.media.some((media) => mediaKey(media) === ratingKey)
  );
}

/** Matches episodes by Plex parentage, never tmdbId, so another library's copy can't contribute. */
function seasonEpisodesCountdown(
  collections: MaintainerrCollection[],
  seasonKey: string,
  totalEpisodes: number | undefined,
  fallback: SeasonFallback
): MaintainerrCountdown | null {
  const { episodeSeasonKeys } = fallback;
  if (!episodeSeasonKeys || episodeSeasonKeys.size === 0) {
    return null;
  }

  const byEpisode = new Map<
    string,
    { collection: MaintainerrCollection; days: number }
  >();

  for (const collection of collections) {
    if (collection.type !== 'episode' || !hasDeletionSchedule(collection)) {
      continue;
    }

    for (const media of collection.media) {
      const key = mediaKey(media);
      if (!key || episodeSeasonKeys.get(key) !== seasonKey) {
        continue;
      }

      const days = rowDays(collection, media);
      if (days === null) {
        continue;
      }

      const soonest = byEpisode.get(key);
      if (!soonest || days < soonest.days) {
        byEpisode.set(key, { collection, days });
      }
    }
  }

  if (byEpisode.size === 0) {
    return null;
  }

  const all = fallback.mode === 'all';
  if (all && byEpisode.size !== totalEpisodes) {
    return null;
  }

  const latest = all && fallback.useLatestSeasonDate;
  const chosen = [...byEpisode.values()].reduce((best, curr) => {
    const beats = latest ? curr.days > best.days : curr.days < best.days;
    return beats ? curr : best;
  });
  return { ...chosen, childItemsMatched: 0 };
}
