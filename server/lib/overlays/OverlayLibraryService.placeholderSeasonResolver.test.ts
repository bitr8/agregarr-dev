import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    plex: { collectionConfigs: [], libraries: [] },
    overlays: {},
  }),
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
const mockGetMetadata = vi.fn();
vi.mock('@server/api/plexapi', () => ({
  default: class {
    getMetadataBatch = mockGetMetadataBatch;
    getMetadata = mockGetMetadata;
    getMetadataSafe = vi.fn();
  },
}));

vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: { getItemMetadata: () => Promise.resolve(undefined) },
}));

import { overlayLibraryService } from './OverlayLibraryService';

type Internals = {
  applyOverlaysToItem: (...args: unknown[]) => Promise<unknown>;
  applyOverlaysToCollectionItems: (
    items: { ratingKey: string; target: string }[],
    libraryId: string,
    options?: {
      onItemComplete?: (...args: unknown[]) => void;
      placeholderShowKeys?: ReadonlySet<string>;
    }
  ) => Promise<void>;
  applyMaintainerrSeasonOverlays: (...args: unknown[]) => Promise<unknown>;
};
const svc = overlayLibraryService as unknown as Internals;

const template = {
  id: 1,
  getTags: () => ['target:season'],
  getTemplateData: () => ({ elements: [] }),
  getApplicationCondition: () => null,
};

const season = (ratingKey: string) => ({
  ratingKey,
  type: 'season',
  title: 'Season',
  index: 1,
  leafCount: 3,
  parentRatingKey: 'show',
  librarySectionID: 'lib',
});

beforeEach(() => {
  vi.clearAllMocks();
  mockFindOne.mockResolvedValue({
    mediaType: 'show',
    enabledOverlays: [{ templateId: 1, enabled: true, layerOrder: 0 }],
  });
  mockFindByIds.mockResolvedValue([template]);
  mockGetMetadata.mockResolvedValue({ ratingKey: 'show', type: 'show' });
  mockGetMetadataBatch.mockResolvedValue(
    new Map([
      ['s1', season('s1')],
      ['s2', season('s2')],
    ])
  );
  vi.spyOn(svc, 'applyOverlaysToItem').mockResolvedValue({ skipped: false });
});

describe('poster-less seasons of a real show', () => {
  it('renders them and looks the parent up once', async () => {
    await svc.applyOverlaysToCollectionItems(
      [
        { ratingKey: 's1', target: 'season' },
        { ratingKey: 's2', target: 'season' },
      ],
      'lib'
    );

    expect(svc.applyOverlaysToItem).toHaveBeenCalledTimes(2);
    const parentLookups = mockGetMetadata.mock.calls.filter(
      ([key, opts]) => key === 'show' && opts?.includeChildren
    );
    expect(parentLookups).toHaveLength(1);
  });
});

describe('full-sync child batches', () => {
  it('use the known placeholder shows without a live parent lookup', async () => {
    await svc.applyOverlaysToCollectionItems(
      [
        { ratingKey: 's1', target: 'season' },
        { ratingKey: 's2', target: 'season' },
      ],
      'lib',
      { placeholderShowKeys: new Set<string>() }
    );

    expect(svc.applyOverlaysToItem).toHaveBeenCalledTimes(2);
    const parentLookups = mockGetMetadata.mock.calls.filter(
      ([key, opts]) => key === 'show' && opts?.includeChildren
    );
    expect(parentLookups).toHaveLength(0);
  });

  it('skip seasons of a show in the known placeholder set', async () => {
    await svc.applyOverlaysToCollectionItems(
      [{ ratingKey: 's1', target: 'season' }],
      'lib',
      { placeholderShowKeys: new Set(['show']) }
    );

    expect(svc.applyOverlaysToItem).not.toHaveBeenCalled();
  });
});
