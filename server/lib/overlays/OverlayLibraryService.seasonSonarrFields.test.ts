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
vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getTvShow = () =>
      Promise.resolve({
        name: 'Upcoming Show',
        first_air_date: '2026-12-25',
        next_episode_to_air: {
          air_date: '2026-12-25',
          season_number: 1,
          episode_number: 1,
        },
        external_ids: { tvdb_id: 500 },
      });
  },
}));

const mockGetSeries = vi.fn();
vi.mock('@server/api/servarr/sonarr', () => ({
  default: class {
    getSeries = mockGetSeries;
    getEpisodesBySeries = () => Promise.resolve([]);
    getTags = () => Promise.resolve([{ id: 3, label: 'anime' }]);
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
});

afterEach(() => {
  vi.useRealTimers();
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

  it('a monitored show is monitored on its seasons and episodes, which get no dates', async () => {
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
      // Only a whole-show placeholder's Specials season takes the show's dates
      expect(child.context.daysUntilRelease).toBeUndefined();
      expect(child.context.releaseDate).toBeUndefined();
    }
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
