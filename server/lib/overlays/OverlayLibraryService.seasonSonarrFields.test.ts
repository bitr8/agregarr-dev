import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetSettings = vi.fn();
vi.mock('@server/lib/settings', () => ({
  getSettings: () => mockGetSettings(),
}));

vi.mock(
  '@server/lib/collections/services/PreExistingCollectionConfigService',
  () => ({ preExistingCollectionConfigService: { getConfigs: () => [] } })
);

const mockFindOne = vi.fn();
const mockFindByIds = vi.fn();
vi.mock('@server/datasource', () => ({
  getRepository: (entity: { name: string }) =>
    entity.name === 'OverlayLibraryConfig'
      ? { findOne: mockFindOne }
      : { findByIds: mockFindByIds },
}));

vi.mock('@server/lib/collections/core/CollectionUtilities', () => ({
  getAdminUser: () => Promise.resolve({ plexToken: 'token' }),
}));

const mockGetMetadataBatch = vi.fn();
const mockGetMetadata = vi.fn();
vi.mock('@server/api/plexapi', () => ({
  default: class {
    getMetadataBatch = mockGetMetadataBatch;
    getMetadata = mockGetMetadata;
    getMetadataSafe = () => Promise.resolve({ status: 'not_found' });
    plexClient = { query: () => Promise.resolve({}) };
  },
}));

vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: { getItemMetadata: () => Promise.resolve(undefined) },
}));

const NOW = new Date('2026-12-20T12:00:00.000Z');
const UPCOMING_TV = {
  name: 'Upcoming Show',
  first_air_date: '2026-12-25',
  next_episode_to_air: {
    air_date: '2026-12-25',
    season_number: 1,
    episode_number: 1,
  },
  seasons: [
    { season_number: 0, air_date: '2026-06-01' },
    { season_number: 1, air_date: '2026-12-25' },
  ],
  external_ids: { tvdb_id: 500 },
};
// Mid-season: S2 premiered 14 days ago, its E3 airs in 7 days, S3 premieres in 71
const AIRING_TV = {
  name: 'Airing Show',
  first_air_date: '2024-01-10',
  next_episode_to_air: {
    air_date: '2026-12-27',
    season_number: 2,
    episode_number: 3,
  },
  seasons: [
    { season_number: 0, air_date: '2023-11-01' },
    { season_number: 1, air_date: '2024-01-10' },
    { season_number: 2, air_date: '2026-12-06' },
    { season_number: 3, air_date: '2027-03-01' },
    { season_number: 4, air_date: null },
  ],
  external_ids: { tvdb_id: 501 },
};
const mockGetTvShow = vi.fn();
vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getTvShow = mockGetTvShow;
  },
}));

const mockGetSeries = vi.fn();
const mockGetEpisodes = vi.fn();
vi.mock('@server/api/servarr/sonarr', () => ({
  default: class {
    getSeries = mockGetSeries;
    getEpisodesBySeries = mockGetEpisodes;
    getTags = () => Promise.resolve([{ id: 3, label: 'anime' }]);
  },
}));

const mockGetImdbRatings = vi.fn();
vi.mock('@server/api/imdbRatings', () => ({
  default: class {
    getRatings = mockGetImdbRatings;
  },
}));

// Stops the render at the hash step, which receives the finished context
const mockHash = vi.fn();
vi.mock('@server/utils/metadataHashing', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  calculateOverlayInputHash: (config: unknown) => mockHash(config),
}));

import { MaintainerrArrAction } from '@server/api/maintainerr';
import PlexAPI from '@server/api/plexapi';
import { overlayLibraryService } from './OverlayLibraryService';
import { buildOverlaySyncItems } from './overlaySyncItems';

const svc = overlayLibraryService as unknown as {
  applyOverlaysToCollectionItems: (
    items: unknown[],
    libraryId: string,
    options?: { onItemComplete?: (...args: unknown[]) => void }
  ) => Promise<void>;
  applyMaintainerrSeasonOverlays: (...args: unknown[]) => Promise<unknown>;
};

