process.env.TZ = 'Australia/Sydney';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  sonarrChildScope,
  summariseSeasonCompletion,
  summariseShowCompletion,
  summariseSonarrEpisodeLists,
  type SonarrEpisodeRow,
} from './sonarrEpisodeSummary';
import {
  abbott,
  alwaysSunny,
  americanDad,
  dexterResurrection,
  officeUs,
  outlanderBomb,
  yellowjackets,
} from './sonarrRealRows.fixture';

const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers();
  at('2026-12-19T07:15:00Z');
});
afterEach(() => vi.useRealTimers());

const season = (rows: SonarrEpisodeRow[], n: number) =>
  summariseSeasonCompletion(rows, n);

describe('seasonReleaseStatus', () => {
  it('is complete when an aired season finale flag closes a fully aired season', () => {
    expect(season(outlanderBomb, 2)).toMatchObject({
      seasonReleaseStatus: 'complete',
      seasonCompletedDate: '2026-11-28T01:00:00Z',
      daysSinceSeasonCompleted: 21,
    });
    expect(season(outlanderBomb, 1).seasonReleaseStatus).toBe('complete');
  });

  it('is airing when the flagged finale has not aired', () => {
    const s = season(dexterResurrection, 2);
    expect(s.seasonReleaseStatus).toBe('airing');
    expect(s.releasedEpisodeCount).toBe(7);
    expect(s.seasonCompletedDate).toBeUndefined();
    expect(s.daysSinceSeasonCompleted).toBeUndefined();
  });

  it('is airing when files exist for episodes that have not aired', () => {
    const s = season(yellowjackets, 4);
    expect(s.seasonReleaseStatus).toBe('airing');
    expect(s.releasedEpisodeCount).toBe(4);
    expect(s.localReleasedEpisodeCount).toBe(4);
    expect(s.missingReleasedEpisodeCount).toBe(0);
    expect(s.seasonLocalStatus).toBe('all');
  });

  it('never lets an aired midseason flag complete a season', () => {
    expect(season(abbott, 6).seasonReleaseStatus).toBe('airing');
  });

  it('is absent for a fully aired season with no flag and no later season', () => {
    const s = season(alwaysSunny, 18);
    expect(s.seasonReleaseStatus).toBeUndefined();
    expect(s.seasonCompletedDate).toBeUndefined();
    expect(s.releasedEpisodeCount).toBe(10);
  });

  it('is complete with no flag when a later season has aired', () => {
    const unflagged = alwaysSunny.map((e) =>
      e.seasonNumber === 17 ? { ...e, finaleType: null } : e
    );
    expect(season(unflagged, 17)).toMatchObject({
      seasonReleaseStatus: 'complete',
      seasonCompletedDate: '2025-08-21T02:00:00Z',
    });
  });

  it('does not complete a season off a later season with nothing aired', () => {
    const unflagged = alwaysSunny
      .filter((e) => e.seasonNumber === 17)
      .map((e) => ({ ...e, finaleType: null }));
    const future = [
      {
        seasonNumber: 18,
        episodeNumber: 1,
        airDateUtc: '2027-02-01T00:00:00Z',
      },
    ];
    expect(season([...unflagged, ...future], 17).seasonReleaseStatus).toBe(
      undefined
    );
  });

  it('is upcoming when nothing has aired, and counts undated rows as not aired', () => {
    const rows: SonarrEpisodeRow[] = [
      { seasonNumber: 5, episodeNumber: 1, airDateUtc: '2027-02-01T00:00:00Z' },
      { seasonNumber: 5, episodeNumber: 2 },
    ];
    expect(season(rows, 5)).toMatchObject({
      seasonReleaseStatus: 'upcoming',
      releasedEpisodeCount: 0,
    });
    expect(season(rows, 5).seasonLocalStatus).toBeUndefined();
    const half: SonarrEpisodeRow[] = [
      { seasonNumber: 5, episodeNumber: 1, airDateUtc: '2026-12-01T00:00:00Z' },
      { seasonNumber: 5, episodeNumber: 2, finaleType: 'season' },
    ];
    expect(season(half, 5).seasonReleaseStatus).toBe('airing');
  });

  it('completes American Dad S3 whose flags sit on E9 and E19', () => {
    expect(season(americanDad, 3).seasonReleaseStatus).toBe('complete');
  });

  it('knows nothing about a season with no rows', () => {
    expect(season(outlanderBomb, 9)).toEqual({});
  });
});

