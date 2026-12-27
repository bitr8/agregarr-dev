process.env.TZ = 'Australia/Sydney';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetSettings = vi.fn();
vi.mock('@server/lib/settings', () => ({
  getSettings: () => mockGetSettings(),
}));

vi.mock(
  '@server/lib/collections/services/PreExistingCollectionConfigService',
  () => ({
    preExistingCollectionConfigService: { getConfigs: () => [] },
  })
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
const mockGetMetadataSafe = vi.fn();
vi.mock('@server/api/plexapi', () => ({
  default: class {
    getMetadataBatch = mockGetMetadataBatch;
    getMetadataSafe = mockGetMetadataSafe;
  },
}));

vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: { getItemMetadata: () => Promise.resolve(undefined) },
}));

vi.mock('@server/lib/placeholders/services/PlaceholderContextService', () => ({
  placeholderContextService: {
    isPlaceholderItemAsync: () => Promise.resolve(false),
  },
}));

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
    getEpisodeFile = vi.fn();
    getTags = () => Promise.resolve([]);
  },
}));

const mockHash = vi.fn();
vi.mock('@server/utils/metadataHashing', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  calculateOverlayInputHash: (config: unknown) => mockHash(config),
}));

import { MaintainerrArrAction } from '@server/api/maintainerr';
import { overlayLibraryService } from './OverlayLibraryService';
import { outlanderBomb, yellowjackets } from './sonarrRealRows.fixture';

type Internals = {
  applyOverlaysToItem: (...args: unknown[]) => Promise<unknown>;
  applyMaintainerrSeasonOverlays: (...args: unknown[]) => Promise<unknown>;
  applyOverlaysToCollectionItems: (
    items: unknown[],
    libraryId: string,
    options?: { onItemComplete?: (...args: unknown[]) => void }
  ) => Promise<void>;
  sonarrSeriesCache?: Map<string, unknown>;
  requiredContextFieldsByLibrary: Map<string, Set<string>>;
};
const svc = overlayLibraryService as unknown as Internals;

const templateReading = (target: string, fields: string[]) => ({
  id: 1,
  getTags: () => [`target:${target}`],
  getTemplateData: () => ({
    elements: [
      {
        type: 'variable',
        properties: {
          segments: fields.map((field) => ({ type: 'variable', field })),
        },
      },
    ],
  }),
  getApplicationCondition: () => null,
});

const SHOW = {
  ratingKey: '10',
  type: 'show',
  title: 'Show',
  guid: 'plex://show/1',
  Guid: [{ id: 'tmdb://117488' }, { id: 'tvdb://399731' }],
  Media: [],
  addedAt: 1_700_000_000,
  updatedAt: 1_700_000_100,
  childCount: 2,
};
const SEASON = {
  ratingKey: '20',
  type: 'season',
  title: 'Season 2',
  guid: 'plex://season/2',
  parentRatingKey: '10',
  index: 2,
  Guid: [{ id: 'tmdb://999' }],
  Media: [],
  addedAt: 1_700_000_000,
  updatedAt: 1_700_000_100,
};
const EPISODE = {
  ratingKey: '30',
  type: 'episode',
  title: 'Finale',
  guid: 'plex://episode/3',
  grandparentRatingKey: '10',
  parentIndex: 2,
  index: 10,
  Guid: [{ id: 'imdb://tt1' }],
  Media: [],
  addedAt: 1_700_000_000,
  updatedAt: 1_700_000_100,
};

const run = async (
  items: unknown[],
  target: string,
  fields: string[],
  metadata = [SHOW, SEASON, EPISODE]
) => {
  mockFindByIds.mockResolvedValue([templateReading(target, fields)]);
  mockGetMetadataBatch.mockResolvedValue(
    new Map(metadata.map((m) => [m.ratingKey, m]))
  );
  let context: Record<string, unknown> | undefined;
  mockHash.mockImplementation(
    (config: { context: Record<string, unknown> }) => {
      context = config.context;
      throw new Error('captured');
    }
  );
  const onItemComplete = vi.fn();
  await svc.applyOverlaysToCollectionItems(items, 'lib', { onItemComplete });
  return { context, onItemComplete };
};

