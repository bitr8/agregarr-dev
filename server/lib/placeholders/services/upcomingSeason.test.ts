import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  root: '',
  batch: vi.fn(),
  toCreate: vi.fn<(lib: string, items: unknown[]) => Promise<unknown[]>>(),
  trailer: '',
  records: [] as object[],
  removed: vi.fn(),
}));

vi.mock('@server/lib/settings', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSettings: () => ({
    main: {
      placeholderEditions: false,
      placeholderTVRootFolders: { '1': mocks.root },
    },
    plex: {
      libraries: [],
      collectionConfigs: [{ id: 'c', libraryId: '1' }],
    },
  }),
}));
vi.mock('@server/lib/plexVersion', () => ({
  ensurePlexVersion: async () => undefined,
  plexVersionKnown: () => true,
  plexSupportsTvEditions: () => false,
}));
vi.mock('@server/lib/collections/sources/comingsoon/comingSoonFetch', () => ({
  enrichWithTMDBReleaseDates: async (items: { airDate?: string }[]) => {
    for (const item of items) item.airDate = '2020-01-01';
  },
}));
vi.mock('@server/datasource', () => ({
  getRepository: () => ({
    findOne: async () => null,
    find: async () => mocks.records,
    remove: mocks.removed,
  }),
}));
vi.mock('@server/lib/placeholders/trailerDownload', () => ({
  downloadTrailer: async () => {
    await fs.writeFile(mocks.trailer, 'x');
    return mocks.trailer;
  },
}));
vi.mock('./unmatchedPlaceholderCache', () => ({
  filterRecentlyUnmatched: mocks.toCreate,
}));
vi.mock('@server/lib/placeholders/helpers/placeholderPathHelpers', () => ({
  getPlaceholderRootFolder: () => mocks.root,
}));

import { cleanupPlaceholdersForConfig } from './PlaceholderCleanup';
import { placeholderContextService } from './PlaceholderContextService';
import {
  createPlaceholderFile,
  processPlaceholdersForMissingItems,
} from './PlaceholderCreation';
import { discoverPlaceholdersFromMarkers } from './PlaceholderDiscovery';

const FOLDER = 'Some Show (2020)';
const sonarrHas = (latestSeasonWithFiles?: number) =>
  mocks.batch.mockResolvedValue({
    moviesByTmdbId: new Map(),
    showsByTvdbId: new Map([
      [20, { downloaded: true, latestSeasonWithFiles, folderName: FOLDER }],
    ]),
  });

beforeEach(async () => {
  mocks.root = await fs.mkdtemp(path.join(os.tmpdir(), 'ph-upcoming-'));
  mocks.trailer = `${mocks.root}.mp4`;
  mocks.toCreate.mockReset().mockResolvedValue([]);
  vi.spyOn(
    placeholderContextService,
    'batchCheckDownloadStatus'
  ).mockImplementation(mocks.batch);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(mocks.root, { recursive: true, force: true });
});

describe('creating a placeholder for a show Sonarr has older seasons of', () => {
  const run = (items: object[], shows: object[] = [], children = [1]) =>
    processPlaceholdersForMissingItems(
      items.map((item) => ({
        tmdbId: 10,
        tvdbId: 20,
        mediaType: 'tv',
        title: 'Some Show',
        airDate: '2020-01-01',
        originalPosition: 1,
        source: 'sonarr',
        ...item,
      })) as never,
      {
        type: 'comingsoon',
        name: 'c',
        libraryId: '1',
        includeAllReleasedItems: true,
        createPlaceholdersForMissing: true,
      } as never,
      {
        getLibraryContents: async () => ({ items: shows, totalSize: 0 }),
        getMetadata: async () => ({
          type: 'show',
          Children: { Metadata: children.map((index) => ({ index })) },
        }),
      } as never
    );
  const wanted = async (...args: Parameters<typeof run>) => {
    await run(...args);
    return mocks.toCreate.mock.calls.length > 0;
  };

  it.each([
    ['the upcoming season has no files', 2, 3, true],
    ['the upcoming season has files', 3, 3, false],
    ['the source gave no season', 2, undefined, false],
    ['Sonarr sent no season counts', undefined, 3, false],
  ])('when %s', async (_, latest, season, expected) => {
    sonarrHas(latest);
    expect(await wanted([{ seasonNumber: season }])).toBe(expected);
  });

  it("stays out of the real show's folder", async () => {
    sonarrHas(2);
    await fs.mkdir(path.join(mocks.root, FOLDER, 'Season 01'), {
      recursive: true,
    });
    expect(await wanted([{ seasonNumber: 3 }])).toBe(false);
  });

  it("doesn't trust season numbers from anywhere but Sonarr", async () => {
    sonarrHas(2);
    expect(await wanted([{ seasonNumber: 3, source: 'tmdb' }])).toBe(false);
  });

  it.each([
    ['a TVDB id only', { title: 'Renamed', Guid: [{ id: 'tvdb://20' }] }],
    ['no ids', { title: 'some show' }],
    ['an IMDb id only', { title: 'Some Show', Guid: [{ id: 'imdb://tt1' }] }],
  ])('skips a real show Plex has in this library with %s', async (_, show) => {
    sonarrHas(2);
    const shows = [{ ratingKey: '1', type: 'show', ...show }];
    expect(await wanted([{ seasonNumber: 3 }], shows, [0, 1])).toBe(false);
    expect(await wanted([{ seasonNumber: 3 }], shows, [0])).toBe(true);
  });

  it('still counts a folder that only holds a placeholder', async () => {
    sonarrHas(2);
    await fs.mkdir(path.join(mocks.root, FOLDER, 'Season 00'), {
      recursive: true,
    });
    expect(await wanted([{ seasonNumber: 3 }])).toBe(true);
  });
});

