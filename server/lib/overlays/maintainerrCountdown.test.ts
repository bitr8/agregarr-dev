import type {
  MaintainerrCollection,
  MaintainerrMedia,
} from '@server/api/maintainerr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  collectEpisodeRowKeys,
  computeDaysUntilAction,
  hasDeletionSchedule,
  seasonFallbackFor,
} from './maintainerrCountdown';

/**
 * `computeDaysUntilAction` is the single source of truth for the Maintainerr
 * deletion countdown: `buildRenderContext` uses it to set
 * `context.daysUntilAction`. These tests lock in the join, the math, the
 * soonest-collection tie-break, and the guards that keep bad data from producing
 * a NaN countdown.
 */

const NOW = new Date('2026-01-31T00:00:00.000Z');

function makeMedia(partial: Partial<MaintainerrMedia>): MaintainerrMedia {
  return {
    id: 1,
    collectionId: 1,
    tmdbId: 100,
    addDate: '2026-01-01T00:00:00.000Z',
    image_path: '',
    isManual: false,
    ...partial,
  };
}

function makeCollection(
  partial: Partial<MaintainerrCollection>
): MaintainerrCollection {
  return {
    id: 1,
    libraryId: 1,
    title: 'Collection',
    description: '',
    isActive: true,
    arrAction: 0,
    visibleOnRecommended: false,
    visibleOnHome: false,
    deleteAfterDays: 30,
    manualCollection: false,
    manualCollectionName: '',
    listExclusions: false,
    forceOverseerr: false,
    type: 'season',
    keepLogsForMonths: 0,
    addDate: '2026-01-01T00:00:00.000Z',
    handledMediaAmount: 0,
    lastDurationInSeconds: 0,
    tautulliWatchedPercentOverride: null,
    radarrSettingsId: null,
    sonarrSettingsId: null,
    media: [],
    ...partial,
  };
}

describe('computeDaysUntilAction', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('computes deleteAfterDays minus days-since-added (v3 mediaServerId join)', () => {
    // added 30 days ago, deleteAfterDays 45 => 15 days remaining
    const collection = makeCollection({
      title: 'Deleting Soon',
      deleteAfterDays: 45,
      media: [makeMedia({ mediaServerId: '25417' })],
    });

    const result = computeDaysUntilAction([collection], '25417');
    expect(result).not.toBeNull();
    expect(result?.days).toBe(15);
    expect(result?.collection.title).toBe('Deleting Soon');
  });

  it('joins v2 numeric plexId when mediaServerId is absent', () => {
    const collection = makeCollection({
      deleteAfterDays: 40,
      media: [makeMedia({ plexId: 25431 })],
    });

    const result = computeDaysUntilAction([collection], '25431');
    expect(result?.days).toBe(10);
  });

  it('returns null when the item is in no collection', () => {
    const collection = makeCollection({
      media: [makeMedia({ mediaServerId: '999' })],
    });
    expect(computeDaysUntilAction([collection], '25417')).toBeNull();
  });

  it('picks the collection acting SOONEST (lowest daysUntilAction)', () => {
    const later = makeCollection({
      title: 'Later',
      deleteAfterDays: 45, // 15 remaining
      media: [makeMedia({ mediaServerId: '25417' })],
    });
    const sooner = makeCollection({
      title: 'Sooner',
      deleteAfterDays: 35, // 5 remaining
      media: [makeMedia({ mediaServerId: '25417' })],
    });

    const result = computeDaysUntilAction([later, sooner], '25417');
    expect(result?.days).toBe(5);
    expect(result?.collection.title).toBe('Sooner');
  });

  it('breaks ties toward the first collection in array order', () => {
    const first = makeCollection({
      title: 'First',
      deleteAfterDays: 45,
      media: [makeMedia({ mediaServerId: '25417' })],
    });
    const second = makeCollection({
      title: 'Second',
      deleteAfterDays: 45,
      media: [makeMedia({ mediaServerId: '25417' })],
    });

    const result = computeDaysUntilAction([first, second], '25417');
    expect(result?.days).toBe(15);
    expect(result?.collection.title).toBe('First');
  });

  it('reports a negative (overdue) countdown rather than excluding it', () => {
    const collection = makeCollection({
      deleteAfterDays: 20, // added 30 days ago => -10
      media: [makeMedia({ mediaServerId: '25417' })],
    });
    expect(computeDaysUntilAction([collection], '25417')?.days).toBe(-10);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'excludes a collection with an unusable deleteAfterDays (%s)',
    (deleteAfterDays) => {
      const collection = makeCollection({
        deleteAfterDays: deleteAfterDays as number,
        media: [makeMedia({ mediaServerId: '25417' })],
      });
      expect(computeDaysUntilAction([collection], '25417')).toBeNull();
    }
  );

  it('excludes a media entry with an unparseable addDate (never NaN)', () => {
    const collection = makeCollection({
      deleteAfterDays: 30,
      media: [makeMedia({ mediaServerId: '25417', addDate: 'not-a-date' })],
    });
    expect(computeDaysUntilAction([collection], '25417')).toBeNull();
  });
});