describe('released but missing', () => {
  it('reports a released season with no files', () => {
    expect(season(officeUs, 9)).toMatchObject({
      seasonLocalStatus: 'none',
      releasedEpisodeCount: 23,
      localReleasedEpisodeCount: 0,
      missingReleasedEpisodeCount: 23,
    });
  });

  it('reports a partly local season', () => {
    expect(season(americanDad, 3)).toMatchObject({
      seasonLocalStatus: 'partial',
      localReleasedEpisodeCount: 1,
      missingReleasedEpisodeCount: 18,
    });
  });

  it('rolls seasons up for the show poster', () => {
    const show = summariseShowCompletion([
      ...officeUs,
      ...americanDad,
      ...outlanderBomb,
      ...yellowjackets,
    ]);
    expect(show).toEqual({
      releasedSeasonCount: 5,
      completeSeasonCount: 4,
      missingReleasedSeasonCount: 1,
      partialReleasedSeasonCount: 1,
      missingReleasedEpisodeCount: 23 + 18,
    });
  });

  it('ignores monitored state and specials', () => {
    const rows: SonarrEpisodeRow[] = [
      ...officeUs.map((e) => ({ ...e, monitored: false })),
      { seasonNumber: 0, episodeNumber: 1, airDateUtc: '2020-01-01T00:00:00Z' },
    ];
    expect(summariseShowCompletion(rows).missingReleasedSeasonCount).toBe(1);
    expect(summariseShowCompletion(rows).releasedSeasonCount).toBe(1);
    expect(summariseShowCompletion([])).toEqual({});
  });
});

describe('scoped event fields', () => {
  const lists = [[...outlanderBomb, ...yellowjackets]];

  it('counts only the season on a season poster', () => {
    at('2026-11-28T03:00:00Z');
    const whole = summariseSonarrEpisodeLists(lists);
    const s4 = summariseSonarrEpisodeLists(lists, {}, { seasonNumber: 4 });
    const s2 = summariseSonarrEpisodeLists(lists, {}, { seasonNumber: 2 });
    expect(whole.episodesAiringToday).toBe(1);
    expect(s2.episodesAiringToday).toBe(1);
    expect(s2.todaySeasonNumber).toBe(2);
    expect(s4.episodesAiringToday).toBe(0);
    expect(s4.nextFinaleType).toBe('series');
    expect(s2.nextFinaleType).toBe('season');
    expect(s4.lastAiredSeasonNumber).toBe(4);
  });

  it('sets the downloaded flags on the season holding those episodes, never on an episode', () => {
    const targets = {
      nextEpisode: { seasonNumber: 4, episodeNumber: 5 },
      nextSeason: { seasonNumber: 4, episodeNumber: 1 },
    };
    const whole = summariseSonarrEpisodeLists(lists, targets);
    expect(whole.nextEpisodeDownloaded).toBe(true);
    expect(
      summariseSonarrEpisodeLists(lists, targets, { seasonNumber: 4 })
    ).toMatchObject({
      nextEpisodeDownloaded: true,
      nextSeasonDownloaded: true,
    });
    for (const scope of [
      { seasonNumber: 2 },
      { seasonNumber: 4, episodeNumber: 5 },
    ]) {
      const s = summariseSonarrEpisodeLists(lists, targets, scope);
      expect(s.nextEpisodeDownloaded).toBeUndefined();
      expect(s.nextSeasonDownloaded).toBeUndefined();
    }
  });

  it('scopes the next undownloaded episode to the season', () => {
    const s = summariseSonarrEpisodeLists(
      [[...dexterResurrection, ...yellowjackets]],
      {},
      { seasonNumber: 4 }
    );
    expect(s.nextUndownloadedSeasonNumber).toBe(4);
    expect(s.nextUndownloadedEpisodeNumber).toBe(6);
  });

  it('gives an episode card its own air day fields before, on and after the day', () => {
    const card = { seasonNumber: 2, episodeNumber: 10 };
    at('2026-11-27T03:00:00Z');
    const before = summariseSonarrEpisodeLists(lists, {}, card);
    expect(before.daysSinceEpisodeAired).toBe(-1);
    expect(before.episodesAiringToday).toBe(0);
    at('2026-11-28T00:30:00Z');
    const early = summariseSonarrEpisodeLists(lists, {}, card);
    at('2026-11-28T10:00:00Z');
    const late = summariseSonarrEpisodeLists(lists, {}, card);
    for (const s of [early, late]) {
      expect(s.episodesAiringToday).toBe(1);
      expect(s.daysSinceEpisodeAired).toBe(0);
      expect(s.episodeAirDate).toBe('2026-11-28T01:00:00Z');
    }
    at('2026-12-01T03:00:00Z');
    expect(
      summariseSonarrEpisodeLists(lists, {}, card).daysSinceEpisodeAired
    ).toBe(3);
  });

  it('sets episodeFinaleType only on the flagged episode', () => {
    const e10 = summariseSonarrEpisodeLists(
      lists,
      {},
      { seasonNumber: 2, episodeNumber: 10 }
    );
    const e9 = summariseSonarrEpisodeLists(
      lists,
      {},
      { seasonNumber: 2, episodeNumber: 9 }
    );
    expect(e10.episodeFinaleType).toBe('season');
    expect(e9.episodeFinaleType).toBeUndefined();
    expect(e9.episodeAirDate).toBeDefined();
  });

  it('keeps Phase 3 fields off episode cards', () => {
    const e = summariseSonarrEpisodeLists(
      lists,
      {},
      { seasonNumber: 2, episodeNumber: 10 }
    );
    expect(e.seasonReleaseStatus).toBeUndefined();
    expect(e.releasedEpisodeCount).toBeUndefined();
    expect(e.releasedSeasonCount).toBeUndefined();
  });

  it('returns nothing for specials, missing seasons, missing episodes', () => {
    expect(summariseSonarrEpisodeLists(lists, {}, { seasonNumber: 0 })).toEqual(
      {}
    );
    expect(summariseSonarrEpisodeLists(lists, {}, { seasonNumber: 9 })).toEqual(
      {}
    );
    expect(
      summariseSonarrEpisodeLists(
        lists,
        {},
        { seasonNumber: 2, episodeNumber: 99 }
      )
    ).toEqual({});
  });

  it('gives an undated episode no air date fields', () => {
    const rows: SonarrEpisodeRow[] = [{ seasonNumber: 1, episodeNumber: 1 }];
    const s = summariseSonarrEpisodeLists(
      [rows],
      {},
      { seasonNumber: 1, episodeNumber: 1 }
    );
    expect(s.episodeAirDate).toBeUndefined();
    expect(s.daysSinceEpisodeAired).toBeUndefined();
  });

  it('merges instances before scoping', () => {
    const a = outlanderBomb.map((e) => ({ ...e, hasFile: false }));
    const s = summariseSonarrEpisodeLists(
      [a, outlanderBomb],
      {},
      {
        seasonNumber: 2,
      }
    );
    expect(s.localReleasedEpisodeCount).toBe(10);
  });
});