describe('the season saved with a placeholder', () => {
  const create = async (item: object) => {
    const file = await createPlaceholderFile(
      {
        tmdbId: 10,
        tvdbId: 20,
        title: 'Some Show',
        mediaType: 'tv',
        ...item,
      } as never,
      '1',
      FOLDER
    );
    return JSON.parse(
      await fs.readFile(
        path.join(path.dirname(file as string), '.comingsoon'),
        'utf-8'
      )
    );
  };

  it('is the one the source listed', async () => {
    expect(
      (await create({ seasonNumber: 3, placeholderSeason: 3 })).seasonNumber
    ).toBe(3);
  });

  it('is left out when only TMDB filled it in', async () => {
    expect(await create({ seasonNumber: 5 })).not.toHaveProperty(
      'seasonNumber'
    );
  });
});

describe('cleaning up a placeholder', () => {
  const kept = async (marker: object) => {
    const dir = path.join(mocks.root, FOLDER, 'Season 00');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, '.comingsoon'),
      JSON.stringify({ title: 'Some Show', tmdbId: 10, tvdbId: 20, ...marker })
    );
    const [found] = await discoverPlaceholdersFromMarkers(
      {
        getLibraryContents: async () => ({ items: [], totalSize: 0 }),
      } as never,
      '1',
      mocks.root,
      { '1': [] }
    );
    return found.needsTitleFix;
  };

  it('waits for its own season', async () => {
    sonarrHas(2);
    expect(await kept({ seasonNumber: 3 })).toBe(true);
    sonarrHas(3);
    expect(await kept({ seasonNumber: 3 })).toBe(false);
  });

  it('goes when a later season arrives first', async () => {
    sonarrHas(4);
    expect(await kept({ seasonNumber: 3 })).toBe(false);
  });

  it('counts any season when none was saved', async () => {
    sonarrHas(2);
    expect(await kept({})).toBe(false);
  });
});

describe('a placeholder Coming Soon no longer lists', () => {
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86_400_000).toISOString();
  const markerPath = () =>
    path.join(mocks.root, FOLDER, 'Season 00', '.comingsoon');
  const removed = async (marker: object, listed = 99) => {
    await fs.mkdir(path.dirname(markerPath()), { recursive: true });
    await fs.writeFile(
      path.join(path.dirname(markerPath()), 'S00E00.Trailer.mp4'),
      'x'
    );
    await fs.writeFile(
      markerPath(),
      JSON.stringify({ title: 'Some Show', tmdbId: 10, tvdbId: 20, ...marker })
    );
    mocks.removed.mockReset();
    mocks.records = [
      {
        configId: 'c',
        mediaType: 'tv',
        tmdbId: 10,
        title: 'Some Show',
        placeholderPath: `${FOLDER}/Season 00/S00E00.Trailer.mp4`,
        createdAt: new Date(day(-60)),
      },
    ];
    vi.spyOn(
      placeholderContextService,
      'getPlaceholderContext'
    ).mockResolvedValue({ releaseDate: '2020-01-01' } as never);
    await cleanupPlaceholdersForConfig(
      { id: 'c', name: 'c', libraryId: '1', type: 'comingsoon' } as never,
      {} as never,
      undefined,
      new Set([listed])
    );
    return mocks.removed.mock.calls.length > 0;
  };
  const saved = async () =>
    JSON.parse(await fs.readFile(markerPath(), 'utf-8'));

  it('stays for a week after it drops off, then goes', async () => {
    expect(await removed({ seasonNumber: 3 })).toBe(false);
    expect(
      Date.now() - new Date((await saved()).orphanedAt).getTime()
    ).toBeLessThan(60_000);
    expect(await removed({ seasonNumber: 3, orphanedAt: day(-6) })).toBe(false);
    expect(await removed({ seasonNumber: 3, orphanedAt: day(-9) })).toBe(true);
  });

  it('starts over if it is listed again', async () => {
    expect(await removed({ seasonNumber: 3, orphanedAt: day(-9) }, 10)).toBe(
      false
    );
    expect(await saved()).not.toHaveProperty('orphanedAt');
  });

  it("uses the show's first air date when no season was saved", async () => {
    expect(await removed({})).toBe(true);
  });
});