/**
 * The show-level fallback: a show whose own ratingKey is in no collection
 * inheriting a countdown from its seasons, which Maintainerr only exposes via the
 * parent series' tmdbId on each season row.
 *
 * What makes this worth locking down is that the modes disagree on purpose. `'any'`
 * says "a season is going" and dates the poster by the first departure; `'all'`
 * says "the show is going" and will not commit unless it can prove every season is
 * scheduled, dating the poster by the season that goes last or the one that goes
 * first, whichever the library asked for. Every unprovable case in `'all'` -
 * a season staying, a row it cannot attribute to a season, a count that does not
 * line up with Plex - has to come back null, because a wrong date here tells a user
 * a show is leaving when it is not.
 */
describe('computeDaysUntilAction show-level season fallback', () => {
  const SHOW_KEY = 'show-1';
  const SEASON_1 = { mediaServerId: 'season-1' };
  // Added 10 days later than the default, so at a given deleteAfterDays it has 10
  // more days left - it is the season that goes LAST.
  const SEASON_2 = {
    mediaServerId: 'season-2',
    addDate: '2026-01-11T00:00:00.000Z',
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function forShow(
    mode: 'off' | 'any' | 'all',
    totalSeasons?: number,
    // The engine's own default. Spelled out here so an earliest-mode case reads
    // as a deliberate choice rather than an omission.
    useLatestSeasonDate = true
  ) {
    return {
      mediaType: 'show',
      tmdbId: 100,
      seasonFallback: { mode, useLatestSeasonDate },
      totalSeasons,
    };
  }

  it("takes nothing from the seasons in 'off' mode", () => {
    const collection = makeCollection({
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });

    expect(
      computeDaysUntilAction([collection], SHOW_KEY, forShow('off'))
    ).toBeNull();
  });

  it('defaults to off when the caller names no mode', () => {
    const collection = makeCollection({ media: [makeMedia(SEASON_1)] });

    expect(
      computeDaysUntilAction([collection], SHOW_KEY, {
        mediaType: 'show',
        tmdbId: 100,
      })
    ).toBeNull();
  });

  it("'any' takes the soonest season's date", () => {
    const sooner = makeCollection({
      id: 1,
      title: 'Sooner',
      deleteAfterDays: 35, // season 1 => 5
      media: [makeMedia(SEASON_1)],
    });
    const later = makeCollection({
      id: 2,
      title: 'Later',
      deleteAfterDays: 45, // season 1 => 15, season 2 => 25
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });

    const result = computeDaysUntilAction(
      [later, sooner],
      SHOW_KEY,
      forShow('any')
    );
    expect(result?.days).toBe(5);
    expect(result?.collection.title).toBe('Sooner');
    // Two seasons are leaving, across three matched rows.
    expect(result?.childItemsMatched).toBe(2);
  });

  it("'any' lets an episode row drive the date without counting it as a season", () => {
    const episodes = makeCollection({
      id: 1,
      title: 'Episodes',
      type: 'episode',
      deleteAfterDays: 35, // episode => 5, the soonest date on offer
      media: [makeMedia({ mediaServerId: 'episode-1' })],
    });
    const seasons = makeCollection({
      id: 2,
      title: 'Seasons',
      deleteAfterDays: 45, // season 1 => 15
      media: [makeMedia(SEASON_1)],
    });

    const result = computeDaysUntilAction(
      [seasons, episodes],
      SHOW_KEY,
      forShow('any')
    );
    expect(result?.days).toBe(5);
    expect(result?.collection.title).toBe('Episodes');
    // One SEASON is leaving. The episode drives the date, but counting it as a
    // season would make `seasonsLeavingCount` lie about what it is named for.
    expect(result?.childItemsMatched).toBe(1);
  });

  it("'all' dates the show by the season that leaves LAST", () => {
    const collection = makeCollection({
      deleteAfterDays: 45, // season 1 => 15, season 2 => 25
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });

    const result = computeDaysUntilAction(
      [collection],
      SHOW_KEY,
      forShow('all', 2)
    );
    expect(result?.days).toBe(25);
    expect(result?.childItemsMatched).toBe(2);
  });

  it("'all' takes each season's soonest collection, then the latest of those", () => {
    const slow = makeCollection({
      id: 1,
      title: 'Slow',
      deleteAfterDays: 45, // season 1 => 15, season 2 => 25
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });
    const fast = makeCollection({
      id: 2,
      title: 'Fast',
      deleteAfterDays: 30, // season 2 => 10
      media: [makeMedia(SEASON_2)],
    });

    // Season 2 leaves in 10 (Fast beats Slow's 25), season 1 in 15, so the show
    // goes in 15. Summing rows or skipping the per-season minimum gives 25.
    const result = computeDaysUntilAction(
      [slow, fast],
      SHOW_KEY,
      forShow('all', 2)
    );
    expect(result?.days).toBe(15);
    expect(result?.collection.title).toBe('Slow');
    expect(result?.childItemsMatched).toBe(2);
  });

  it("'all' dates the show by the latest season when no date preference is given", () => {
    const collection = makeCollection({
      deleteAfterDays: 45, // season 1 => 15, season 2 => 25
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });

    // Deliberately derived from a config where the flag is genuinely ABSENT: a
    // library row written before the `useLatestSeasonDate` column existed reads
    // as undefined, and that must mean "latest" - the behavior every
    // all-seasons library had before the dropdown - not "earliest".
    const result = computeDaysUntilAction([collection], SHOW_KEY, {
      mediaType: 'show',
      tmdbId: 100,
      seasonFallback: seasonFallbackFor({ requireAllSeasonsLeaving: true }),
      totalSeasons: 2,
    });
    expect(result?.days).toBe(25);
    expect(result?.childItemsMatched).toBe(2);
  });

  it("'all' earliest dates the show by the season that leaves FIRST", () => {
    const collection = makeCollection({
      deleteAfterDays: 45, // season 1 => 15, season 2 => 25
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });

    // The mirror of the latest case on identical data: this answers "when does
    // the deletion start", so 15 rather than 25.
    const result = computeDaysUntilAction(
      [collection],
      SHOW_KEY,
      forShow('all', 2, false)
    );
    expect(result?.days).toBe(15);
    expect(result?.childItemsMatched).toBe(2);
  });

  it("'all' earliest takes each season's soonest collection, then the soonest of those", () => {
    const slow = makeCollection({
      id: 1,
      title: 'Slow',
      deleteAfterDays: 45, // season 1 => 15, season 2 => 25
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });
    const fast = makeCollection({
      id: 2,
      title: 'Fast',
      deleteAfterDays: 30, // season 2 => 10
      media: [makeMedia(SEASON_2)],
    });

    // Season 2 leaves in 10 (Fast beats Slow's 25), season 1 in 15, so the first
    // departure is season 2's. Only the per-season minimum survives into the
    // cross-season reduce, so the winner has to be Fast, not Slow's 15.
    const result = computeDaysUntilAction(
      [slow, fast],
      SHOW_KEY,
      forShow('all', 2, false)
    );
    expect(result?.days).toBe(10);
    // Asserted because a reduce that tracks days alone would report Fast's date
    // under whichever collection it happened to be holding.
    expect(result?.collection.title).toBe('Fast');
    expect(result?.childItemsMatched).toBe(2);
  });

  it("'all' earliest still stays silent while one season is unscheduled", () => {
    const collection = makeCollection({
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });

    // Picking the earliest date is a presentation choice; it does not lower the
    // bar for proving the show is leaving at all.
    expect(
      computeDaysUntilAction([collection], SHOW_KEY, forShow('all', 3, false))
    ).toBeNull();
  });

  it("'all' earliest still stays silent when a matched row carries no key", () => {
    const collection = makeCollection({
      media: [
        makeMedia(SEASON_1),
        makeMedia({ mediaServerId: undefined, plexId: undefined }),
      ],
    });

    // Earliest mode is the one where an unattributable row is most tempting to
    // shrug off - it can only ever be beaten by an earlier date, never change
    // the answer upward. It is still a season we cannot prove is going.
    expect(
      computeDaysUntilAction([collection], SHOW_KEY, forShow('all', 2, false))
    ).toBeNull();
  });

  it("'all' stays silent while one season is unscheduled", () => {
    // Plex says three seasons; Maintainerr is tracking two, so the third - a
    // numbered season or the Specials folder - keeps the show in the library.
    const collection = makeCollection({
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });

    expect(
      computeDaysUntilAction([collection], SHOW_KEY, forShow('all', 3))
    ).toBeNull();
  });

  it("'all' counts Specials as one of the seasons that must be leaving", () => {
    // childCount includes season 0, so the denominator only balances once the
    // Specials folder is scheduled too.
    const collection = makeCollection({
      deleteAfterDays: 45, // specials and season 1 => 15, season 2 => 25
      media: [
        makeMedia({ mediaServerId: 'season-0' }),
        makeMedia(SEASON_1),
        makeMedia(SEASON_2),
      ],
    });

    const result = computeDaysUntilAction(
      [collection],
      SHOW_KEY,
      forShow('all', 3)
    );
    expect(result?.days).toBe(25);
    expect(result?.childItemsMatched).toBe(3);
  });

  it("'all' stays silent when a matched row carries no key", () => {
    const collection = makeCollection({
      media: [
        makeMedia(SEASON_1),
        makeMedia({ mediaServerId: undefined, plexId: undefined }),
      ],
    });

    // The unidentifiable row may or may not be the second season - unprovable.
    expect(
      computeDaysUntilAction([collection], SHOW_KEY, forShow('all', 2))
    ).toBeNull();
  });

  it("'all' stays silent when the seasons outnumber Plex's childCount", () => {
    const collection = makeCollection({
      media: [
        makeMedia(SEASON_1),
        makeMedia(SEASON_2),
        // A stale row, or this show in a second library. Either way the join is
        // no longer describing the two seasons in front of us.
        makeMedia({ mediaServerId: 'season-stale' }),
      ],
    });

    expect(
      computeDaysUntilAction([collection], SHOW_KEY, forShow('all', 2))
    ).toBeNull();
  });

  it("'all' does not let another library's season key complete the proof", () => {
    const local = makeCollection({
      id: 1,
      libraryId: 1,
      media: [makeMedia(SEASON_1)],
    });
    // Same show in a second library: same tmdbId, different season ratingKey.
    // One local season scheduled out of two — a foreign key must not close the gap.
    const foreign = makeCollection({
      id: 2,
      libraryId: 2,
      media: [makeMedia({ mediaServerId: 'season-1-other-library' })],
    });

    expect(
      computeDaysUntilAction([local, foreign], SHOW_KEY, {
        mediaType: 'show',
        tmdbId: 100,
        seasonFallback: {
          mode: 'all',
          useLatestSeasonDate: true,
          librarySectionId: 1,
        },
        totalSeasons: 2,
      })
    ).toBeNull();
  });

  it("'all' still fires when the local library alone accounts for every season", () => {
    const local = makeCollection({
      id: 1,
      libraryId: 1,
      deleteAfterDays: 45, // season 1 => 15, season 2 => 25
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });
    // Without the scope this foreign row overshoots the count (3 keys vs 2)
    // and would silence a show whose local proof is complete.
    const foreign = makeCollection({
      id: 2,
      libraryId: 2,
      media: [makeMedia({ mediaServerId: 'season-1-other-library' })],
    });

    const result = computeDaysUntilAction([local, foreign], SHOW_KEY, {
      mediaType: 'show',
      tmdbId: 100,
      seasonFallback: {
        mode: 'all',
        useLatestSeasonDate: true,
        // String section id against numeric collection ids: both sides coerce.
        librarySectionId: '1',
      },
      totalSeasons: 2,
    });

    expect(result?.days).toBe(25);
  });

  it("'all' ignores a foreign keyless row instead of aborting the local proof", () => {
    const local = makeCollection({
      id: 1,
      libraryId: 1,
      deleteAfterDays: 45,
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });
    // A keyless row aborts the proof — but only from a collection in scope.
    const foreign = makeCollection({
      id: 2,
      libraryId: 2,
      media: [makeMedia({ mediaServerId: undefined, plexId: undefined })],
    });

    const result = computeDaysUntilAction([local, foreign], SHOW_KEY, {
      mediaType: 'show',
      tmdbId: 100,
      seasonFallback: {
        mode: 'all',
        useLatestSeasonDate: true,
        librarySectionId: 1,
      },
      totalSeasons: 2,
    });

    expect(result?.days).toBe(25);
  });

  it("'all' counts every library when the fallback names no section", () => {
    const local = makeCollection({
      id: 1,
      libraryId: 1,
      media: [makeMedia(SEASON_1)],
    });
    const foreign = makeCollection({
      id: 2,
      libraryId: 2,
      media: [makeMedia({ mediaServerId: 'season-1-other-library' })],
    });

    expect(
      computeDaysUntilAction([local, foreign], SHOW_KEY, forShow('all', 2))
    ).not.toBeNull();
  });

  it("'all' stays silent when Plex reported no childCount", () => {
    const collection = makeCollection({
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });

    expect(
      computeDaysUntilAction([collection], SHOW_KEY, forShow('all'))
    ).toBeNull();
  });

  it("'all' ignores episode-type collections", () => {
    const seasons = makeCollection({
      id: 1,
      title: 'Seasons',
      type: 'season',
      deleteAfterDays: 45, // season 1 => 15
      media: [makeMedia(SEASON_1)],
    });
    const episodes = makeCollection({
      id: 2,
      title: 'Episodes',
      type: 'episode',
      deleteAfterDays: 35, // would be 5, and would add two more "seasons"
      media: [
        makeMedia({ mediaServerId: 'episode-1' }),
        makeMedia({ mediaServerId: 'episode-2' }),
      ],
    });

    const result = computeDaysUntilAction(
      [seasons, episodes],
      SHOW_KEY,
      forShow('all', 1)
    );
    expect(result?.days).toBe(15);
    expect(result?.collection.title).toBe('Seasons');
    expect(result?.childItemsMatched).toBe(1);
  });

  it.each(['off', 'any', 'all'] as const)(
    'a direct show ratingKey match wins in %s mode',
    (mode) => {
      const showLevel = makeCollection({
        id: 1,
        title: 'Show Level',
        type: 'show',
        deleteAfterDays: 40, // => 10
        media: [makeMedia({ mediaServerId: SHOW_KEY })],
      });
      const seasonLevel = makeCollection({
        id: 2,
        title: 'Season Level',
        type: 'season',
        deleteAfterDays: 35, // => 5, and would be the whole show under 'all'
        media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
      });

      const result = computeDaysUntilAction(
        [seasonLevel, showLevel],
        SHOW_KEY,
        forShow(mode, 2)
      );
      expect(result?.days).toBe(10);
      expect(result?.collection.title).toBe('Show Level');
      expect(result?.childItemsMatched).toBe(0);
    }
  );

  it.each(['any', 'all'] as const)(
    'a direct match with an unreadable date blocks the fallback in %s mode',
    (mode) => {
      const showLevel = makeCollection({
        id: 1,
        title: 'Show Level',
        type: 'show',
        media: [makeMedia({ mediaServerId: SHOW_KEY, addDate: 'not-a-date' })],
      });
      const seasonLevel = makeCollection({
        id: 2,
        title: 'Season Level',
        deleteAfterDays: 35,
        media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
      });

      // The show has a schedule of its own; we just cannot read its date. A
      // season's date would be describing a different event entirely.
      expect(
        computeDaysUntilAction(
          [seasonLevel, showLevel],
          SHOW_KEY,
          forShow(mode, 2)
        )
      ).toBeNull();
    }
  );

  it('a readable direct match still wins alongside an unreadable one', () => {
    const unreadable = makeCollection({
      id: 1,
      title: 'Unreadable',
      type: 'show',
      deleteAfterDays: 20,
      media: [makeMedia({ mediaServerId: SHOW_KEY, addDate: 'not-a-date' })],
    });
    const readable = makeCollection({
      id: 2,
      title: 'Readable',
      type: 'show',
      deleteAfterDays: 40, // => 10
      media: [makeMedia({ mediaServerId: SHOW_KEY })],
    });
    const seasonLevel = makeCollection({
      id: 3,
      deleteAfterDays: 35, // => 5, and would win under 'any'
      media: [makeMedia(SEASON_1), makeMedia(SEASON_2)],
    });

    const result = computeDaysUntilAction(
      [unreadable, readable, seasonLevel],
      SHOW_KEY,
      forShow('any')
    );
    expect(result?.days).toBe(10);
    expect(result?.collection.title).toBe('Readable');
    expect(result?.childItemsMatched).toBe(0);
  });

  it('never falls back for a movie, whatever the mode says', () => {
    const collection = makeCollection({ media: [makeMedia(SEASON_1)] });

    expect(
      computeDaysUntilAction([collection], SHOW_KEY, {
        mediaType: 'movie',
        tmdbId: 100,
        seasonFallback: { mode: 'any', useLatestSeasonDate: true },
      })
    ).toBeNull();
  });
});

/**
 * The "Maintainerr countdown" dropdown is the only input. A config with the
 * fields unset reads as "Any"; new libraries are created with them set.
 */
describe('seasonFallbackFor', () => {
  it('is all when the library asks for every season', () => {
    expect(seasonFallbackFor({ requireAllSeasonsLeaving: true }).mode).toBe(
      'all'
    );
  });

  it('is any when the library does not', () => {
    expect(seasonFallbackFor({ requireAllSeasonsLeaving: false }).mode).toBe(
      'any'
    );
  });

  it('is any for a config predating the columns', () => {
    expect(seasonFallbackFor({}).mode).toBe('any');
  });

  it('reads an absent date preference as latest', () => {
    // The column defaults to true. A row loaded before the migration ran has no
    // value at all, and must not read as "earliest" - that would move the date
    // on every existing all-seasons library without anyone touching a setting.
    expect(seasonFallbackFor({}).useLatestSeasonDate).toBe(true);
    expect(
      seasonFallbackFor({ requireAllSeasonsLeaving: true }).useLatestSeasonDate
    ).toBe(true);
  });

  it('honours an explicit earliest', () => {
    expect(
      seasonFallbackFor({
        requireAllSeasonsLeaving: true,
        useLatestSeasonDate: false,
      })
    ).toEqual({ mode: 'all', useLatestSeasonDate: false });
  });

  it("carries the config's library id as the section scope", () => {
    expect(seasonFallbackFor({ libraryId: 3 }).librarySectionId).toBe(3);
    expect(seasonFallbackFor({}).librarySectionId).toBeUndefined();
  });
});

/**
 * Callers pre-filter collections with `hasDeletionSchedule` before fetching Plex
 * metadata for their members. It must accept exactly the collections
 * `computeDaysUntilAction` would go on to accept.
 */
describe('hasDeletionSchedule', () => {
  it('accepts a finite positive deleteAfterDays', () => {
    expect(hasDeletionSchedule(makeCollection({ deleteAfterDays: 30 }))).toBe(
      true
    );
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects an unusable deleteAfterDays (%s)',
    (deleteAfterDays) => {
      expect(
        hasDeletionSchedule(
          makeCollection({ deleteAfterDays: deleteAfterDays as number })
        )
      ).toBe(false);
    }
  );

  it('rejects a missing deleteAfterDays', () => {
    expect(
      hasDeletionSchedule(
        makeCollection({
          deleteAfterDays: undefined as unknown as number,
        })
      )
    ).toBe(false);
  });

  it('agrees with computeDaysUntilAction on every collection it rejects', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    const unusable = [0, -1, Number.NaN, Number.POSITIVE_INFINITY].map((d) =>
      makeCollection({
        deleteAfterDays: d as number,
        media: [makeMedia({ mediaServerId: '25417' })],
      })
    );

    for (const collection of unusable) {
      expect(hasDeletionSchedule(collection)).toBe(false);
      expect(computeDaysUntilAction([collection], '25417')).toBeNull();
    }

    vi.useRealTimers();
  });
});

/**
 * A season poster rolls up its episodes from episode-typed collections, under
 * the same any / all-earliest / all-latest setting a show poster rolls up its
 * seasons with. Dates below: an episode added on Jan N of a 30-day collection
 * has N - 1 days left on Jan 31.
 */
describe('season poster countdown from its episodes', () => {
  const SEASON = 's1';
  // Plex parentage: three episodes of s1, one of another season.
  const episodeSeasonKeys = new Map([
    ['e1', SEASON],
    ['e2', SEASON],
    ['e3', SEASON],
    ['x1', 's2'],
  ]);
  const episode = (key: string, day: number) =>
    makeMedia({
      mediaServerId: key,
      addDate: `2026-01-${String(day).padStart(2, '0')}T00:00:00.000Z`,
    });
  const episodes = (
    media: MaintainerrMedia[],
    partial: Partial<MaintainerrCollection> = {}
  ) => makeCollection({ type: 'episode', media, ...partial });

  const seasonDays = (
    collections: MaintainerrCollection[],
    dropdown: 'any' | 'all-earliest' | 'all-latest',
    totalEpisodes: number | undefined = 3
  ) =>
    computeDaysUntilAction(collections, SEASON, {
      mediaType: 'show',
      itemType: 'season',
      totalEpisodes,
      seasonFallback: {
        mode: dropdown === 'any' ? 'any' : 'all',
        useLatestSeasonDate: dropdown === 'all-latest',
        episodeSeasonKeys,
      },
    })?.days ?? null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const full = [
    episodes([episode('e1', 6), episode('e2', 11), episode('e3', 21)]),
  ];
  const partial = [episodes([episode('e1', 6), episode('e2', 11)])];

  it('any: the soonest episode date, even for a partly scheduled season', () => {
    expect(seasonDays(full, 'any')).toBe(5);
    expect(seasonDays(partial, 'any')).toBe(5);
  });

  it('all: earliest or latest once every episode is scheduled', () => {
    expect(seasonDays(full, 'all-earliest')).toBe(5);
    expect(seasonDays(full, 'all-latest')).toBe(20);
  });

  it('all: nothing while an episode of the season is staying', () => {
    expect(seasonDays(partial, 'all-earliest')).toBeNull();
    expect(seasonDays(partial, 'all-latest')).toBeNull();
  });

  it('all: nothing when the episode count cannot be proven', () => {
    // No leafCount from Plex.
    expect(
      computeDaysUntilAction(full, SEASON, {
        itemType: 'season',
        seasonFallback: {
          mode: 'all',
          useLatestSeasonDate: true,
          episodeSeasonKeys,
        },
      })
    ).toBeNull();
    // More rows than Plex has episodes: a stale row inflated the join.
    expect(seasonDays(full, 'all-latest', 2)).toBeNull();
  });

  it('ignores episodes of other seasons and episodes Plex could not place', () => {
    const collections = [
      episodes([episode('x1', 2), episode('unknown', 2), episode('e2', 11)]),
    ];

    expect(seasonDays(collections, 'any')).toBe(10);
    expect(seasonDays(collections, 'all-latest', 1)).toBe(10);
  });

  it('only episode-typed collections with a schedule contribute', () => {
    const collections = [
      episodes([episode('e1', 2)], { type: 'show' }),
      episodes([episode('e1', 3)], { type: 4 as unknown as string }),
      episodes([episode('e1', 4)], { deleteAfterDays: 0 }),
      episodes([episode('e2', 11)]),
    ];

    expect(seasonDays(collections, 'any')).toBe(10);
  });

  it('an episode in several collections counts once, at its soonest date', () => {
    const collections = [
      episodes([episode('e1', 6), episode('e2', 11), episode('e3', 21)]),
      // e3 again, on a 10-day schedule: 10 - 10 = 0 days left.
      episodes([episode('e3', 21)], { id: 2, deleteAfterDays: 10 }),
    ];

    expect(seasonDays(collections, 'any')).toBe(0);
    // Still three distinct episodes, so "all" is proven; e3 goes first now.
    expect(seasonDays(collections, 'all-earliest')).toBe(0);
    expect(seasonDays(collections, 'all-latest')).toBe(10);
  });

  it('a season in a season collection uses its own date, whatever its episodes say', () => {
    const collections = [
      makeCollection({ type: 'season', media: [episode(SEASON, 16)] }),
      episodes([episode('e1', 6)]),
    ];

    for (const dropdown of ['any', 'all-earliest', 'all-latest'] as const) {
      expect(seasonDays(collections, dropdown)).toBe(15);
    }
  });

  it('a season in several season collections takes the soonest', () => {
    const collections = [
      makeCollection({ type: 'season', media: [episode(SEASON, 16)] }),
      makeCollection({ id: 2, type: 'season', media: [episode(SEASON, 9)] }),
    ];

    expect(seasonDays(collections, 'all-latest')).toBe(8);
  });

  it('inherits nothing without the episode parentage or without a config', () => {
    expect(
      computeDaysUntilAction(full, SEASON, {
        itemType: 'season',
        totalEpisodes: 3,
        seasonFallback: { mode: 'any', useLatestSeasonDate: true },
      })
    ).toBeNull();
    expect(
      computeDaysUntilAction(full, SEASON, {
        itemType: 'season',
        totalEpisodes: 3,
      })
    ).toBeNull();
  });

  it('never reports episodes as leaving seasons', () => {
    expect(
      computeDaysUntilAction(full, SEASON, {
        itemType: 'season',
        totalEpisodes: 3,
        seasonFallback: {
          mode: 'any',
          useLatestSeasonDate: true,
          episodeSeasonKeys,
        },
      })?.childItemsMatched
    ).toBe(0);
  });
});

describe("show poster 'all' countdown through its seasons' episodes", () => {
  const SHOW = 'show-1';
  // Plex parentage: s1 has two episodes, s2 one; f1 belongs to another library's copy.
  const episodeSeasonKeys = new Map([
    ['e1', 's1'],
    ['e2', 's1'],
    ['e3', 's2'],
    ['f1e1', 'f1'],
  ]);
  const seasonDetails = new Map([
    ['s1', { showKey: SHOW, leafCount: 2 }],
    ['s2', { showKey: SHOW, leafCount: 1 }],
    ['f1', { showKey: 'foreign-show', leafCount: 1 }],
  ]);
  // deleteAfterDays 30, so a row added on January `day` has `day - 1` days left.
  const row = (key: string, day: number) =>
    makeMedia({
      mediaServerId: key,
      addDate: `2026-01-${String(day).padStart(2, '0')}T00:00:00.000Z`,
    });
  const episodes = (media: MaintainerrMedia[]) =>
    makeCollection({ type: 'episode', title: 'Episodes', media });
  const seasons = (media: MaintainerrMedia[]) =>
    makeCollection({ id: 2, type: 'season', title: 'Seasons', media });

  const show = (
    collections: MaintainerrCollection[],
    dropdown: 'any' | 'all-earliest' | 'all-latest',
    totalSeasons = 2
  ) =>
    computeDaysUntilAction(collections, SHOW, {
      mediaType: 'show',
      itemType: 'show',
      tmdbId: 100,
      totalSeasons,
      seasonFallback: {
        mode: dropdown === 'any' ? 'any' : 'all',
        useLatestSeasonDate: dropdown === 'all-latest',
        episodeSeasonKeys,
        seasonDetails,
      },
    });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const everyEpisode = [episodes([row('e1', 6), row('e2', 11), row('e3', 21)])];

  it('counts a season once every one of its episodes is scheduled', () => {
    // s1 is 5 (earliest) or 10 (latest), s2 is 20.
    expect(show(everyEpisode, 'all-earliest')?.days).toBe(5);
    expect(show(everyEpisode, 'all-latest')?.days).toBe(20);
    expect(show(everyEpisode, 'all-latest')?.childItemsMatched).toBe(2);
  });

  it('dates each season as its own poster would be dated', () => {
    // Only s1 in the show: latest must be its last episode, earliest its first.
    const s1Only = [episodes([row('e1', 6), row('e2', 11)])];

    expect(show(s1Only, 'all-latest', 1)?.days).toBe(10);
    expect(show(s1Only, 'all-earliest', 1)?.days).toBe(5);
  });

  it('stays silent while one episode of one season is staying', () => {
    const missing = [episodes([row('e1', 6), row('e3', 21)])];

    expect(show(missing, 'all-earliest')).toBeNull();
    expect(show(missing, 'all-latest')).toBeNull();
  });

  it('stays silent while a season has nothing scheduled at all', () => {
    expect(show(everyEpisode, 'all-latest', 3)).toBeNull();
  });

  it('mixes seasons in a season collection with seasons covered by episodes', () => {
    const mixed = [
      seasons([row('s2', 16)]),
      episodes([row('e1', 6), row('e2', 11)]),
    ];

    expect(show(mixed, 'all-earliest')?.days).toBe(5);
    const latest = show(mixed, 'all-latest');
    expect(latest?.days).toBe(15);
    expect(latest?.collection.title).toBe('Seasons');
    expect(latest?.childItemsMatched).toBe(2);
  });

  it("a season's own row wins over its episodes", () => {
    const both = [seasons([row('s2', 16)]), ...everyEpisode];

    // s2's episode says 20; its season row says 15.
    expect(show(both, 'all-latest')?.days).toBe(15);
  });

  it("a season's own row wins even when its date is unreadable", () => {
    const unreadable = [
      seasons([makeMedia({ mediaServerId: 's2', addDate: 'not-a-date' })]),
      ...everyEpisode,
    ];

    // The season poster shows nothing, so the show poster must not either.
    expect(show(unreadable, 'all-latest')).toBeNull();
  });

  it("ignores another library's episodes that share the tmdbId", () => {
    // s2 is staying; the foreign season is fully scheduled and would make two.
    const foreign = [episodes([row('e1', 6), row('e2', 11), row('f1e1', 21)])];

    expect(show(foreign, 'all-latest')).toBeNull();
  });

  it('needs the season details from Plex', () => {
    expect(
      computeDaysUntilAction(everyEpisode, SHOW, {
        mediaType: 'show',
        tmdbId: 100,
        totalSeasons: 2,
        seasonFallback: {
          mode: 'all',
          useLatestSeasonDate: true,
          episodeSeasonKeys,
        },
      })
    ).toBeNull();
  });

  it('does not need a tmdbId, since the episodes join on Plex parentage', () => {
    expect(
      computeDaysUntilAction(everyEpisode, SHOW, {
        mediaType: 'show',
        totalSeasons: 2,
        seasonFallback: {
          mode: 'all',
          useLatestSeasonDate: true,
          episodeSeasonKeys,
          seasonDetails,
        },
      })?.days
    ).toBe(20);
  });

  it("leaves 'any' as it was: soonest row, episodes not counted as seasons", () => {
    const partial = [episodes([row('e2', 11)])];

    expect(show(partial, 'any')?.days).toBe(10);
    expect(show(partial, 'any')?.childItemsMatched).toBe(0);
  });

  it('gives an episode its own date and never a rollup', () => {
    const episode = (key: string) =>
      computeDaysUntilAction(everyEpisode, key, {
        mediaType: 'show',
        itemType: 'episode',
        tmdbId: 100,
        seasonFallback: { mode: 'any', useLatestSeasonDate: true },
      });

    expect(episode('e2')?.days).toBe(10);
    expect(episode('unscheduled')).toBeNull();
  });
});

describe('collectEpisodeRowKeys', () => {
  it('collects keyed rows of scheduled episode collections in the library', () => {
    const keys = collectEpisodeRowKeys(
      [
        makeCollection({
          type: 'episode',
          libraryId: 2,
          media: [
            makeMedia({ mediaServerId: 'e1' }),
            makeMedia({ mediaServerId: undefined, plexId: 7 }),
            makeMedia({ mediaServerId: undefined, plexId: undefined }),
          ],
        }),
        // Same episode in a second collection.
        makeCollection({
          type: 'episode',
          libraryId: 2,
          media: [makeMedia({ mediaServerId: 'e1' })],
        }),
        makeCollection({
          type: 'season',
          libraryId: 2,
          media: [makeMedia({ mediaServerId: 'season' })],
        }),
        makeCollection({
          type: 'episode',
          libraryId: 2,
          deleteAfterDays: 0,
          media: [makeMedia({ mediaServerId: 'unscheduled' })],
        }),
        makeCollection({
          type: 'episode',
          libraryId: 3,
          media: [makeMedia({ mediaServerId: 'other-library' })],
        }),
      ],
      '2'
    );

    expect(keys).toEqual(new Set(['e1', '7']));
  });

  it('keeps a collection that names no library', () => {
    const keys = collectEpisodeRowKeys(
      [
        makeCollection({
          type: 'episode',
          libraryId: undefined as unknown as number,
          media: [makeMedia({ mediaServerId: 'e1' })],
        }),
      ],
      '2'
    );

    expect(keys).toEqual(new Set(['e1']));
  });
});
