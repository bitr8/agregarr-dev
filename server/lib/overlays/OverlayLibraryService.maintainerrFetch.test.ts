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
const mockGetLibraryContents = vi.fn();
const mockGetLibraryItemsByType = vi.fn();
vi.mock('@server/api/plexapi', () => ({
  default: class {
    getMetadataBatch = mockGetMetadataBatch;
    getLibraryContents = mockGetLibraryContents;
    getLibraryItemsByType = mockGetLibraryItemsByType;
  },
}));

vi.mock('@server/lib/overlays/PlexBasePosterManager', () => ({
  plexBasePosterManager: {
    clearTmdbUrlCache: () => undefined,
    cleanTmdbCache: () => Promise.resolve(),
  },
}));

// The season-fallback test hands an episode a TMDB id, which the builder looks up
vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getTvShow = () => Promise.resolve({});
  },
}));

const mockGetCollections = vi.fn();
vi.mock('@server/api/maintainerr', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  default: class {
    getCollections = mockGetCollections;
  },
}));

vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: { getItemMetadata: () => Promise.resolve(undefined) },
}));

vi.mock('@server/lib/placeholders/services/PlaceholderContextService', () => ({
  placeholderContextService: {
    isPlaceholderItem: () => false,
    isPlaceholderItemAsync: () => Promise.resolve(false),
  },
}));

const mockHash = vi.fn();
vi.mock('@server/utils/metadataHashing', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  calculateOverlayInputHash: (config: unknown) => mockHash(config),
}));

import type MaintainerrAPI from '@server/api/maintainerr';
import logger from '@server/logger';
import type { calculateOverlayInputHash } from '@server/utils/metadataHashing';
import { AxiosError, type AxiosResponse } from 'axios';
import { seasonFallbackFor } from './maintainerrCountdown';
import { buildRenderContext } from './OverlayContextBuilder';
import { overlayLibraryService } from './OverlayLibraryService';

type Item = {
  ratingKey: string;
  target?: string;
  contextFallbackRatingKey?: string;
};
type Fetch = (libraryId: string) => Promise<unknown>;
type Internals = {
  sharedMaintainerr?: unknown;
  applyOverlaysToCollectionItems: (
    items: (string | Item)[],
    libraryId: string,
    options?: {
      fetchMaintainerr?: Fetch;
      onItemComplete?: (
        outcome: string,
        item: Item,
        message?: string,
        transient?: boolean
      ) => void;
    }
  ) => Promise<void>;
};
const svc = overlayLibraryService as unknown as Internals;

const templateReading = (id: number, field: string, tags: string[]) => ({
  id,
  getTags: () => tags,
  getTemplateData: () => ({
    elements: [
      {
        type: 'variable',
        properties: { segments: [{ type: 'variable', field }] },
      },
    ],
  }),
  getApplicationCondition: () => null,
});
const countdown = templateReading(1, 'daysUntilAction', ['target:main']);
const seasonTitle = templateReading(2, 'title', ['target:season']);

const NOW = new Date('2026-12-06T00:00:00.000Z');
const show = {
  ratingKey: '10',
  type: 'show',
  title: 'Show',
  guid: 'plex://show/1',
  Guid: [],
  Media: [],
  addedAt: 1_700_000_000,
  updatedAt: 1_700_000_100,
  childCount: 2,
};
const season = {
  ratingKey: '20',
  parentRatingKey: '10',
  type: 'season',
  title: 'Season 1',
  guid: 'plex://season/1',
  index: 1,
  Media: [],
  addedAt: 1_700_000_000,
  updatedAt: 1_700_000_100,
};
const collections = [
  {
    id: 1,
    libraryId: 1,
    title: 'Leaving',
    type: 'show',
    isActive: true,
    arrAction: 0,
    deleteAfterDays: 7,
    media: [{ mediaServerId: '10', tmdbId: 1, addDate: NOW.toISOString() }],
  },
];

const configured = {
  plex: { collectionConfigs: [], libraries: [] },
  overlays: {},
  maintainerr: { hostname: 'maintainerr', port: 6246, apiKey: 'key' },
};

const episode = {
  ...season,
  ratingKey: '30',
  parentRatingKey: '20',
  grandparentRatingKey: '10',
  type: 'episode',
  title: 'Pilot',
  guid: 'plex://episode/1',
  // Plex's episode TMDB id; the show's fallback must never read it
  Guid: [{ id: 'tmdb://1' }],
  parentIndex: 1,
};
const useEpisode = () => {
  mockFindByIds.mockResolvedValue([
    countdown,
    templateReading(3, 'daysUntilAction', ['target:episode']),
  ]);
  mockGetMetadataBatch.mockResolvedValue(
    new Map<string, unknown>([
      ['10', show],
      ['30', episode],
    ])
  );
};