const seasonItem = {
  ratingKey: '20',
  target: 'season',
  contextFallbackRatingKey: '10',
  contextOverrides: { seasonNumber: 2, episodeNumber: undefined },
};
const episodeItem = {
  ratingKey: '30',
  target: 'episode',
  contextFallbackRatingKey: '10',
  contextOverrides: { seasonNumber: 2, episodeNumber: 10 },
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-19T07:15:00Z'));
  svc.sonarrSeriesCache = new Map();
  mockGetSettings.mockReturnValue({
    plex: { collectionConfigs: [], libraries: [] },
    sonarr: [{ hostname: 'sonarr', port: 8989, useSsl: false, apiKey: 'k' }],
    overlays: {},
  });
  mockFindOne.mockResolvedValue({
    mediaType: 'show',
    enabledOverlays: [{ templateId: 1, enabled: true, layerOrder: 0 }],
  });
  mockGetSeries.mockResolvedValue([
    { id: 66, tvdbId: 399731, monitored: true },
  ]);
  mockGetEpisodes.mockResolvedValue([...outlanderBomb, ...yellowjackets]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('scoped Sonarr fields on season and episode artwork', () => {
  it('gives a season poster its own season values', async () => {
    // Nothing upcoming, so no season holds the next episode
    mockGetTvShow.mockResolvedValue({});
    const { context } = await run([seasonItem], 'season', [
      'episodesAiringToday',
      'seasonReleaseStatus',
      'releasedEpisodeCount',
      'nextEpisodeDownloaded',
    ]);
    expect(context).toMatchObject({
      episodesAiringToday: 0,
      seasonReleaseStatus: 'complete',
      releasedEpisodeCount: 10,
    });
    expect(context?.nextEpisodeDownloaded).toBeUndefined();
  });

  it('gives an episode card its own air day fields', async () => {
    const { context } = await run([episodeItem], 'episode', [
      'daysSinceEpisodeAired',
      'episodeFinaleType',
      'seasonReleaseStatus',
    ]);
    expect(context).toMatchObject({
      daysSinceEpisodeAired: 21,
      episodeFinaleType: 'season',
    });
    expect(context?.seasonReleaseStatus).toBeUndefined();
  });

  it('matches applyOverlaysToItem given the same parent show', async () => {
    const fields = [
      'episodesAiringToday',
      'seasonReleaseStatus',
      'seasonLocalStatus',
    ];
    const viaCollection = (await run([seasonItem], 'season', fields)).context;
    mockHash.mockClear();
    let direct: Record<string, unknown> | undefined;
    mockHash.mockImplementation(
      (config: { context: Record<string, unknown> }) => {
        direct = config.context;
        throw new Error('captured');
      }
    );
    svc.sonarrSeriesCache = new Map();
    await svc
      .applyOverlaysToItem(
        {},
        { ...SEASON, Guid: undefined },
        [templateReading('season', fields)],
        'show',
        'lib',
        'Lib',
        undefined,
        { fallback: false },
        { seasonNumber: 2, episodeNumber: undefined },
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        false,
        undefined,
        SHOW.Guid
      )
      .catch(() => undefined);
    for (const f of fields) expect(direct?.[f], f).toEqual(viaCollection?.[f]);
    expect(direct?.seasonReleaseStatus).toBe('complete');
  });

  it('reads one episode list for two seasons of a show', async () => {
    await run(
      [seasonItem, { ...seasonItem, ratingKey: '21' }],
      'season',
      ['seasonReleaseStatus'],
      [SHOW, SEASON, { ...SEASON, ratingKey: '21' }]
    );
    expect(mockGetEpisodes).toHaveBeenCalledTimes(1);
  });

  it('makes no episode-list calls when the templates read none of the fields', async () => {
    const { context } = await run([seasonItem, episodeItem], 'season', [
      'title',
    ]);
    expect(context).toBeDefined();
    expect(mockGetEpisodes).not.toHaveBeenCalled();
    expect(mockGetSeries).not.toHaveBeenCalled();
  });

  it('skips the item as transient when the episode list fails', async () => {
    mockGetEpisodes.mockRejectedValue(new Error('sonarr down'));
    const { context, onItemComplete } = await run([seasonItem], 'season', [
      'seasonReleaseStatus',
    ]);
    expect(context).toBeUndefined();
    expect(onItemComplete).toHaveBeenCalledWith(
      'skipped',
      expect.objectContaining({ ratingKey: '20' }),
      undefined,
      true
    );
  });

  it('leaves the fields unknown for a show Sonarr does not track', async () => {
    mockGetSeries.mockResolvedValue([]);
    const { context } = await run([seasonItem], 'season', [
      'seasonReleaseStatus',
      'episodesAiringToday',
    ]);
    expect(context?.seasonReleaseStatus).toBeUndefined();
    expect(context?.episodesAiringToday).toBeUndefined();
  });
});

describe('parent show metadata missing', () => {
  it('skips a season as transient when its parent did not load', async () => {
    const { context, onItemComplete } = await run(
      [seasonItem],
      'season',
      ['seasonReleaseStatus'],
      [SEASON]
    );
    expect(context).toBeUndefined();
    expect(onItemComplete).toHaveBeenCalledWith(
      'skipped',
      expect.objectContaining({ ratingKey: '20' }),
      undefined,
      true
    );
    expect(mockGetEpisodes).not.toHaveBeenCalled();
  });

  it('does not skip when the parent loaded without a Guid property', async () => {
    const bare: Record<string, unknown> = { ...SHOW };
    delete bare.Guid;
    const { context } = await run(
      [seasonItem],
      'season',
      ['seasonReleaseStatus'],
      [bare as typeof SHOW, SEASON]
    );
    expect(context).toBeDefined();
    expect(context?.seasonReleaseStatus).toBeUndefined();
  });

  it('does not skip when no Sonarr instance is configured', async () => {
    mockGetSettings.mockReturnValue({
      plex: { collectionConfigs: [], libraries: [] },
      sonarr: [],
      overlays: {},
    });
    const { context } = await run(
      [seasonItem],
      'season',
      ['seasonReleaseStatus'],
      [SEASON]
    );
    expect(context).toBeDefined();
  });

  it('does not skip a season whose templates read no Sonarr field', async () => {
    const { context } = await run([seasonItem], 'season', ['title'], [SEASON]);
    expect(context).toBeDefined();
  });

  it('renders the fields as unknown when the parent loaded with no ids', async () => {
    const { context } = await run(
      [seasonItem],
      'season',
      ['seasonReleaseStatus'],
      [{ ...SHOW, Guid: [] }, SEASON]
    );
    expect(context).toBeDefined();
    expect(context?.seasonReleaseStatus).toBeUndefined();
    expect(mockGetEpisodes).not.toHaveBeenCalled();
  });

  it('makes no Sonarr call and no skip for Specials', async () => {
    const specials = { ...SEASON, index: 0 };
    const { context } = await run(
      [
        {
          ...seasonItem,
          contextOverrides: { seasonNumber: 0, episodeNumber: undefined },
        },
      ],
      'season',
      ['seasonReleaseStatus'],
      [specials]
    );
    expect(context).toBeDefined();
    expect(mockGetEpisodes).not.toHaveBeenCalled();
    expect(mockGetSeries).not.toHaveBeenCalled();
  });
});

describe('Maintainerr season subpass', () => {
  it('hands the parent show Guids to applyOverlaysToItem', async () => {
    const spy = vi
      .spyOn(svc, 'applyOverlaysToItem')
      .mockResolvedValue({ skipped: false });
    mockGetMetadataBatch.mockImplementation((keys: string[]) =>
      Promise.resolve(
        new Map(
          [SHOW, { ...SEASON, librarySectionID: 1 }]
            .filter((m) => keys.includes(m.ratingKey))
            .map((m) => [m.ratingKey, m])
        )
      )
    );
    mockGetSettings.mockReturnValue({
      plex: { collectionConfigs: [], libraries: [] },
      sonarr: [],
      overlays: {},
    });
    await svc.applyMaintainerrSeasonOverlays(
      {
        getMetadataBatch: mockGetMetadataBatch,
        getMetadataSafe: mockGetMetadataSafe,
      },
      '1',
      { libraryName: 'Lib', mediaType: 'show', fullSyncTargets: ['season'] },
      [templateReading('season', ['seasonReleaseStatus'])],
      {
        status: 'ok',
        collections: [
          {
            type: 'season',
            isActive: true,
            arrAction: MaintainerrArrAction.DELETE,
            deleteAfterDays: 10,
            media: [{ mediaServerId: '20', addDate: '2026-12-01T00:00:00Z' }],
          },
        ],
      }
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][16]).toEqual(SHOW.Guid);
  });
});
