import type { PlexLibraryItem } from '@server/api/plexapi';
import { describe, expect, it, vi } from 'vitest';

const mockCheckMonitoringStatus = vi.fn();
vi.mock(
  '@server/lib/overlays/OverlayContextBuilder',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    checkMonitoringStatus: (...args: unknown[]) =>
      mockCheckMonitoringStatus(...args),
  })
);
const mockSavedSeason = vi.fn<() => Promise<number | undefined>>();
vi.mock(
  '@server/lib/placeholders/helpers/placeholderSeason',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    savedPlaceholderSeason: () => mockSavedSeason(),
  })
);

import {
  findPlaceholderShowKeys,
  hasOwnSeasonPoster,
  isPlaceholderSpecialsSeason,
  partitionPlaceholderSeasons,
  placeholderSonarrStatus,
  plexPlaceholderShowResolver,
  shouldSkipPlaceholderSeason,
  showPosterPlaceholderResolver,
} from './placeholderSeasons';

const season = (
  ratingKey: string,
  parentRatingKey: string,
  thumb?: string,
  index = 0
) =>
  ({
    ratingKey,
    parentRatingKey,
    thumb,
    index,
    type: 'season',
  } as unknown as PlexLibraryItem);

const show = (ratingKey: string, editionTitle?: string) =>
  ({ ratingKey, editionTitle, type: 'show' } as unknown as PlexLibraryItem);

describe('placeholder season skipping', () => {
  const inherited = season('s1', 'show1', '/library/metadata/show1/thumb/1');
  const own = season('s2', 'show2', '/library/metadata/s2/thumb/1');

  it('detects whether a season has its own poster', () => {
    expect(hasOwnSeasonPoster(inherited)).toBe(false);
    expect(hasOwnSeasonPoster(own)).toBe(true);
    expect(hasOwnSeasonPoster(season('s3', 'show3'))).toBe(false);
  });

  it('skips only a poster-less season of a placeholder show', () => {
    expect(shouldSkipPlaceholderSeason(inherited, true)).toBe(true);
    expect(shouldSkipPlaceholderSeason(own, true)).toBe(false);
    expect(shouldSkipPlaceholderSeason(inherited, false)).toBe(false);
  });

  it('finds placeholder shows by edition or Specials-only seasons', () => {
    const keys = findPlaceholderShowKeys(
      [show('a', 'Trailer'), show('b'), show('c'), show('d')],
      [
        season('sa', 'a', undefined, 0),
        season('sb', 'b', undefined, 0),
        season('sc1', 'c', undefined, 0),
        season('sc2', 'c', undefined, 1),
      ]
    );
    expect([...keys].sort()).toEqual(['a', 'b']);
  });

  it('partitions seasons, keeping own-poster and non-placeholder ones', async () => {
    const real = season('s4', 'show4', '/library/metadata/show4/thumb/1');
    const { kept, skipped } = await partitionPlaceholderSeasons(
      [inherited, own, real],
      (key) => key === 'show1' || key === 'show2'
    );
    expect(skipped).toEqual([inherited]);
    expect(kept).toEqual([own, real]);
  });

  it('resolves the parent show through Plex and fails open on errors', async () => {
    const calls: string[] = [];
    const plexApi = {
      getMetadata: async (key: string) => {
        calls.push(key);
        if (key === 'boom') throw new Error('plex down');
        return { ratingKey: key, type: 'show', editionTitle: 'Trailer' };
      },
    } as never;
    const a = season('x1', 'ph', '/library/metadata/ph/thumb/1');
    const b = season('x2', 'ph', '/library/metadata/ph/thumb/2');
    const c = season('x3', 'boom', '/library/metadata/boom/thumb/1');
    const { kept, skipped } = await partitionPlaceholderSeasons(
      [a, b, c],
      plexPlaceholderShowResolver(plexApi)
    );
    expect(skipped).toEqual([a, b]);
    expect(kept).toEqual([c]);
    expect(calls).toEqual(['ph', 'boom']);
  });

  it('recognises a legacy placeholder show from its children', async () => {
    const plexApi = {
      getMetadata: async (
        key: string,
        options?: { includeChildren?: boolean }
      ) => ({
        ratingKey: key,
        type: 'show',
        leafCount: 1,
        ...(options?.includeChildren && {
          Children: { Metadata: [{ index: 0 }] },
        }),
      }),
    } as never;
    const legacy = season('x4', 'old', '/library/metadata/old/thumb/1');
    const { skipped } = await partitionPlaceholderSeasons(
      [legacy],
      plexPlaceholderShowResolver(plexApi)
    );
    expect(skipped).toEqual([legacy]);
  });
});

