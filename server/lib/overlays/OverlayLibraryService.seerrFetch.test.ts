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
const mockGetLibraryContents = vi.fn();
const mockGetLibraryItemsByType = vi.fn();
vi.mock('@server/api/plexapi', () => ({
  default: class {
    getMetadataBatch = mockGetMetadataBatch;
    getMetadataSafe = mockGetMetadataSafe;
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
const mockGetShow = vi.fn();
vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getTvShow = mockGetShow;
  },
}));

const mockGetRequests = vi.fn();
vi.mock('@server/api/overseerr', () => ({
  default: class {
    getRequests = mockGetRequests;
  },
}));

vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: {
    getItemMetadata: () => Promise.resolve(undefined),
    getOverlaidSeasonMetadata: () => Promise.resolve([]),
  },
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

import logger from '@server/logger';
import type { calculateOverlayInputHash } from '@server/utils/metadataHashing';
import { overlayLibraryService } from './OverlayLibraryService';
import { clearSeerrRequestCache } from './seerrRequests';
import fixture from './__fixtures__/seerrRequestList.json';

type Item = {
  ratingKey: string;
  target?: string;
  contextFallbackRatingKey?: string;
  contextOverrides?: Record<string, unknown>;
};
type Fetch = (libraryId: string) => Promise<unknown>;
type Internals = {
  sharedSeerr?: unknown;
  applyOverlaysToCollectionItems: (
    items: (string | Item)[],
    libraryId: string,
    options?: {
      fetchSeerr?: Fetch;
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
const mainStatus = templateReading(1, 'seerrRequestStatus', ['target:main']);
const mainTitle = templateReading(1, 'title', ['target:main']);
const seasonStatus = templateReading(2, 'seerrRequestStatus', [
  'target:season',
]);
const episodeStatus = templateReading(3, 'seerrRequestStatus', [
  'target:episode',
]);

const base = {
  guid: 'plex://x',
  Media: [],
  addedAt: 1_700_000_000,
  updatedAt: 1_700_000_100,
};
// Show 127366: season 1 completed, season 2 approved, in the fixture
const show = {
  ...base,
  ratingKey: '10',
  type: 'show',
  title: 'Show',
  Guid: [{ id: 'tmdb://127366' }],
};
const movie = {
  ...base,
  ratingKey: '11',
  type: 'movie',
  title: 'Movie',
  Guid: [{ id: 'tmdb://1090869' }],
};
// Child Guids are in TMDB's season/episode namespace: this one collides with another
// requested show, whose season 1 is approved, so a lookup by it would read 'approved'
const season = (index: number) => ({
  ...base,
  ratingKey: `2${index}`,
  parentRatingKey: '10',
  type: 'season',
  title: `Season ${index}`,
  index,
  Guid: [{ id: 'tmdb://290825' }],
});
const episode = {
  ...base,
  ratingKey: '30',
  parentRatingKey: '21',
  grandparentRatingKey: '10',
  type: 'episode',
  title: 'Pilot',
  index: 1,
  parentIndex: 2,
  Guid: [{ id: 'tmdb://290825' }],
};

const configured = {
  plex: { collectionConfigs: [], libraries: [] },
  overlays: {},
  overseerr: { hostname: 'seerr', port: 5055, apiKey: 'key' },
};
const requests = (patch?: (r: Record<string, unknown>) => unknown) =>
  patch ? fixture.results.map(patch) : fixture.results;
const listOf = (results: unknown[]) => ({
  pageInfo: { pages: 1, pageSize: 100, results: results.length, page: 1 },
  results,
});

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
const renderedContext = (call = 0) =>
  mockHash.mock.calls[call]?.[0].context as Record<string, unknown> | undefined;

const useLibrary = (
  mediaType: 'movie' | 'show',
  templates: unknown[],
  metadata: object[]
) => {
  mockFindOne.mockResolvedValue({
    mediaType,
    enabledOverlays: templates.map((_, i) => ({
      templateId: i + 1,
      enabled: true,
      layerOrder: i,
    })),
  });
  mockFindByIds.mockResolvedValue(templates);
  mockGetMetadataBatch.mockResolvedValue(
    new Map(
      metadata.map((m) => [(m as { ratingKey: string }).ratingKey, m] as const)
    )
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetRequests.mockReset();
  mockGetShow.mockReset();
  mockGetShow.mockResolvedValue({});
  mockGetMetadataSafe.mockResolvedValue({ status: 'not_found' });
  mockGetSettings.mockReturnValue(configured);
  clearSeerrRequestCache();
  svc.sharedSeerr = undefined;
  mockGetRequests.mockResolvedValue(listOf(requests()));
  useLibrary('show', [mainStatus], [show]);
  mockHash.mockImplementation(() => {
    throw new Error('stop after hashing');
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Seerr fields on the per-item overlay path', () => {
  it("puts a show poster's request fields into its context", async () => {
    await apply(['10']);

    expect(renderedContext()).toMatchObject({
      seerrRequested: true,
      seerrRequestStatus: 'approved',
      seerrRequestedSeasons: [1, 2],
      seerrApprovedSeasonCount: 1,
      seerrMediaStatus: 'available',
    });
  });

  it('matches a movie on its TMDB id and media type', async () => {
    useLibrary('movie', [mainStatus], [movie]);

    await apply(['11']);

    expect(renderedContext()).toMatchObject({
      seerrRequestStatus: 'approved',
      seerrMediaStatus: 'processing',
    });
  });

  it("says 'none' for a title nobody requested", async () => {
    useLibrary(
      'show',
      [mainStatus],
      [{ ...show, Guid: [{ id: 'tmdb://424242' }] }]
    );

    await apply(['10']);

    expect(renderedContext()).toMatchObject({
      seerrRequested: false,
      seerrRequestStatus: 'none',
    });
  });

  it("reads a season by the show's TMDB id and its own season number", async () => {
    useLibrary('show', [seasonStatus], [show, season(1), season(2)]);

    await apply([
      {
        ratingKey: '21',
        target: 'season',
        contextFallbackRatingKey: '10',
        contextOverrides: { seasonNumber: 1 },
      },
      {
        ratingKey: '22',
        target: 'season',
        contextFallbackRatingKey: '10',
        contextOverrides: { seasonNumber: 2 },
      },
    ]);

    expect(renderedContext(0)?.seerrRequestStatus).toBe('completed');
    expect(renderedContext(1)?.seerrRequestStatus).toBe('approved');
  });

  it("gives an episode its season's status", async () => {
    useLibrary('show', [episodeStatus], [show, season(2), episode]);

    await apply([
      {
        ratingKey: '30',
        target: 'episode',
        contextFallbackRatingKey: '10',
        contextOverrides: { seasonNumber: 2, episodeNumber: 1 },
      },
    ]);

    expect(renderedContext()).toMatchObject({
      seerrRequestStatus: 'approved',
      seerrApprovedSeasonCount: 1,
    });
  });

  it('leaves the request fields off a season whose show Plex lists with no TMDB id', async () => {
    useLibrary(
      'show',
      [seasonStatus],
      [{ ...show, Guid: [{ id: 'imdb://tt1' }] }, season(1)]
    );

    const outcomes = await apply([
      { ratingKey: '21', target: 'season', contextFallbackRatingKey: '10' },
    ]);

    expect(outcomes.map(([, outcome]) => outcome)).not.toContain('skipped');
    expect(renderedContext()).toBeDefined();
    expect(renderedContext()?.seerrRequestStatus).toBeUndefined();
  });

  it("finds the show from the season's own parent when no fallback key was given", async () => {
    useLibrary('show', [seasonStatus], [show, season(2)]);

    await apply([{ ratingKey: '22', target: 'season' }]);

    expect(renderedContext()?.seerrRequestStatus).toBe('approved');
  });

  it('holds a season back, with no extra Plex call, when the batch missed its show', async () => {
    useLibrary('show', [seasonStatus], [season(1)]);

    const outcomes = await apply([
      { ratingKey: '21', target: 'season', contextFallbackRatingKey: '10' },
    ]);

    expect(mockGetMetadataSafe).not.toHaveBeenCalled();
    expect(mockHash).not.toHaveBeenCalled();
    expect(outcomes).toEqual([
      ['21', 'skipped', expect.stringContaining('show'), true],
    ]);
  });

  it('renders a non-Seerr episode as before in a batch whose show was missed', async () => {
    useLibrary(
      'show',
      [seasonStatus, templateReading(3, 'title', ['target:episode'])],
      [season(1), { ...episode, grandparentRatingKey: '10' }]
    );

    const outcomes = await apply([
      { ratingKey: '21', target: 'season', contextFallbackRatingKey: '10' },
      { ratingKey: '30', target: 'episode', contextFallbackRatingKey: '10' },
    ]);

    expect(mockGetMetadataSafe).not.toHaveBeenCalled();
    expect(outcomes[0]).toEqual([
      '21',
      'skipped',
      expect.stringContaining('show'),
      true,
    ]);
    expect(mockHash).toHaveBeenCalledTimes(1);
    expect(renderedContext()?.seerrRequestStatus).toBeUndefined();
  });

  it('holds an episode back for a Seerr outage even when IMDb filtering removes its only template', async () => {
    const both = {
      ...templateReading(3, 'imdbRating', ['target:episode']),
      getTemplateData: () => ({
        elements: ['imdbRating', 'seerrRequestStatus'].map((field) => ({
          type: 'variable',
          properties: { segments: [{ type: 'variable', field }] },
        })),
      }),
    };
    useLibrary('show', [both], [show, season(2), { ...episode, Guid: [] }]);
    mockGetRequests.mockRejectedValue(new Error('connect ECONNREFUSED'));

    const outcomes = await apply([
      {
        ratingKey: '30',
        target: 'episode',
        contextFallbackRatingKey: '10',
        contextOverrides: { seasonNumber: 2, episodeNumber: 1 },
      },
    ]);

    expect(mockGetRequests).toHaveBeenCalled();
    expect(outcomes).toEqual([
      ['30', 'skipped', expect.stringContaining('Seerr'), true],
    ]);
  });

  it('never calls Seerr when no template reads a request field', async () => {
    useLibrary('show', [mainTitle], [show]);

    await apply(['10']);

    expect(mockGetRequests).not.toHaveBeenCalled();
    expect(renderedContext()).toBeDefined();
  });

  it("does not wait on Seerr for a batch whose posters don't read it", async () => {
    useLibrary(
      'show',
      [mainStatus, templateReading(4, 'title', ['target:season'])],
      [show, season(1)]
    );

    await apply([
      { ratingKey: '21', target: 'season', contextFallbackRatingKey: '10' },
    ]);

    expect(mockGetRequests).not.toHaveBeenCalled();
    expect(renderedContext()).toBeDefined();
  });

  it('lists the requests once for every batch of a job', async () => {
    const fetchSeerr = overlayLibraryService.seerrForJob();
    for (const libraryId of ['lib', 'other']) {
      await svc
        .applyOverlaysToCollectionItems(['10'], libraryId, { fetchSeerr })
        .catch(() => undefined);
    }

    expect(mockGetRequests).toHaveBeenCalledTimes(1);
    expect(mockHash).toHaveBeenCalledTimes(2);
  });

  it('leaves the poster alone when Seerr cannot be reached', async () => {
    mockGetRequests.mockRejectedValue(new Error('connect ECONNREFUSED'));

    const outcomes = await apply(['10']);

    expect(mockHash).not.toHaveBeenCalled();
    expect(outcomes).toEqual([
      ['10', 'skipped', expect.stringContaining('Seerr'), true],
    ]);
  });

  it('holds back a season too, and does not call a failed Seerr again for queued items', async () => {
    useLibrary('show', [seasonStatus], [show, season(1)]);
    mockGetRequests.mockRejectedValue(new Error('timeout of 30000ms'));

    const first = await apply([
      { ratingKey: '21', target: 'season', contextFallbackRatingKey: '10' },
    ]);
    await apply(
      [{ ratingKey: '21', target: 'season', contextFallbackRatingKey: '10' }],
      'other'
    );

    expect(first[0]?.[1]).toBe('skipped');
    expect(mockHash).not.toHaveBeenCalled();
    expect(mockGetRequests).toHaveBeenCalledTimes(1);
  });

  it('asks an unreachable Seerr again for the next library, warning once', async () => {
    mockGetRequests.mockRejectedValue(new Error('connect ECONNREFUSED'));
    const warn = vi.spyOn(logger, 'warn');
    const fetchSeerr = overlayLibraryService.seerrForJob();

    for (const libraryId of ['1', '1', '2']) await fetchSeerr(libraryId);

    expect(mockGetRequests).toHaveBeenCalledTimes(2);
    expect(
      warn.mock.calls.filter(([message]) => String(message).includes('Seerr'))
    ).toHaveLength(1);
  });

  it('renders without request fields, and without skipping, when Seerr is not configured', async () => {
    mockGetSettings.mockReturnValue({ ...configured, overseerr: undefined });

    const outcomes = await apply(['10']);

    expect(mockGetRequests).not.toHaveBeenCalled();
    expect(outcomes.map(([, outcome]) => outcome)).not.toContain('skipped');
    expect(renderedContext()).toBeDefined();
    expect(renderedContext()?.seerrRequestStatus).toBeUndefined();
  });
});

describe('request status in the overlay input hash', () => {
  it('changes when the status changes', async () => {
    const hashes = await recordRealHashes();

    for (const status of [2, 1]) {
      clearSeerrRequestCache();
      svc.sharedSeerr = undefined;
      mockGetRequests.mockResolvedValue(
        listOf(
          requests((r) =>
            (r as { id: number }).id === 279
              ? { ...r, status, seasons: [{ seasonNumber: 1, status }] }
              : r
          )
        )
      );
      await apply(['10']);
    }

    expect(hashes).toHaveLength(2);
    expect(hashes[0]).not.toBe(hashes[1]);
  });

  it('moves when a template that matches on the status stops matching', async () => {
    const approvedOnly = {
      ...templateReading(1, 'title', ['target:main']),
      getApplicationCondition: () => ({
        sections: [
          {
            rules: [
              {
                field: 'seerrRequestStatus',
                operator: 'eq',
                value: 'approved',
              },
            ],
          },
        ],
      }),
    };
    useLibrary('show', [approvedOnly], [show]);
    const hashes = await recordRealHashes();

    for (const status of [2, 1]) {
      clearSeerrRequestCache();
      svc.sharedSeerr = undefined;
      mockGetRequests.mockResolvedValue(
        listOf(
          requests((r) =>
            (r as { id: number }).id === 279
              ? { ...r, status, seasons: [{ seasonNumber: 1, status }] }
              : r
          )
        )
      );
      await apply(['10']);
    }

    expect(hashes).toHaveLength(2);
    expect(hashes[0]).not.toBe(hashes[1]);
  });
});

describe('Seerr fields on the full library path', () => {
  const libraryConfig = (mediaType: 'movie' | 'show') => ({
    libraryId: 'lib',
    libraryName: 'Lib',
    mediaType,
    enabledOverlays: [{ templateId: 1, enabled: true, layerOrder: 0 }],
  });
  const useMovieLibrary = (templates: unknown[]) => {
    mockFindOne.mockResolvedValue(libraryConfig('movie'));
    mockFindByIds.mockResolvedValue(templates);
    mockGetMetadataBatch.mockResolvedValue(new Map([['11', movie]]));
    mockGetLibraryContents.mockResolvedValue({ items: [movie], totalSize: 1 });
    mockGetLibraryItemsByType.mockResolvedValue([]);
  };

  it('puts the request fields into a library run, listing the requests once', async () => {
    useMovieLibrary([mainStatus]);

    await overlayLibraryService
      .applyOverlaysToLibrary('lib')
      .catch(() => undefined);

    expect(mockGetRequests).toHaveBeenCalledTimes(1);
    expect(renderedContext()).toMatchObject({
      seerrRequestStatus: 'approved',
      seerrMediaStatus: 'processing',
    });
  });

  it('never calls Seerr for a library whose templates do not read it', async () => {
    useMovieLibrary([mainTitle]);

    await overlayLibraryService
      .applyOverlaysToLibrary('lib')
      .catch(() => undefined);

    expect(mockGetRequests).not.toHaveBeenCalled();
    expect(renderedContext()).toBeDefined();
  });

  it('keeps the poster while a request has no TMDB ID, and reads the list again next run', async () => {
    useMovieLibrary([mainStatus]);
    mockGetRequests.mockResolvedValueOnce(
      listOf(
        requests((r) => ({
          ...r,
          media: { ...(r.media as object), tmdbId: undefined },
        }))
      )
    );

    await overlayLibraryService
      .applyOverlaysToLibrary('lib')
      .catch(() => undefined);
    expect(mockHash).not.toHaveBeenCalled();

    await overlayLibraryService
      .applyOverlaysToLibrary('lib')
      .catch(() => undefined);
    expect(renderedContext()).toMatchObject({ seerrRequestStatus: 'approved' });
  });

  it('skips the poster, rendering nothing, when Seerr cannot be reached', async () => {
    useMovieLibrary([mainStatus]);
    mockGetRequests.mockRejectedValue(new Error('connect ECONNREFUSED'));

    await overlayLibraryService
      .applyOverlaysToLibrary('lib')
      .catch(() => undefined);

    expect(mockGetRequests).toHaveBeenCalled();
    expect(mockHash).not.toHaveBeenCalled();
  });
});

describe('Seerr fields on the Maintainerr season subpass', () => {
  const subpass = (seasonMeta: object, shows: object[] = [show]) => {
    const both = {
      ...templateReading(2, 'daysUntilAction', ['target:season']),
      getTemplateData: () => ({
        elements: ['daysUntilAction', 'seerrRequestStatus'].map((field) => ({
          type: 'variable',
          properties: { segments: [{ type: 'variable', field }] },
        })),
      }),
    };
    const now = new Date().toISOString();
    const collections = [
      {
        id: 1,
        libraryId: 1,
        title: 'Leaving',
        type: 'season',
        isActive: true,
        arrAction: 0,
        deleteAfterDays: 7,
        media: [{ mediaServerId: '21', tmdbId: 1, addDate: now }],
      },
    ];
    mockGetMetadataBatch.mockImplementation((keys: string[]) =>
      Promise.resolve(
        new Map(
          [...shows, seasonMeta]
            .filter((m) =>
              keys.includes((m as { ratingKey: string }).ratingKey)
            )
            .map((m) => [(m as { ratingKey: string }).ratingKey, m] as const)
        )
      )
    );
    return (
      overlayLibraryService as unknown as {
        applyMaintainerrSeasonOverlays: (
          ...args: unknown[]
        ) => Promise<unknown>;
      }
    ).applyMaintainerrSeasonOverlays(
      {
        getMetadataBatch: mockGetMetadataBatch,
        getMetadataSafe: mockGetMetadataSafe,
      },
      'lib',
      { mediaType: 'show' },
      [both],
      { status: 'ok', collections },
      undefined,
      undefined,
      undefined,
      overlayLibraryService.seerrForJob()
    );
  };
  const inLibrary = { librarySectionID: 'lib', title: 'Season 1' };

  it('renders a season with its own number, from the show request', async () => {
    await subpass({ ...season(1), ...inLibrary }).catch(() => undefined);

    expect(renderedContext()).toMatchObject({
      seerrRequestStatus: 'completed',
      daysUntilAction: 7,
    });
  });

  const recordSkips = () => {
    const internals = overlayLibraryService as unknown as {
      updateProgress: (id: string, fn: (p: unknown) => void) => void;
      recordProgressOutcome: (...args: unknown[]) => void;
    };
    vi.spyOn(internals, 'updateProgress').mockImplementation((_id, fn) =>
      fn({ totalItems: 0, targetProgress: { season: { totalItems: 0 } } })
    );
    return vi
      .spyOn(internals, 'recordProgressOutcome')
      .mockImplementation(() => undefined);
  };
  const expectSkipped = (
    record: ReturnType<typeof recordSkips>,
    result: unknown
  ) => {
    expect(result).toMatchObject({
      activeSeasonKeys: new Set(['21']),
      cancelled: false,
    });
    expect(mockHash).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ ratingKey: '21' }),
      'skipped',
      expect.stringContaining('show')
    );
  };

  it('holds back a season whose show the subpass did not get, with no extra Plex call', async () => {
    const record = recordSkips();

    const result = await subpass({ ...season(1), ...inLibrary }, []);

    expectSkipped(record, result);
    expect(mockGetMetadataSafe).not.toHaveBeenCalled();
  });

  it('holds back a season Plex gave no number, instead of reading the whole show', async () => {
    const record = recordSkips();

    const result = await subpass({
      ...season(1),
      ...inLibrary,
      index: undefined,
    });

    expectSkipped(record, result);
  });
});