const rule = (field: string, operator: string, value: unknown) => ({
  field,
  operator,
  value,
});
const NOT_MONITORED = {
  sections: [
    { rules: [rule('downloaded', 'eq', false)] },
    { sectionOperator: 'and', rules: [rule('isMonitored', 'eq', false)] },
  ],
};
const MONITORED = {
  sections: [{ rules: [rule('isMonitored', 'eq', true)] }],
};
const PLACEHOLDER = {
  sections: [{ rules: [rule('isPlaceholder', 'eq', true)] }],
};
const RELEASING_SOON = {
  sections: [
    {
      rules: [
        rule('daysUntilRelease', 'lte', 30),
        rule('isMonitored', 'eq', true),
      ].map((r) => ({ ...r, ruleOperator: 'and' })),
    },
  ],
};
const ALL_TARGETS = ['target:main', 'target:season', 'target:episode'];
const template = (id: number, condition: unknown, tags = ALL_TARGETS) => ({
  id,
  getTags: () => tags,
  getTemplateData: () => ({ elements: [] }),
  getApplicationCondition: () => condition,
});

// Plex holds only the placeholder Specials season with its trailer
const placeholderShow = {
  ratingKey: '10',
  type: 'show',
  title: 'Upcoming Show',
  guid: 'plex://show/1',
  Guid: [{ id: 'tmdb://700' }, { id: 'tvdb://500' }],
  Children: { Metadata: [{ index: 0 }] },
  childCount: 1,
  leafCount: 1,
  Media: [],
};
const specials = {
  ratingKey: '11',
  type: 'season',
  title: 'Specials',
  parentTitle: 'Upcoming Show',
  index: 0,
  leafCount: 1,
  parentRatingKey: '10',
  librarySectionID: 'lib',
  thumb: '/library/metadata/11/thumb/1',
  // A season's own TMDB id is from the season namespace, never a show id
  Guid: [{ id: 'tmdb://999001' }],
};
const realShow = {
  ...placeholderShow,
  Children: { Metadata: [{ index: 0 }, { index: 1 }] },
  childCount: 2,
  leafCount: 13,
};
const season1 = {
  ...specials,
  ratingKey: '12',
  title: 'Season 1',
  index: 1,
  leafCount: 12,
  thumb: '/library/metadata/12/thumb/1',
};
const episode = {
  ratingKey: '13',
  type: 'episode',
  title: 'Pilot',
  grandparentTitle: 'Upcoming Show',
  grandparentRatingKey: '10',
  parentRatingKey: '12',
  parentIndex: 1,
  index: 1,
  Guid: [],
  Media: [],
};
const series = (monitored: boolean) => ({
  id: 7,
  tvdbId: 500,
  title: 'Upcoming Show',
  monitored,
  tags: [3],
  seasons: [
    { seasonNumber: 0, monitored: false },
    { seasonNumber: 1, monitored },
  ],
  statistics: { episodeFileCount: 0 },
});
const sonarr = (hostname: string) => ({
  hostname,
  port: 8989,
  useSsl: false,
  apiKey: 'k',
});

