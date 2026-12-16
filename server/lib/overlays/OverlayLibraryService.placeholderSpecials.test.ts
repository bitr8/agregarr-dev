import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    plex: { collectionConfigs: [], libraries: [] },
    overlays: {},
  }),
}));

vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: { getItemMetadata: () => Promise.resolve(undefined) },
}));

// Stops the render at the hash step, which receives the finished context
const mockHash = vi.fn<
  (config: {
    templateIds: number[];
    context: { isPlaceholder: boolean; downloaded: boolean };
  }) => never
>(() => {
  throw new Error('stop');
});
vi.mock('@server/utils/metadataHashing', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  calculateOverlayInputHash: (config: never) => mockHash(config),
}));

import { overlayLibraryService } from './OverlayLibraryService';

const svc = overlayLibraryService as unknown as {
  applyOverlaysToItem: (...args: unknown[]) => Promise<unknown>;
};

const template = {
  id: 1,
  getTemplateData: () => ({ elements: [] }),
  getApplicationCondition: () => ({
    sections: [
      { rules: [{ field: 'isPlaceholder', operator: 'eq', value: true }] },
    ],
  }),
};

describe('placeholder Specials season', () => {
  it('matches placeholder templates on a placeholder show', async () => {
    const getMetadata = vi.fn().mockResolvedValue({
      ratingKey: 'show',
      type: 'show',
      Children: { Metadata: [{ index: 0 }] },
    });
    const specials = {
      ratingKey: 'sp',
      type: 'season',
      title: 'Specials',
      index: 0,
      leafCount: 1,
      parentRatingKey: 'show',
      thumb: '/library/metadata/sp/thumb/1',
    };

    await svc
      .applyOverlaysToItem(
        { getMetadata },
        specials,
        [template],
        'show',
        'lib',
        'Lib',
        [],
        { fallback: false }
      )
      .catch(() => undefined);

    expect(mockHash).toHaveBeenCalledOnce();
    const { templateIds, context } = mockHash.mock.calls[0][0];
    expect(templateIds).toEqual([1]);
    expect(context).toMatchObject({ isPlaceholder: true, downloaded: false });
    expect(getMetadata).toHaveBeenCalledWith('show', { includeChildren: true });
  });

  it("skips the show lookup when full sync's placeholder shows rule it out", async () => {
    mockHash.mockClear();
    const getMetadata = vi.fn();
    const specials = {
      ratingKey: 'sp',
      type: 'season',
      title: 'Specials',
      index: 0,
      leafCount: 1,
      parentRatingKey: 'real',
    };

    await svc
      .applyOverlaysToItem(
        { getMetadata },
        specials,
        [template],
        'show',
        'lib',
        'Lib',
        [],
        { fallback: false },
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        false,
        new Set(['other'])
      )
      .catch(() => undefined);

    expect(getMetadata).not.toHaveBeenCalled();
    expect(mockHash.mock.calls[0][0].templateIds).toEqual([]);
  });
});
