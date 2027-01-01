import { MaintainerrArrAction } from '@server/api/maintainerr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logger = vi.hoisted(() => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@server/logger', () => ({ default: logger }));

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

vi.mock('@server/lib/placeholders/services/PlaceholderContextService', () => ({
  placeholderContextService: {
    isPlaceholderItem: () => true,
    isPlaceholderItemAsync: () => Promise.resolve(false),
  },
}));

import { overlayLibraryService } from './OverlayLibraryService';

type Internals = {
  applyOverlaysToItem: (...args: unknown[]) => Promise<unknown>;
  applyOverlaysToCollectionItems: (
    items: { ratingKey: string; target: string }[],
    libraryId: string,
    options?: { onItemComplete?: (...args: unknown[]) => void }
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

const season = (thumb?: string) => ({
  ratingKey: 'sp',
  type: 'season',
  title: 'Specials',
  index: 0,
  leafCount: 1,
  parentRatingKey: 'show',
  librarySectionID: 'lib',
  thumb,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockFindOne.mockResolvedValue({
    mediaType: 'show',
    enabledOverlays: [{ templateId: 1, enabled: true, layerOrder: 0 }],
  });
  mockFindByIds.mockResolvedValue([template]);
  mockGetMetadata.mockResolvedValue({ ratingKey: 'show', type: 'show' });
  vi.spyOn(svc, 'applyOverlaysToItem').mockResolvedValue({ skipped: false });
});

describe('manual single-season apply', () => {
  it('skips a poster-less season of a placeholder show', async () => {
    mockGetMetadataBatch.mockResolvedValue(new Map([['sp', season()]]));
    const onItemComplete = vi.fn();

    await svc.applyOverlaysToCollectionItems(
      [{ ratingKey: 'sp', target: 'season' }],
      'lib',
      { onItemComplete }
    );

    expect(svc.applyOverlaysToItem).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      'Skipped placeholder seasons without their own poster',
      expect.objectContaining({ libraryId: 'lib', ratingKey: 'sp' })
    );
    expect(onItemComplete).toHaveBeenCalledWith(
      'skipped',
      expect.objectContaining({ ratingKey: 'sp' }),
      'Placeholder season has no poster of its own',
      undefined
    );
  });

  it('still renders a placeholder Specials season with its own poster', async () => {
    mockGetMetadataBatch.mockResolvedValue(
      new Map([['sp', season('/library/metadata/sp/thumb/1')]])
    );

    await svc.applyOverlaysToCollectionItems(
      [{ ratingKey: 'sp', target: 'season' }],
      'lib'
    );

    expect(svc.applyOverlaysToItem).toHaveBeenCalledOnce();
  });
});

describe('Maintainerr season subpass', () => {
  const run = async (meta: ReturnType<typeof season>) => {
    mockGetMetadataBatch.mockResolvedValue(new Map([['sp', meta]]));
    const collection = {
      isActive: true,
      arrAction: MaintainerrArrAction.DELETE,
      deleteAfterDays: 30,
      type: 'season',
      title: 'C',
      media: [{ mediaServerId: 'sp', addDate: new Date().toISOString() }],
    };
    return svc.applyMaintainerrSeasonOverlays(
      { getMetadataBatch: mockGetMetadataBatch, getMetadata: mockGetMetadata },
      'lib',
      {
        libraryName: 'Lib',
        mediaType: 'show',
        fullSyncTargets: ['main', 'season'],
      },
      [template],
      { status: 'ok', collections: [collection] }
    ) as Promise<{ activeSeasonKeys: Set<string> }>;
  };

  it('skips a poster-less season of a placeholder show', async () => {
    const result = await run(season());

    expect(svc.applyOverlaysToItem).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      'Skipped placeholder seasons without their own poster',
      expect.objectContaining({ libraryId: 'lib', skipped: 1 })
    );
    expect(result.activeSeasonKeys.has('sp')).toBe(true);
  });

  it('still renders a placeholder Specials season with its own poster', async () => {
    await run(season('/library/metadata/sp/thumb/1'));

    expect(svc.applyOverlaysToItem).toHaveBeenCalledOnce();
  });
});