describe('placeholder Specials season', () => {
  const specials = season('sp', 'show', '/library/metadata/sp/thumb/1', 0);

  it("takes the show's verdict", async () => {
    expect(await isPlaceholderSpecialsSeason(specials, async () => true)).toBe(
      true
    );
    expect(await isPlaceholderSpecialsSeason(specials, async () => false)).toBe(
      false
    );
  });

  it.each([
    ['a regular season', season('s1', 'show', undefined, 1)],
    [
      'a Specials season with more than the trailer',
      { ...specials, leafCount: 2 },
    ],
  ])('looks up no show for %s', async (_, item) => {
    const isPlaceholderShow = vi.fn(async () => true);
    expect(await isPlaceholderSpecialsSeason(item, isPlaceholderShow)).toBe(
      false
    );
    expect(isPlaceholderShow).not.toHaveBeenCalled();
  });
});

const seasons = [
  [1, 10, 9],
  [2, 8, 8],
  [3, 2, 0],
].map(([seasonNumber, episodeCount, episodeFileCount]) => ({
  seasonNumber,
  monitored: true,
  statistics: { episodeCount, episodeFileCount },
})) as never;

describe("a placeholder's Sonarr status", () => {
  it('covers only the season it waits for', async () => {
    mockSavedSeason.mockResolvedValueOnce(3);
    expect(await placeholderSonarrStatus(1, seasons)).toEqual({
      hasFile: false,
      missingEpisodeCount: 2,
    });
  });

  it('changes nothing without a saved season or when it cannot be read', async () => {
    mockSavedSeason.mockResolvedValueOnce(undefined);
    expect(await placeholderSonarrStatus(1, seasons)).toEqual({});
    mockSavedSeason.mockRejectedValueOnce(new Error('db'));
    expect(await placeholderSonarrStatus(1, seasons)).toEqual({});
  });
});

describe("the show poster's placeholder verdict", () => {
  const plexWith = (seasonIndexes: number[]) =>
    ({
      getMetadata: async () => ({
        type: 'show',
        Guid: [{ id: 'tvdb://1' }, { id: 'tmdb://42' }],
        Children: { Metadata: seasonIndexes.map((index) => ({ index })) },
      }),
    } as never);

  it('stays a placeholder until Sonarr has a file', async () => {
    mockCheckMonitoringStatus.mockResolvedValueOnce({});
    expect(await showPosterPlaceholderResolver(plexWith([0]))('show')).toBe(
      true
    );
    mockCheckMonitoringStatus.mockResolvedValueOnce({ hasFile: true });
    expect(await showPosterPlaceholderResolver(plexWith([0]))('show')).toBe(
      false
    );
    expect(mockCheckMonitoringStatus).toHaveBeenLastCalledWith(
      42,
      'show',
      undefined,
      undefined
    );
  });

  it('stays a placeholder while Sonarr only has older seasons', async () => {
    const verdict = async (saved: number | undefined) => {
      mockSavedSeason.mockResolvedValueOnce(saved);
      mockCheckMonitoringStatus.mockResolvedValueOnce({
        hasFile: true,
        sonarrSeasons: seasons,
      });
      return showPosterPlaceholderResolver(plexWith([0]))('show');
    };
    expect(await verdict(3)).toBe(true);
    expect(await verdict(2)).toBe(false);
    expect(await verdict(undefined)).toBe(false);
  });

  it('looks up only candidate shows when full sync knows them', async () => {
    const getMetadata = vi.fn(async () => ({
      type: 'show',
      Children: { Metadata: [{ index: 0 }] },
    }));
    const resolve = showPosterPlaceholderResolver(
      { getMetadata } as never,
      undefined,
      new Set(['ph'])
    );
    expect(await resolve('real')).toBe(false);
    expect(await resolve('ph')).toBe(true);
    expect(getMetadata.mock.calls).toEqual([['ph', { includeChildren: true }]]);
  });

  it('asks Sonarr nothing about a real show', async () => {
    mockCheckMonitoringStatus.mockClear();
    expect(await showPosterPlaceholderResolver(plexWith([0, 1]))('show')).toBe(
      false
    );
    expect(mockCheckMonitoringStatus).not.toHaveBeenCalled();
  });
});
