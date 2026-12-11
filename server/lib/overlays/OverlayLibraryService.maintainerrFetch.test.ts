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
vi.mock('@server/api/plexapi', () => ({
  default: class {
    getMetadataBatch = mockGetMetadataBatch;
    getLibraryContents = mockGetLibraryContents;
  },
}));

vi.mock('@server/lib/overlays/PlexBasePosterManager', () => ({
  plexBasePosterManager: {
    clearTmdbUrlCache: () => undefined,
    cleanTmdbCache: () => Promise.resolve(),
  },
}));

// The episode fixture carries a TMDB id, which would otherwise reach the network
vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getTvShow = () => Promise.resolve({});
  },
}));

const mockGetCollections = vi.fn();
vi.mock('@server/api/maintainerr', () => ({
  default: class {
    getCollections = mockGetCollections;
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

const mockHash = vi.fn();
vi.mock('@server/utils/metadataHashing', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  calculateOverlayInputHash: (config: unknown) => mockHash(config),
}));

import { overlayLibraryService } from './OverlayLibraryService';

type Item = {
  ratingKey: string;
  target?: string;
  contextFallbackRatingKey?: string;
};
type Internals = {
  maintainerrCache?: unknown;
  applyOverlaysToCollectionItems: (
    items: (string | Item)[],
    libraryId: string,
    options?: {
      fetchMaintainerr?: () => Promise<unknown>;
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

const apply = async (items: (string | Item)[]) => {
  const outcomes: [string, string, string | undefined, boolean?][] = [];
  await svc
    .applyOverlaysToCollectionItems(items, 'lib', {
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
  svc.maintainerrCache = undefined;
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
});

describe('Maintainerr data on the per-item overlay path', () => {
  it('gives a show poster the same countdown a full sync does', async () => {
    await apply(['10']);

    expect(renderedContext()?.daysUntilAction).toBe(7);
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
    for (const key of ['10', '10']) {
      await svc
        .applyOverlaysToCollectionItems([key], 'lib', { fetchMaintainerr })
        .catch(() => undefined);
    }

    expect(mockGetCollections).toHaveBeenCalledTimes(1);
    expect(mockHash).toHaveBeenCalledTimes(2);
  });

  it('asks an unreachable Maintainerr once for queued items', async () => {
    mockGetCollections.mockRejectedValue(new Error('timeout of 30000ms'));

    await apply(['10']);
    await apply(['10']);

    expect(mockGetCollections).toHaveBeenCalledTimes(1);
  });

  it('retries a minute after a fetch', async () => {
    await apply(['10']);
    vi.advanceTimersByTime(61_000);
    await apply(['10']);

    expect(mockGetCollections).toHaveBeenCalledTimes(2);
  });

  it('renders as before when Maintainerr rejects the request (4xx)', async () => {
    mockGetCollections.mockRejectedValue(
      Object.assign(new Error('Request failed with status code 401'), {
        response: { status: 401 },
      })
    );

    await apply(['10']);

    expect(renderedContext()).toBeDefined();
  });

  it('holds back when Maintainerr fails with a 5xx', async () => {
    mockGetCollections.mockRejectedValue(
      Object.assign(new Error('Request failed with status code 502'), {
        response: { status: 502 },
      })
    );

    const outcomes = await apply(['10']);

    expect(outcomes[0]?.[1]).toBe('skipped');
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
      {
        ...collections[0],
        id: 2,
        type: 'episode',
        deleteAfterDays: 5,
        media: [{ mediaServerId: '30', tmdbId: 1, addDate: NOW.toISOString() }],
      },
    ]);

    await apply(['30']);

    expect(renderedContext()?.daysUntilAction).toBe(5);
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
      fetchMaintainerr?: () => Promise<unknown>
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

  it('renders them when Maintainerr is not configured', async () => {
    await lib.processLibraryOverlays('lib', config, undefined, () =>
      Promise.resolve({ status: 'unavailable' })
    );

    expect(applyToItem).toHaveBeenCalledTimes(1);
  });
});
