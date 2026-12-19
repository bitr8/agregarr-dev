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

const mockGetCollectionItemsOrThrow = vi.fn();
const mockGetMetadataBatch = vi.fn();
const mockGetMetadataSafe = vi.fn();
vi.mock('@server/api/plexapi', () => ({
  default: class {
    getCollectionItemsOrThrow = mockGetCollectionItemsOrThrow;
    getMetadataBatch = mockGetMetadataBatch;
    getMetadataSafe = mockGetMetadataSafe;
  },
}));

vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getTvShow = () => Promise.resolve({});
  },
}));

const mockGetRequests = vi.fn();
vi.mock('@server/api/overseerr', () => ({
  default: class {
    getRequests = mockGetRequests;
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

// eslint-disable-next-line no-relative-import-paths/no-relative-import-paths -- server tsconfig has no @app alias
import { AVAILABLE_VARIABLES } from '../../../src/components/OverlayEditor/types';
import {
  overlayLibraryService,
  TransientOverlayError,
} from './OverlayLibraryService';
import { clearSeerrRequestCache, indexSeerrRequests } from './seerrRequests';
import fixture from './__fixtures__/seerrRequestList.json';

type Internals = {
  applyOverlaysToItem: (...args: unknown[]) => Promise<unknown>;
  fetchTmdbChildRatingContexts: (...args: unknown[]) => Promise<unknown>;
  applyOverlaysToCollectionItems: (
    items: (string | { ratingKey: string; target: string })[],
    libraryId: string,
    options?: { onItemComplete?: (...args: unknown[]) => void }
  ) => Promise<void>;
};
const svc = overlayLibraryService as unknown as Internals;

const FIELDS = (
  Object.values(AVAILABLE_VARIABLES).flat() as { field: string }[]
).map((v) => v.field);

const template = {
  id: 1,
  getTags: () => ['main'],
  getTemplateData: () => ({
    elements: FIELDS.map((field) => ({
      type: 'variable',
      properties: { segments: [{ type: 'variable', field }] },
    })),
  }),
  getApplicationCondition: () => null,
};

const NOW = new Date('2026-09-17T00:00:00.000Z');
const metadata = {
  ratingKey: '10',
  type: 'show',
  title: 'Show',
  guid: 'plex://show/1',
  Guid: [],
  Media: [],
  addedAt: 1_700_000_000,
  updatedAt: 1_700_000_100,
  viewCount: 7,
  lastViewedAt: 1_750_000_000,
  childCount: 4,
};

const captureContext = async (run: () => Promise<unknown>) => {
  mockHash.mockImplementation((config: { context: unknown }) => {
    throw Object.assign(new Error('captured'), { context: config.context });
  });
  mockHash.mockClear();
  await run().catch(() => undefined);
  expect(mockHash).toHaveBeenCalledTimes(1);
  return mockHash.mock.calls[0][0].context as Record<string, unknown>;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mockGetSettings.mockReturnValue({
    plex: { collectionConfigs: [], libraries: [] },
    overlays: {},
  });
  mockFindOne.mockResolvedValue({
    mediaType: 'show',
    enabledOverlays: [{ templateId: 1, enabled: true, layerOrder: 0 }],
  });
  mockFindByIds.mockResolvedValue([template]);
  mockGetMetadataBatch.mockResolvedValue(new Map([['10', metadata]]));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('overlay context parity between full sync and collection-triggered apply', () => {
  it('builds the same context for every AVAILABLE_VARIABLES field', async () => {
    const fullSync = await captureContext(() =>
      svc.applyOverlaysToItem(
        {},
        { ...metadata },
        [template],
        'show',
        'lib',
        'Lib',
        undefined,
        { fallback: false }
      )
    );
    const collection = await captureContext(() =>
      svc.applyOverlaysToCollectionItems(['10'], 'lib')
    );

    expect(collection.seasonsAvailable).toBe(4);
    expect(collection.viewCount).toBe(7);
    expect(collection.daysSinceLastPlayed).toBeGreaterThan(0);
    for (const field of FIELDS) {
      expect(collection[field], field).toEqual(fullSync[field]);
    }
  });

  it('carries the version count through both paths', async () => {
    const multi = {
      ...metadata,
      type: 'movie',
      Media: [
        { videoResolution: '1080', Part: [{ file: '/m/a.mkv' }] },
        { videoResolution: '1080', Part: [{ file: '/m/b.mkv' }] },
      ],
    };
    mockFindOne.mockResolvedValue({
      mediaType: 'movie',
      enabledOverlays: [{ templateId: 1, enabled: true, layerOrder: 0 }],
    });
    mockGetMetadataBatch.mockResolvedValue(new Map([['10', multi]]));

    const fullSync = await captureContext(() =>
      svc.applyOverlaysToItem(
        {},
        { ...multi },
        [template],
        'movie',
        'lib',
        'Lib',
        undefined,
        { fallback: false }
      )
    );
    const collection = await captureContext(() =>
      svc.applyOverlaysToCollectionItems(['10'], 'lib')
    );

    expect(collection.versionCount).toBe(2);
    expect(collection.hasMultipleVersions).toBe(true);
    expect(fullSync.versionCount).toBe(2);
    expect(fullSync.hasMultipleVersions).toBe(true);
  });
});

describe('Seerr request fields on both paths', () => {
  it('builds the same request fields for a full sync and a collection apply', async () => {
    const seerrShow = { ...metadata, Guid: [{ id: 'tmdb://127366' }] };
    mockGetMetadataBatch.mockResolvedValue(new Map([['10', seerrShow]]));
    mockGetSettings.mockReturnValue({
      plex: { collectionConfigs: [], libraries: [] },
      overlays: {},
      overseerr: { hostname: 'seerr', apiKey: 'key' },
    });
    mockGetRequests.mockResolvedValue(fixture);
    clearSeerrRequestCache();
    const index = indexSeerrRequests(fixture.results as never);

    const fullSync = await captureContext(() =>
      svc.applyOverlaysToItem(
        {},
        { ...seerrShow },
        [template],
        'show',
        'lib',
        'Lib',
        undefined,
        { fallback: false },
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        false,
        undefined,
        undefined,
        index
      )
    );
    const collection = await captureContext(() =>
      svc.applyOverlaysToCollectionItems(['10'], 'lib')
    );

    expect(fullSync.seerrRequestStatus).toBe('approved');
    expect(fullSync.seerrRequestedSeasons).toEqual([1, 2]);
    for (const field of FIELDS.filter((f) => f.startsWith('seerr'))) {
      expect(collection[field], field).toEqual(fullSync[field]);
    }
  });
});

describe('item outcomes reported to the caller', () => {
  it.each([
    [
      'a skip because a source failed',
      () => Promise.resolve({ skipped: true, transient: true }),
      ['skipped', undefined, true],
    ],
    [
      'a failed upload',
      () => Promise.reject(new TransientOverlayError('ECONNRESET')),
      ['error', 'ECONNRESET', true],
    ],
    [
      'any other failure',
      () => Promise.reject(new Error('render failed')),
      ['error', 'render failed', false],
    ],
  ])('passes on %s', async (_name, result, [outcome, message, transient]) => {
    vi.spyOn(svc, 'applyOverlaysToItem').mockImplementationOnce(result);
    const onItemComplete = vi.fn();

    await svc.applyOverlaysToCollectionItems(['10'], 'lib', { onItemComplete });

    expect(onItemComplete).toHaveBeenCalledWith(
      outcome,
      expect.objectContaining({ ratingKey: '10' }),
      message,
      transient
    );
  });

  it.each([
    ['a failed Plex lookup as worth retrying', { status: 'error' }, true],
    ['an item deleted from Plex as final', { status: 'not_found' }, false],
  ])('reports %s', async (_name, safe, transient) => {
    mockGetMetadataBatch.mockResolvedValue(new Map());
    mockGetMetadataSafe.mockResolvedValue(safe);
    const onItemComplete = vi.fn();

    await svc.applyOverlaysToCollectionItems(['10'], 'lib', { onItemComplete });

    expect(onItemComplete.mock.calls[0][0]).toBe('error');
    expect(!!onItemComplete.mock.calls[0][3]).toBe(transient);
  });

  it('marks a failed TMDB season rating lookup as worth retrying', async () => {
    mockFindByIds.mockResolvedValue([
      { ...template, getTags: () => ['target:season'] },
    ]);
    vi.spyOn(svc, 'fetchTmdbChildRatingContexts').mockResolvedValueOnce({
      contexts: new Map(),
      failedRatingKeys: new Set(['10']),
    });
    const onItemComplete = vi.fn();

    await svc.applyOverlaysToCollectionItems(
      [{ ratingKey: '10', target: 'season' }],
      'lib',
      { onItemComplete }
    );

    expect(onItemComplete).toHaveBeenCalledWith(
      'error',
      expect.objectContaining({ ratingKey: '10' }),
      expect.stringContaining('TMDB season rating'),
      true
    );
  });
});