const episodeCollection = (addedDaysAgo: number) => ({
  ...collections[0],
  id: 2,
  type: 'episode',
  deleteAfterDays: 5,
  media: [
    {
      mediaServerId: '30',
      tmdbId: 1,
      addDate: new Date(
        NOW.getTime() - addedDaysAgo * 86_400_000
      ).toISOString(),
    },
  ],
});

/** Lets each render reach the real hash, records it, then stops. */
const recordRealHashes = async () => {
  const { calculateOverlayInputHash: realHash } = await vi.importActual<{
    calculateOverlayInputHash: typeof calculateOverlayInputHash;
  }>('@server/utils/metadataHashing');
  const hashes: string[] = [];
  mockHash.mockImplementation((config) => {
    hashes.push(realHash(config));
    throw new Error('stop after hashing');
  });
  return hashes;
};

const httpError = (status: number) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status },
  });

const apply = async (items: (string | Item)[], libraryId = 'lib') => {
  const outcomes: [string, string, string | undefined, boolean?][] = [];
  await svc
    .applyOverlaysToCollectionItems(items, libraryId, {
      onItemComplete: (outcome, item, message, transient) =>
        outcomes.push([item.ratingKey, outcome, message, transient]),
    })
    .catch(() => undefined);
  return outcomes;
};
const renderedContext = () =>
  mockHash.mock.calls[0]?.[0].context as Record<string, unknown> | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  svc.sharedMaintainerr = undefined;
  mockGetSettings.mockReturnValue(configured);
  mockFindOne.mockResolvedValue({
    mediaType: 'show',
    enabledOverlays: [
      { templateId: 1, enabled: true, layerOrder: 0 },
      { templateId: 2, enabled: true, layerOrder: 1 },
    ],
  });
  mockFindByIds.mockResolvedValue([countdown, seasonTitle]);
  mockGetMetadataBatch.mockResolvedValue(
    new Map<string, unknown>([
      ['10', show],
      ['20', season],
    ])
  );
  mockGetCollections.mockResolvedValue(collections);
  mockHash.mockImplementation(() => {
    throw new Error('stop after hashing');
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Maintainerr data on the per-item overlay path', () => {
  it('gives a show poster the same countdown a full sync does', async () => {
    await apply(['10']);

    expect(renderedContext()?.daysUntilAction).toBe(7);
  });

  it('puts the countdown into the poster hash', async () => {
    const hashes = await recordRealHashes();
    const addedDaysAgo = (days: number) => [
      {
        ...collections[0],
        media: [
          {
            ...collections[0].media[0],
            addDate: new Date(NOW.getTime() - days * 86_400_000).toISOString(),
          },
        ],
      },
    ];

    for (const days of [0, 1]) {
      svc.sharedMaintainerr = undefined;
      mockGetCollections.mockResolvedValue(addedDaysAgo(days));
      await apply(['10']);
    }

    expect(hashes).toHaveLength(2);
    expect(hashes[0]).not.toBe(hashes[1]);
  });

  it('leaves the poster alone when Maintainerr cannot be reached', async () => {
    mockGetCollections.mockRejectedValue(new Error('connect ECONNREFUSED'));

    const outcomes = await apply(['10']);

    expect(mockHash).not.toHaveBeenCalled();
    // Transient, so quick sync holds its watermark and retries the item
    expect(outcomes).toEqual([
      ['10', 'skipped', expect.stringContaining('Maintainerr'), true],
    ]);
  });

  it('renders as before when Maintainerr is not configured', async () => {
    mockGetSettings.mockReturnValue({ ...configured, maintainerr: undefined });

    await apply(['10']);

    expect(mockGetCollections).not.toHaveBeenCalled();
    expect(renderedContext()).toBeDefined();
    expect(renderedContext()?.daysUntilAction).toBeUndefined();
  });

  it('renders as before when Maintainerr is too old to send media', async () => {
    mockGetCollections.mockResolvedValue([{ ...collections[0], media: null }]);

    await apply(['10']);

    expect(renderedContext()).toBeDefined();
    expect(renderedContext()?.daysUntilAction).toBeUndefined();
  });

  it("uses the calling job's fetch instead of its own", async () => {
    await svc
      .applyOverlaysToCollectionItems(['10'], 'lib', {
        fetchMaintainerr: () => Promise.resolve({ status: 'ok', collections }),
      })
      .catch(() => undefined);

    expect(mockGetCollections).not.toHaveBeenCalled();
    expect(renderedContext()?.daysUntilAction).toBe(7);
  });

  it('makes one fetch for every batch of a job', async () => {
    const fetchMaintainerr = overlayLibraryService.maintainerrForJob();
    for (const libraryId of ['lib', 'other']) {
      await svc
        .applyOverlaysToCollectionItems(['10'], libraryId, { fetchMaintainerr })
        .catch(() => undefined);
    }

    expect(mockGetCollections).toHaveBeenCalledTimes(1);
    expect(mockHash).toHaveBeenCalledTimes(2);
  });

  it('asks an unreachable Maintainerr again for the next library, warning once', async () => {
    mockGetCollections.mockRejectedValue(new Error('connect ECONNREFUSED'));
    const warn = vi.spyOn(logger, 'warn');
    const fetchMaintainerr = overlayLibraryService.maintainerrForJob();

    for (const libraryId of ['1', '1', '2']) await fetchMaintainerr(libraryId);

    expect(mockGetCollections).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('unreachable'),
      expect.anything()
    );
  });

  it('asks an unreachable Maintainerr once for queued items', async () => {
    mockGetCollections.mockRejectedValue(new Error('timeout of 30000ms'));

    await apply(['10']);
    await apply(['10'], 'other');

    expect(mockGetCollections).toHaveBeenCalledTimes(1);
  });

  it('retries a minute after a fetch', async () => {
    await apply(['10']);
    vi.advanceTimersByTime(61_000);
    await apply(['10']);

    expect(mockGetCollections).toHaveBeenCalledTimes(2);
  });

  it('drops the shared result when the Maintainerr settings change', async () => {
    mockGetCollections.mockRejectedValueOnce(
      new Error('getaddrinfo ENOTFOUND')
    );
    await apply(['10']);

    mockGetSettings.mockReturnValue({
      ...configured,
      maintainerr: { ...configured.maintainerr, hostname: 'fixed' },
    });
    await apply(['10']);

    expect(mockGetCollections).toHaveBeenCalledTimes(2);
    expect(renderedContext()?.daysUntilAction).toBe(7);
  });

  it.each([
    [
      'a 401',
      () => mockGetCollections.mockRejectedValue(httpError(401)),
      'API key',
    ],
    [
      'a 502',
      () => mockGetCollections.mockRejectedValue(httpError(502)),
      'unreachable',
    ],
    [
      'a JSON error object',
      () =>
        mockGetCollections.mockResolvedValue({ error: 'upstream unavailable' }),
      'unreachable',
    ],
    [
      'an empty body',
      () => mockGetCollections.mockResolvedValue(''),
      'unreachable',
    ],
    [
      'its web UI',
      () =>
        mockGetCollections.mockResolvedValue('<!doctype html><html></html>'),
      'URL base',
    ],
  ])(
    'holds back when Maintainerr answers with %s, warning "%s"',
    async (_, arrange, hint) => {
      arrange();
      const warn = vi.spyOn(logger, 'warn');

      const outcomes = await apply(['10']);

      expect(outcomes[0]?.[1]).toBe('skipped');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(hint),
        expect.anything()
      );
    }
  );

  it('holds back and names the URL base when both endpoints answer 404', async () => {
    const { default: RealMaintainerrAPI } = await vi.importActual<{
      default: typeof MaintainerrAPI;
    }>('@server/api/maintainerr');
    const get = vi
      .fn()
      .mockRejectedValue(
        new AxiosError(
          'Request failed with status code 404',
          'ERR_BAD_REQUEST',
          undefined,
          undefined,
          { status: 404 } as AxiosResponse
        )
      );
    mockGetCollections.mockImplementation(() =>
      RealMaintainerrAPI.prototype.getCollections.call({
        axios: { get },
      } as never)
    );
    const warn = vi.spyOn(logger, 'warn');

    const outcomes = await apply(['10']);

    // overlay-data, then the legacy endpoint
    expect(get).toHaveBeenCalledTimes(2);
    expect(outcomes[0]?.[1]).toBe('skipped');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('URL base'),
      expect.anything()
    );
  });

  it("does not wait on Maintainerr for a batch whose posters don't draw a countdown", async () => {
    mockFindByIds.mockResolvedValue([
      countdown,
      templateReading(3, 'title', ['target:episode']),
    ]);
    mockGetMetadataBatch.mockResolvedValue(
      new Map<string, unknown>([
        ['30', { ...season, ratingKey: '30', type: 'episode', title: 'Pilot' }],
      ])
    );

    await apply([{ ratingKey: '30', target: 'episode' }]);

    expect(mockGetCollections).not.toHaveBeenCalled();
    expect(renderedContext()).toBeDefined();
  });

  it('does not fetch when no enabled template reads a countdown', async () => {
    mockFindByIds.mockResolvedValue([seasonTitle]);

    await apply([{ ratingKey: '20', target: 'season' }]);

    expect(mockGetCollections).not.toHaveBeenCalled();
    expect(renderedContext()).toBeDefined();
  });

  it("keeps a scheduled show's countdown off its season", async () => {
    mockFindByIds.mockResolvedValue([
      countdown,
      templateReading(3, 'daysUntilAction', ['target:season']),
    ]);

    await apply([
      { ratingKey: '20', target: 'season', contextFallbackRatingKey: '10' },
    ]);

    expect(renderedContext()).toBeDefined();
    expect(renderedContext()?.daysUntilAction).toBeUndefined();
  });

  it('holds back a toggle-on season, whose countdown the subpass draws', async () => {
    mockGetCollections.mockRejectedValue(new Error('connect ECONNREFUSED'));
    mockFindOne.mockResolvedValue({
      ...(await mockFindOne()),
      enableMaintainerrSeasonOverlays: true,
    });

    const outcomes = await apply([{ ratingKey: '20', target: 'season' }]);

    expect(mockHash).not.toHaveBeenCalled();
    expect(outcomes[0]?.[1]).toBe('skipped');
  });

  it('holds back an episode countdown during an outage', async () => {
    mockGetCollections.mockRejectedValue(new Error('connect ECONNREFUSED'));
    useEpisode();

    const outcomes = await apply([{ ratingKey: '30', target: 'episode' }]);

    expect(mockHash).not.toHaveBeenCalled();
    expect(outcomes[0]?.[1]).toBe('skipped');
  });

  it('still renders a toggle-off season during an outage', async () => {
    mockGetCollections.mockRejectedValue(new Error('connect ECONNREFUSED'));

    await apply([{ ratingKey: '20', target: 'season' }]);

    expect(renderedContext()).toBeDefined();
  });
});