describe('episode card across instances', () => {
  const card = { seasonNumber: 2, episodeNumber: 10 };

  it('takes the air date from whichever instance has one', () => {
    const undated = [{ seasonNumber: 2, episodeNumber: 10, finaleType: null }];
    const dated = [
      {
        seasonNumber: 2,
        episodeNumber: 10,
        airDateUtc: '2026-11-28T01:00:00Z',
        finaleType: 'season',
      },
    ];
    const s = summariseSonarrEpisodeLists([undated, dated], {}, card);
    expect(s.lastAiredEpisodeDate).toBe('2026-11-28T01:00:00Z');
    expect(s.episodeAirDate).toBe('2026-11-28T01:00:00Z');
    expect(s.daysSinceEpisodeAired).toBe(21);
    expect(s.episodeFinaleType).toBe('season');
  });

  it('has no airing-today count when no instance dates the episode', () => {
    const s = summariseSonarrEpisodeLists(
      [[{ seasonNumber: 2, episodeNumber: 10 }]],
      {},
      card
    );
    expect(s.episodesAiringToday).toBeUndefined();
    expect(s.episodeAirDate).toBeUndefined();
  });
});

describe('sonarrChildScope', () => {
  const parent = [{ id: 'tmdb://117488' }, { id: 'tvdb://399731' }];

  it('reads the parent show ids and the season from the item', () => {
    expect(sonarrChildScope({ type: 'season', index: 4 }, parent)).toEqual({
      tmdbId: 117488,
      tvdbId: 399731,
      scope: { seasonNumber: 4, episodeNumber: undefined },
    });
  });

  it('lets overrides win and reads the episode from parentIndex and index', () => {
    expect(
      sonarrChildScope({ type: 'episode', parentIndex: 1, index: 2 }, parent, {
        seasonNumber: 3,
        episodeNumber: 7,
      })?.scope
    ).toEqual({ seasonNumber: 3, episodeNumber: 7 });
    expect(
      sonarrChildScope({ type: 'episode', parentIndex: 1, index: 2 }, parent)
        ?.scope
    ).toEqual({ seasonNumber: 1, episodeNumber: 2 });
  });

  it('has no scope for Specials', () => {
    expect(
      sonarrChildScope({ type: 'season', index: 0 }, parent)
    ).toBeUndefined();
    expect(
      sonarrChildScope({ type: 'episode', parentIndex: 0, index: 3 }, parent)
    ).toBeUndefined();
  });

  it('has no scope for shows, orphans or items without numbers', () => {
    expect(sonarrChildScope({ type: 'show' }, parent)).toBeUndefined();
    expect(sonarrChildScope({ type: 'season', index: 1 }, undefined)).toBe(
      undefined
    );
    expect(sonarrChildScope({ type: 'season' }, parent)).toBeUndefined();
    expect(
      sonarrChildScope({ type: 'episode', parentIndex: 1 }, parent)
    ).toBeUndefined();
  });
});