type Capture = { templateIds: number[]; context: Record<string, unknown> };
let captured: Record<string, Capture> = {};
let outcomes: Record<string, unknown[]> = {};
const servePlex = (items: object[]) => {
  const meta = new Map(
    items.map((m) => [(m as { ratingKey: string }).ratingKey, m])
  );
  mockGetMetadataBatch.mockImplementation((keys: string[]) =>
    Promise.resolve(
      new Map(keys.filter((k) => meta.has(k)).map((k) => [k, meta.get(k)]))
    )
  );
  mockGetMetadata.mockResolvedValue(items[0]);
};
// Without a show, Plex has lost it
const run = async (show: object | undefined, children: object[]) => {
  servePlex(show ? [show, ...children] : children);
  const typed = children as never[];
  await svc.applyOverlaysToCollectionItems(
    [
      ...(show ? [{ ratingKey: '10', target: 'main' }] : []),
      ...buildOverlaySyncItems(typed, 'season'),
      ...buildOverlaySyncItems(typed, 'episode'),
    ],
    'lib',
    {
      onItemComplete: (outcome, item, _message, transient) => {
        outcomes[(item as { ratingKey: string }).ratingKey] = [
          outcome,
          transient,
        ];
      },
    }
  );
  return captured;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  captured = {};
  outcomes = {};
  mockHash.mockImplementation((config: Capture) => {
    captured[config.context.title as string] = config;
    throw new Error('stop');
  });
  mockGetSettings.mockReturnValue({
    // `main` lets the show's release-date prefetch run, as in a real sync
    main: {},
    plex: { collectionConfigs: [], libraries: [] },
    sonarr: [sonarr('sonarr')],
    overlays: {},
  });
  mockFindOne.mockResolvedValue({
    mediaType: 'show',
    libraryName: 'TV',
    enabledOverlays: [1, 2, 3].map((templateId) => ({
      templateId,
      enabled: true,
      layerOrder: templateId,
    })),
  });
  mockFindByIds.mockResolvedValue([
    template(1, NOT_MONITORED),
    template(2, PLACEHOLDER),
    template(3, RELEASING_SOON),
  ]);
  mockGetSeries.mockResolvedValue([]);
  mockGetEpisodes.mockResolvedValue([]);
  // Only the shows' own ids; a season's TMDB id is from another namespace
  mockGetTvShow.mockImplementation(({ tvId }: { tvId: number }) =>
    tvId === 700
      ? Promise.resolve(UPCOMING_TV)
      : tvId === 701
      ? Promise.resolve(AIRING_TV)
      : Promise.reject(new Error(`no show ${tvId}`))
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('season and episode posters inherit the show’s Sonarr status', () => {
  it('a show missing from Sonarr is not monitored on its seasons', async () => {
    const { 'Upcoming Show': show, Specials: season } = await run(
      placeholderShow,
      [specials]
    );

    expect(show.context).toMatchObject({ inSonarr: false, isMonitored: false });
    expect(season.context).toMatchObject({
      inSonarr: false,
      isMonitored: false,
      isPlaceholder: true,
    });
    expect(season.templateIds).toEqual([1, 2]);
  });

  it('a monitored show is monitored on its seasons and episodes', async () => {
    mockGetSeries.mockResolvedValue([series(true)]);
    const {
      'Upcoming Show': show,
      Specials: s0,
      'Season 1': s1,
      Pilot: ep,
    } = await run(realShow, [specials, season1, episode]);

    expect(show.context.daysUntilRelease).toBe(5);
    for (const child of [s0, s1, ep]) {
      expect(child.context).toMatchObject({
        inSonarr: true,
        isMonitored: true,
        sonarrTags: ['anime'],
        isPlaceholder: false,
      });
      // Whole-series rollups would mislead a season or episode
      expect(child.context.hasFile).toBeUndefined();
      expect(child.context.missingEpisodeCount).toBeUndefined();
    }
    // Season 1 counts down to its own premiere; a real Specials season and an episode have none
    expect(s1.context.daysUntilRelease).toBe(5);
    expect(s0.context.releaseDate).toBeUndefined();
    expect(ep.context.releaseDate).toBeUndefined();
    // Sonarr's Specials season is unmonitored; the series flag still wins
    expect(s0.context.isMonitored).toBe(true);
  });

  it('takes a series one instance found when another instance failed', async () => {
    mockGetSettings.mockReturnValue({
      plex: { collectionConfigs: [], libraries: [] },
      sonarr: [sonarr('retired'), sonarr('sonarr')],
      overlays: {},
    });
    mockGetSeries
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValue([series(true)]);
    mockFindByIds.mockResolvedValue([template(1, MONITORED)]);
    const { 'Season 1': season } = await run(realShow, [season1]);

    expect(season.context).toMatchObject({ inSonarr: true, isMonitored: true });
  });

  it('skips the children that read it when the Sonarr lookup fails', async () => {
    mockGetSeries.mockRejectedValue(new Error('ECONNREFUSED'));
    mockFindByIds.mockResolvedValue([
      template(1, MONITORED, ['target:main', 'target:season']),
      template(2, PLACEHOLDER, ['target:episode']),
    ]);
    const result = await run(realShow, [season1, episode]);

    // Kept as it is, and retried by quick sync
    expect(result['Season 1']).toBeUndefined();
    expect(outcomes['12']).toEqual(['skipped', true]);
    // An episode whose templates don't read the fields still renders
    expect(result.Pilot).toBeDefined();
    expect(result.Pilot.context.seasonsAvailable).toBe(2);
  });

  it('keeps it when the show’s IMDb lookup fails', async () => {
    mockGetSeries.mockResolvedValue([series(true)]);
    mockGetImdbRatings.mockRejectedValue(new Error('ETIMEDOUT'));
    mockFindByIds.mockResolvedValue([
      template(1, MONITORED, ['target:season', 'target:episode']),
      template(2, { sections: [{ rules: [rule('imdbRating', 'gte', 1)] }] }, [
        'target:main',
      ]),
    ]);
    const show = {
      ...realShow,
      Guid: [...realShow.Guid, { id: 'imdb://tt0000700' }],
    };
    const result = await run(show, [season1, episode]);

    expect(result['Upcoming Show']).toBeUndefined();
    expect(result['Season 1'].context.isMonitored).toBe(true);
    expect(result.Pilot.context.isMonitored).toBe(true);
  });

  it('skips the children that read it when Plex lost their show', async () => {
    const result = await run(undefined, [season1]);

    expect(result['Season 1']).toBeUndefined();
    expect(outcomes['12']).toEqual(['skipped', true]);
  });

  it('only inherits it when a season or episode template reads it', async () => {
    mockGetSeries.mockResolvedValue([series(true)]);
    mockFindByIds.mockResolvedValue([
      template(1, MONITORED, ['target:main']),
      template(2, PLACEHOLDER, ['target:season']),
    ]);
    const { 'Upcoming Show': show, 'Season 1': season } = await run(realShow, [
      season1,
    ]);
    expect(show.context.isMonitored).toBe(true);
    expect(season.context.isMonitored).toBeUndefined();
  });

  it('gives Maintainerr-scheduled seasons the same status in the season subpass', async () => {
    mockGetSeries.mockResolvedValue([series(true)]);
    servePlex([season1, realShow]);
    const collection = {
      type: 'season',
      isActive: true,
      arrAction: MaintainerrArrAction.DELETE,
      deleteAfterDays: 30,
      media: [{ mediaServerId: '12', addDate: NOW.toISOString() }],
    };

    await svc.applyMaintainerrSeasonOverlays(
      new PlexAPI({} as never),
      'lib',
      {
        libraryId: 'lib',
        libraryName: 'TV',
        mediaType: 'show',
        fullSyncTargets: ['season'],
      },
      [template(1, MONITORED, ['target:season'])],
      { status: 'ok', collections: [collection] }
    );

    expect(captured['Season 1']?.context).toMatchObject({
      inSonarr: true,
      isMonitored: true,
    });
  });
});

describe('release dates on season posters', () => {
  it('a placeholder Specials season standing in for its show takes the show’s dates', async () => {
    mockGetSeries.mockResolvedValue([series(true)]);
    const { 'Upcoming Show': show, Specials: season } = await run(
      placeholderShow,
      [specials]
    );

    expect(show.context.daysUntilRelease).toBe(5);
    expect(show.templateIds).toEqual([2, 3]);
    expect(season.context).toMatchObject({
      daysUntilRelease: 5,
      releaseDate: '2026-12-25',
      // The season keeps its own number
      seasonNumber: 0,
    });
    expect(season.templateIds).toEqual([2, 3]);
  });
});

describe('each season’s own dates', () => {
  const airingShow = {
    ...realShow,
    title: 'Airing Show',
    Guid: [{ id: 'tmdb://701' }, { id: 'tvdb://501' }],
  };
  const season = (index: number) => ({
    ...season1,
    ratingKey: `${20 + index}`,
    title: `Season ${index}`,
    index,
  });
  const reads = (...fields: string[]) => ({
    sections: [
      {
        rules: fields.map((field) => ({
          ...rule(field, 'exists', true),
          ruleOperator: 'or',
        })),
      },
    ],
  });
  const SEASON_DATES = reads(
    'daysUntilRelease',
    'daysAgo',
    'daysUntilNextEpisode',
    'nextEpisodeDownloaded'
  );
  const episodeAt = (s: number, e: number, day: string, hasFile: boolean) => ({
    seasonNumber: s,
    episodeNumber: e,
    airDateUtc: `${day}T02:00:00Z`,
    monitored: true,
    hasFile,
  });
  const lacks = (context: Record<string, unknown>, fields: string[]) =>
    fields.forEach((f) => expect(context[f], f).toBeUndefined());

  beforeEach(() => {
    mockGetSeries.mockResolvedValue([{ ...series(true), tvdbId: 501 }]);
    mockGetEpisodes.mockResolvedValue([
      episodeAt(2, 3, '2026-12-27', true),
      episodeAt(3, 1, '2027-03-01', false),
    ]);
    mockFindByIds.mockResolvedValue([template(3, SEASON_DATES)]);
  });

  it('each season counts down to its own premiere', async () => {
    const result = await run(airingShow, [
      specials,
      ...[1, 2, 3, 4].map(season),
    ]);

    expect(result['Airing Show'].context.releaseDate).toBe('2024-01-10');
    expect(result['Season 2'].context).toMatchObject({
      releaseDate: '2026-12-06',
      daysAgo: 14,
    });
    expect(result['Season 3'].context).toMatchObject({
      releaseDate: '2027-03-01',
      daysUntilRelease: 71,
      daysAgo: undefined,
      seasonNumber: 3,
    });
    // No air date on TMDB, and Specials have no premiere
    for (const title of ['Season 4', 'Specials']) {
      lacks(result[title].context, ['releaseDate', 'daysAgo']);
    }
  });

  it('an upcoming premiere counts in Sonarr’s local time, falling back to TMDB’s', async () => {
    // 9pm on the 25th in New York, the 26th in Sydney; TMDB says the 25th
    vi.stubEnv('TZ', 'Australia/Sydney');
    const airing = '2026-12-26T02:00:00Z';
    mockGetSeries.mockResolvedValue([{ ...series(true), nextAiring: airing }]);
    mockGetEpisodes.mockResolvedValue([episodeAt(1, 1, '2026-12-26', false)]);
    mockFindByIds.mockResolvedValue([template(3, reads('daysUntilRelease'))]);
    const result = await run(realShow, [season1]);

    expect(result['Upcoming Show'].context.daysUntilRelease).toBe(6);
    expect(result['Season 1'].context).toMatchObject({
      releaseDate: '2026-12-26',
      daysUntilRelease: 6,
    });

    // Sonarr down: TMDB's day, and the poster isn't skipped
    mockGetSeries.mockRejectedValue(new Error('ECONNREFUSED'));
    const outage = await run(realShow, [season1]);
    expect(outage['Season 1'].context.daysUntilRelease).toBe(5);
  });

  it('an aired premiere keeps counting in Sonarr’s local time', async () => {
    // Aired at 1pm today in Sydney; TMDB has New York's day, the 19th
    vi.stubEnv('TZ', 'Australia/Sydney');
    mockGetTvShow.mockResolvedValue({
      ...AIRING_TV,
      seasons: [
        { season_number: 1, air_date: '2024-01-10' },
        { season_number: 2, air_date: '2026-12-19' },
      ],
    });
    mockGetEpisodes.mockResolvedValue([
      episodeAt(1, 1, '2025-06-01', true),
      episodeAt(2, 1, '2026-12-20', true),
    ]);
    mockFindByIds.mockResolvedValue([
      template(1, reads('daysAgo'), ['target:season']),
    ]);
    const result = await run(airingShow, [1, 2].map(season));

    expect(result['Season 2'].context).toMatchObject({
      releaseDate: '2026-12-20',
      daysAgo: 0,
    });
    // Sonarr splits season 1 elsewhere, so TMDB's date stands
    expect(result['Season 1'].context.releaseDate).toBe('2024-01-10');
  });

  it('only the season holding the next episode gets its fields', async () => {
    const result = await run(airingShow, [1, 2, 3].map(season));
    const [s1, s2, s3] = [1, 2, 3].map((n) => result[`Season ${n}`].context);

    expect(result['Airing Show'].context).toMatchObject({
      daysUntilNextEpisode: 7,
      nextEpisodeDownloaded: true,
    });
    expect(s2).toMatchObject({
      seasonNumber: 2,
      nextEpisodeAirDate: '2026-12-27',
      daysUntilNextEpisode: 7,
      nextEpisodeDownloaded: true,
    });
    // Seasons keep their own number and no episode number
    lacks(s2, ['episodeNumber']);
    for (const other of [s1, s3]) {
      lacks(other, ['daysUntilNextEpisode', 'nextEpisodeDownloaded']);
    }
  });

  it('a real Specials season gets none of them, even when a special is next', async () => {
    mockGetTvShow.mockResolvedValue({
      ...AIRING_TV,
      next_episode_to_air: {
        air_date: '2026-12-23',
        season_number: 0,
        episode_number: 5,
      },
    });
    const result = await run(airingShow, [specials]);

    lacks(result.Specials.context, [
      'daysUntilNextEpisode',
      'nextEpisodeDownloaded',
    ]);
  });

  it('a failed lookup skips only the posters that read them', async () => {
    mockGetTvShow.mockRejectedValue(new Error('ETIMEDOUT'));
    mockFindByIds.mockResolvedValue([
      template(1, reads('daysUntilRelease'), ['target:season']),
      template(2, PLACEHOLDER, ['target:main', 'target:episode']),
    ]);
    const result = await run(airingShow, [season(1), episode]);

    expect(result['Season 1']).toBeUndefined();
    expect(outcomes['21']).toEqual(['skipped', true]);
    expect(result.Pilot).toBeDefined();
  });

  it('a season template reading only seasonNumber looks nothing up', async () => {
    mockGetTvShow.mockRejectedValue(new Error('ETIMEDOUT'));
    mockFindByIds.mockResolvedValue([
      template(1, reads('seasonNumber'), ['target:season']),
    ]);
    const result = await run(airingShow, [season(1)]);

    expect(result['Season 1'].context.seasonNumber).toBe(1);
  });

  it('a Sonarr outage doesn’t skip an ended show’s seasons that read only their premiere', async () => {
    mockGetSeries.mockRejectedValue(new Error('ECONNREFUSED'));
    // Ended: nothing upcoming, so a failed Sonarr lookup would skip a show poster
    mockGetTvShow.mockResolvedValue({
      ...AIRING_TV,
      next_episode_to_air: null,
      seasons: AIRING_TV.seasons.slice(0, 3),
    });
    mockFindByIds.mockResolvedValue([
      template(1, reads('daysAgo'), ['target:season']),
    ]);
    const result = await run(airingShow, [season(2)]);

    expect(result['Season 2']?.context.daysAgo).toBe(14);
  });

  it('a Sonarr outage skips the seasons when TMDB numbers the next episode differently', async () => {
    // Sonarr has it as S3E1; TMDB, still upcoming, as S2E3
    mockGetSeries.mockRejectedValue(new Error('ECONNREFUSED'));
    mockFindByIds.mockResolvedValue([
      template(1, reads('daysUntilNextEpisode'), ['target:season']),
    ]);
    const result = await run(airingShow, [2, 3].map(season));

    for (const n of [2, 3]) {
      expect(result[`Season ${n}`]).toBeUndefined();
      // Transient, so quick sync holds its watermark
      expect(outcomes[`${20 + n}`]).toEqual(['skipped', true]);
    }
  });

  it('a Sonarr outage skips a season reading only its premiere when TMDB has no date for it', async () => {
    mockGetSeries.mockRejectedValue(new Error('ECONNREFUSED'));
    mockFindByIds.mockResolvedValue([
      template(1, reads('daysAgo'), ['target:season']),
    ]);
    const result = await run(airingShow, [2, 4, 5].map(season));

    expect(result['Season 2'].context.daysAgo).toBe(14);
    // Season 4 has no air date on TMDB, and season 5 isn't there at all
    expect(outcomes['24']).toEqual(['skipped', true]);
    expect(outcomes['25']).toEqual(['skipped', true]);
  });

  it('leaves the downloaded flags empty when Plex and TMDB disagree on the TVDB series', async () => {
    mockGetSeries.mockResolvedValue([
      { ...series(true), tvdbId: 501 },
      { ...series(true), id: 8, tvdbId: 502 },
    ]);
    mockGetEpisodes.mockImplementation((id: number) =>
      Promise.resolve([episodeAt(2, 3, '2026-12-27', id === 8)])
    );
    const result = await run(
      { ...airingShow, Guid: [{ id: 'tmdb://701' }, { id: 'tvdb://502' }] },
      [season(2)]
    );

    expect(result['Airing Show'].context.nextEpisodeDownloaded).toBe(false);
    expect(result['Season 2'].context.daysUntilNextEpisode).toBe(7);
    lacks(result['Season 2'].context, ['nextEpisodeDownloaded']);
  });

  it('a show-only template doesn’t give seasons the dates', async () => {
    mockFindByIds.mockResolvedValue([
      template(1, SEASON_DATES, ['target:main']),
      template(2, PLACEHOLDER, ['target:season']),
    ]);
    const result = await run(airingShow, [season(2)]);

    expect(result['Airing Show'].context.daysUntilNextEpisode).toBe(7);
    lacks(result['Season 2'].context, ['releaseDate', 'daysUntilNextEpisode']);
  });

  it('skips a season that reads them when Plex lost its show', async () => {
    const result = await run(undefined, [season(2)]);

    expect(result['Season 2']).toBeUndefined();
    expect(outcomes['22']).toEqual(['skipped', true]);
  });

  it('gives Maintainerr-scheduled seasons the same dates in the season subpass', async () => {
    servePlex([season(2), airingShow]);
    await svc.applyMaintainerrSeasonOverlays(
      new PlexAPI({} as never),
      'lib',
      {
        libraryId: 'lib',
        libraryName: 'TV',
        mediaType: 'show',
        fullSyncTargets: ['season'],
      },
      [template(1, SEASON_DATES, ['target:season'])],
      {
        status: 'ok',
        collections: [
          {
            type: 'season',
            isActive: true,
            arrAction: MaintainerrArrAction.DELETE,
            deleteAfterDays: 30,
            media: [{ mediaServerId: '22', addDate: NOW.toISOString() }],
          },
        ],
      }
    );

    expect(captured['Season 2']?.context).toMatchObject({
      seasonNumber: 2,
      episodeNumber: undefined,
      daysUntilNextEpisode: 7,
      daysAgo: 14,
    });
  });
});