describe('Maintainerr data on episode artwork', () => {
  it('gives an episode in an episode collection its own countdown', async () => {
    useEpisode();
    mockGetCollections.mockResolvedValue([
      ...collections,
      episodeCollection(0),
    ]);

    await apply(['30']);

    expect(renderedContext()?.daysUntilAction).toBe(5);
  });

  it("puts the episode's countdown into its hash as it ticks down", async () => {
    useEpisode();
    const hashes = await recordRealHashes();

    for (const days of [0, 1]) {
      svc.sharedMaintainerr = undefined;
      mockGetCollections.mockResolvedValue([episodeCollection(days)]);
      await apply(['30']);
    }

    expect(hashes).toHaveLength(2);
    expect(hashes[0]).not.toBe(hashes[1]);
  });

  it('gives no Maintainerr data to an episode whose templates draw no countdown', async () => {
    useEpisode();
    mockFindByIds.mockResolvedValue([
      countdown,
      templateReading(3, 'title', ['target:episode']),
    ]);
    mockGetCollections.mockResolvedValue([
      ...collections,
      episodeCollection(0),
    ]);

    await apply(['10', { ratingKey: '30', target: 'episode' }]);

    const [showContext, episodeContext] = mockHash.mock.calls.map(
      ([config]) => config.context
    );
    expect(showContext.daysUntilAction).toBe(7);
    expect(episodeContext).toBeDefined();
    expect(episodeContext.daysUntilAction).toBeUndefined();
  });

  it("never gives a non-show item its show's season fallback", async () => {
    // Called directly, so the episode keeps the TMDB id the sync path strips
    const render = async (item: object) =>
      (
        await buildRenderContext(
          item as never,
          'show',
          false,
          collections as never,
          undefined,
          new Set(['daysUntilAction']),
          seasonFallbackFor({})
        )
      ).context.daysUntilAction;

    expect(await render(episode)).toBeUndefined();
    expect(
      await render({ ...show, ratingKey: '11', Guid: [{ id: 'tmdb://1' }] })
    ).toBe(7);
  });

  it("keeps the show's countdown off an unscheduled episode", async () => {
    useEpisode();

    await apply(['30']);

    expect(renderedContext()).toBeDefined();
    expect(renderedContext()?.daysUntilAction).toBeUndefined();
  });
});

describe('Maintainerr outage on a full sync', () => {
  type Library = {
    applyOverlaysToItem: () => Promise<{ skipped: boolean }>;
    cleanupDepartedSeasonOverlays: () => Promise<void>;
    processLibraryOverlays: (
      libraryId: string,
      config: unknown,
      checkCancelled?: () => boolean,
      fetchMaintainerr?: Fetch
    ) => Promise<void>;
  };
  const lib = overlayLibraryService as unknown as Library;
  const movie = { ...show, ratingKey: '40', type: 'movie', title: 'Movie' };
  const config = {
    libraryId: 'lib',
    libraryName: 'Movies',
    mediaType: 'movie',
    fullSyncTargets: ['main'],
    enabledOverlays: [{ templateId: 1, enabled: true, layerOrder: 0 }],
  };
  let applyToItem: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mockFindByIds.mockResolvedValue([countdown]);
    mockGetLibraryContents.mockResolvedValue({ items: [movie], totalSize: 1 });
    mockGetMetadataBatch.mockResolvedValue(new Map([['40', movie]]));
    applyToItem = vi
      .spyOn(lib, 'applyOverlaysToItem')
      .mockResolvedValue({ skipped: false });
    vi.spyOn(lib, 'cleanupDepartedSeasonOverlays').mockResolvedValue();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('leaves countdown posters alone when Maintainerr is unreachable', async () => {
    await lib.processLibraryOverlays('lib', config, undefined, () =>
      Promise.resolve({ status: 'unreachable' })
    );

    expect(applyToItem).not.toHaveBeenCalled();
  });

  it('does not ask Maintainerr when nothing in the library draws a countdown', async () => {
    mockFindByIds.mockResolvedValue([
      templateReading(1, 'title', ['target:main']),
    ]);
    const fetchMaintainerr = vi
      .fn()
      .mockResolvedValue({ status: 'unavailable' });

    await lib.processLibraryOverlays(
      'lib',
      config,
      undefined,
      fetchMaintainerr
    );

    expect(fetchMaintainerr).not.toHaveBeenCalled();
    expect(applyToItem).toHaveBeenCalledTimes(1);
  });

  it('still asks Maintainerr for the season subpass when the toggle is on', async () => {
    mockFindByIds.mockResolvedValue([
      templateReading(1, 'title', ['target:main']),
    ]);
    const fetchMaintainerr = vi
      .fn()
      .mockResolvedValue({ status: 'unavailable' });

    await lib.processLibraryOverlays(
      'lib',
      { ...config, enableMaintainerrSeasonOverlays: true },
      undefined,
      fetchMaintainerr
    );

    expect(fetchMaintainerr).toHaveBeenCalledTimes(1);
  });

  it('renders them when Maintainerr is not configured', async () => {
    await lib.processLibraryOverlays('lib', config, undefined, () =>
      Promise.resolve({ status: 'unavailable' })
    );

    expect(applyToItem).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['unreachable', ['10']],
    ['unavailable', ['10', '30']],
  ])(
    'renders episode countdowns on a full sync unless Maintainerr is unreachable (%s)',
    async (status, rendered) => {
      useEpisode();
      mockFindByIds.mockResolvedValue([
        templateReading(2, 'title', ['target:main']),
        templateReading(3, 'daysUntilAction', ['target:episode']),
      ]);
      mockGetLibraryContents.mockResolvedValue({ items: [show], totalSize: 1 });
      mockGetLibraryItemsByType.mockResolvedValue([episode]);

      await lib.processLibraryOverlays(
        'lib',
        {
          ...config,
          libraryName: 'Shows',
          mediaType: 'show',
          fullSyncTargets: ['main', 'episode'],
          enabledOverlays: [
            { templateId: 2, enabled: true, layerOrder: 0 },
            { templateId: 3, enabled: true, layerOrder: 1 },
          ],
        },
        undefined,
        () => Promise.resolve({ status })
      );

      expect(
        applyToItem.mock.calls.map(
          (call: unknown[]) => (call[1] as { ratingKey: string }).ratingKey
        )
      ).toEqual(rendered);
    }
  );
});
