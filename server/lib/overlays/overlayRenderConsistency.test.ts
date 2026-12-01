import type { MaintainerrCollection } from '@server/api/maintainerr';
import type PlexAPI from '@server/api/plexapi';
import type { PlexLibraryItem, PlexMetadata } from '@server/api/plexapi';
import type { OverlayTemplate } from '@server/entity/OverlayTemplate';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  settings: {
    overlays: { posterizarrIntegrationEnabled: false, jpegQuality: 80 },
    plex: { libraries: [] },
    maintainerr: undefined as { hostname: string; apiKey: string } | undefined,
  },
  base: vi.fn(),
  writeFile: vi.fn(),
  record: vi.fn(),
  overlaidChildren: vi.fn(),
  plexInstance: {} as object,
}));
vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
vi.mock('@server/api/plexapi', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  default: class {
    constructor() {
      return mocks.plexInstance;
    }
  },
}));
vi.mock(
  '@server/lib/collections/core/CollectionUtilities',
  async (importOriginal) => ({
    ...((await importOriginal()) as object),
    getAdminUser: vi.fn().mockResolvedValue({ plexToken: 'token' }),
  })
);
vi.mock('@server/lib/settings', () => ({ getSettings: () => mocks.settings }));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('fs/promises', () => ({
  default: {
    writeFile: mocks.writeFile,
    unlink: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: {
    getItemMetadata: vi.fn().mockResolvedValue(null),
    getOverlaidChildMetadata: mocks.overlaidChildren,
    recordOverlayApplicationWithBasePoster: mocks.record,
  },
}));
vi.mock('@server/lib/placeholders/services/PlaceholderContextService', () => ({
  placeholderContextService: {
    isPlaceholderItemAsync: vi.fn().mockResolvedValue(false),
  },
}));
vi.mock('./OverlayContextBuilder', () => ({
  buildRenderContext: vi.fn().mockResolvedValue({
    context: { title: 'Season 1' },
    criticalApiFailed: false,
  }),
}));
vi.mock('./PlexBasePosterManager', () => ({
  resolveBasePosterSource: () => 'plex',
  resolveBasePosterSourceWithTrail: () => ({ source: 'plex', tried: [] }),
  plexBasePosterManager: { getBasePosterForOverlay: mocks.base },
}));

import { getRepository } from '@server/datasource';
import * as hashing from '@server/utils/metadataHashing';
import { NO_SEASON_FALLBACK } from './maintainerrCountdown';
import { overlayLibraryService as service } from './OverlayLibraryService';
import { overlayTemplateRenderer } from './OverlayTemplateRenderer';
import { AGREGARR_OVERLAY_MARKER } from './posterOwnershipMetadata';

const renderService = service as unknown as {
  fetchMaintainerrCollections: (typeof service)['fetchMaintainerrCollections'];
  applyOverlaysToItem: (typeof service)['applyOverlaysToItem'];
};

describe('overlay render consistency', () => {
  const template = {
    id: 1,
    name: 'Season rating',
    getTags: () => ['target:season'],
    getApplicationCondition: () => undefined,
    getTemplateData: () => ({
      width: 1000,
      height: 1500,
      elements: [
        {
          type: 'variable',
          properties: {
            segments: [
              { type: 'variable', field: 'imdbRating' },
              { type: 'variable', field: 'daysUntilAction' },
            ],
          },
        },
      ],
    }),
  } as unknown as OverlayTemplate;
  const item = {
    ratingKey: 'season-1',
    parentRatingKey: 'show-1',
    title: 'Season 1',
    type: 'season',
    index: 1,
    librarySectionID: '2',
  } as unknown as PlexMetadata;
  const plex = {
    getCurrentPosterUrl: vi.fn().mockResolvedValue('/poster'),
    uploadPosterFromFile: vi.fn(),
    lockPoster: vi.fn(),
    addLabelToItem: vi.fn(),
    getMetadataBatch: vi.fn().mockResolvedValue(new Map([['season-1', item]])),
    getMetadataSafe: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([false, true])(
    'keeps hash, encoded bytes, and filename consistent when the toggle starts %s',
    async (enabled) => {
      mocks.settings.overlays.posterizarrIntegrationEnabled = enabled;
      const image = await sharp({
        create: { width: 16, height: 24, channels: 3, background: '#445566' },
      })
        .png()
        .toBuffer();
      mocks.base.mockImplementation(async () => {
        mocks.settings.overlays.posterizarrIntegrationEnabled = !enabled;
        return {
          posterBuffer: image,
          sourceUrl: '/base',
          filename: 'base.png',
        };
      });
      vi.spyOn(
        overlayTemplateRenderer,
        'renderOverlayElements'
      ).mockResolvedValue([{ input: image, left: 0, top: 0 }]);
      const hash = vi.spyOn(hashing, 'calculateOverlayInputHash');
      await service['applyOverlaysToItem'](
        plex as unknown as PlexAPI,
        item as unknown as PlexLibraryItem,
        [template],
        'show',
        '2',
        'Shows',
        undefined,
        NO_SEASON_FALLBACK
      );
      expect(plex.uploadPosterFromFile).toHaveBeenCalledOnce();
      expect(hash.mock.calls[0][0].renderOptions).toEqual(
        enabled
          ? { format: 'jpeg', jpegQuality: 80, chromaSubsampling: '4:4:4' }
          : { format: 'webp', marker: 1 }
      );
      const [filename, buffer] = mocks.writeFile.mock.calls[0];
      expect(filename).toMatch(enabled ? /\.jpg$/ : /\.webp$/);
      expect((await sharp(buffer).metadata()).format).toBe(
        enabled ? 'jpeg' : 'webp'
      );
      expect(mocks.record.mock.calls[0][2]).toBe(hash.mock.results[0].value);
    }
  );

  it('skips a marked cached base without compositing or uploading', async () => {
    mocks.settings.overlays.posterizarrIntegrationEnabled = false;
    const marked = await sharp({
      create: { width: 16, height: 24, channels: 3, background: '#445566' },
    })
      .withExif({ IFD0: { ImageDescription: AGREGARR_OVERLAY_MARKER } })
      .webp()
      .toBuffer();
    mocks.base.mockResolvedValue({
      posterBuffer: marked,
      basePosterChanged: false,
      sourceUrl: '/base',
      filename: 'base.webp',
    });
    const render = vi.spyOn(overlayTemplateRenderer, 'renderOverlayElements');
    const result = await service['applyOverlaysToItem'](
      plex as unknown as PlexAPI,
      item as unknown as PlexLibraryItem,
      [template],
      'show',
      '2',
      'Shows',
      undefined,
      NO_SEASON_FALLBACK
    );
    expect(result).toEqual({ skipped: true });
    expect(render).not.toHaveBeenCalled();
    expect(plex.uploadPosterFromFile).not.toHaveBeenCalled();
  });

  describe('Maintainerr data for season posters in a batch', () => {
    const countdown = (id: number, tags: string[]) =>
      ({
        id,
        name: 'Countdown',
        getTags: () => tags,
        getApplicationCondition: () => ({
          sections: [
            {
              rules: [{ field: 'daysUntilAction', operator: 'gte', value: 0 }],
            },
          ],
        }),
        getTemplateData: () => ({ width: 1000, height: 1500, elements: [] }),
      } as unknown as OverlayTemplate);
    const collections = [
      {
        type: 'episode',
        libraryId: 2,
        deleteAfterDays: 30,
        media: [{ mediaServerId: 'e1', addDate: new Date().toISOString() }],
      },
    ] as MaintainerrCollection[];

    const tracked = (ratingKey: string) => ({
      plexItemRatingKey: ratingKey,
      itemType: 'season',
      ourOverlayPosterUrl: 'upload://posters/1',
    });
    const reason =
      'Maintainerr countdown data was unavailable; artwork was left unchanged';
    const setup = (templates: OverlayTemplate[], requireAll = true) => {
      mocks.plexInstance = plex;
      service['maintainerrBatchCache'].clear();
      plex.getMetadataSafe.mockReset();
      plex.getCurrentPosterUrl.mockResolvedValue('upload://posters/1');
      mocks.overlaidChildren.mockResolvedValue([]);
      plex.getMetadataBatch.mockImplementation(async (keys: string[]) =>
        keys.includes('e1')
          ? new Map([
              ['e1', { type: 'episode', parentRatingKey: 'season-1' }],
              // Not an episode: must not be read as one.
              ['s9', { type: 'season', parentRatingKey: 'show-1' }],
            ])
          : new Map<string, unknown>([
              ['season-1', item],
              ['show-1', { ratingKey: 'show-1', title: 'Show', type: 'show' }],
            ])
      );
      vi.mocked(getRepository).mockImplementation(
        (entity) =>
          ((entity as { name: string }).name === 'OverlayLibraryConfig'
            ? {
                findOne: async () => ({
                  libraryId: '2',
                  libraryName: 'Shows',
                  mediaType: 'show',
                  enabledOverlays: templates.map((t) => ({
                    templateId: t.id,
                    enabled: true,
                    layerOrder: 0,
                  })),
                  requireAllSeasonsLeaving: requireAll,
                  useLatestSeasonDate: false,
                }),
              }
            : { findByIds: async () => templates }) as unknown as ReturnType<
            typeof getRepository
          >
      );
      return {
        fetch: vi
          .spyOn(renderService, 'fetchMaintainerrCollections')
          .mockResolvedValue({ status: 'ok', collections }),
        apply: vi
          .spyOn(renderService, 'applyOverlaysToItem')
          .mockResolvedValue({ skipped: false }),
      };
    };
    const season = { ratingKey: 'season-1', target: 'season' as const };

    it('fetches once and hands a season its collections and episode parentage', async () => {
      const { fetch, apply } = setup([countdown(1, ['target:season'])]);

      await service.applyOverlaysToCollectionItems([season], '2', {
        skipRankRefresh: true,
      });

      expect(fetch).toHaveBeenCalledOnce();
      expect(apply).toHaveBeenCalledOnce();
      expect(apply.mock.calls[0][6]).toBe(collections);
      expect(apply.mock.calls[0][7]).toEqual({
        mode: 'all',
        useLatestSeasonDate: false,
        librarySectionId: '2',
        episodeSeasonKeys: new Map([['e1', 'season-1']]),
        seasonDetails: new Map([['season-1', { showKey: 'show-1' }]]),
      });
    });

    it("resolves each scheduled episode's season, with its show and episode count, in one extra batch", async () => {
      const batch = vi.fn(async (keys: string[]) =>
        keys.includes('e1')
          ? new Map([
              ['e1', { type: 'episode', parentRatingKey: 's1' }],
              ['e2', { type: 'episode', parentRatingKey: 's1' }],
            ])
          : new Map([
              [
                's1',
                { type: 'season', parentRatingKey: 'show-1', leafCount: 8 },
              ],
            ])
      );

      const data = await service.loadSeasonMaintainerrData(
        { getMetadataBatch: batch } as unknown as PlexAPI,
        '2',
        {
          status: 'ok',
          collections: [
            {
              ...collections[0],
              media: [
                ...collections[0].media,
                { mediaServerId: 'e2', addDate: new Date().toISOString() },
              ],
            },
          ] as MaintainerrCollection[],
        }
      );

      expect(batch.mock.calls).toEqual([[['e1', 'e2']], [['s1']]]);
      expect(data.seasonDetails).toEqual(
        new Map([['s1', { showKey: 'show-1', leafCount: 8 }]])
      );
    });

    it('reuses one load for back-to-back batches, and loads again after a failure', async () => {
      const { fetch, apply } = setup([countdown(1, ['target:season'])]);

      await service.applyOverlaysToCollectionItems([season], '2', {
        skipRankRefresh: true,
      });
      await service.applyOverlaysToCollectionItems([season], '2', {
        skipRankRefresh: true,
      });
      expect(fetch).toHaveBeenCalledOnce();
      expect(apply).toHaveBeenCalledTimes(2);
      expect(apply.mock.calls[1][6]).toBe(collections);

      service['maintainerrBatchCache'].clear();
      mocks.settings.maintainerr = { hostname: 'maintainerr', apiKey: 'key' };
      fetch.mockResolvedValue({ status: 'unavailable' });
      try {
        await service.applyOverlaysToCollectionItems([season], '2', {
          skipRankRefresh: true,
        });
        await service.applyOverlaysToCollectionItems([season], '2', {
          skipRankRefresh: true,
        });
      } finally {
        mocks.settings.maintainerr = undefined;
      }
      expect(fetch).toHaveBeenCalledTimes(3);
    });

    it('does not hold a season back when only the season details could not be read', async () => {
      const { apply } = setup([countdown(1, ['target:season'])]);
      mocks.overlaidChildren.mockResolvedValue([tracked('season-1')]);
      // The episode resolves; its season is in no batch and the single lookup errors.
      plex.getMetadataBatch.mockImplementation(async (keys: string[]) =>
        keys.includes('e1')
          ? new Map([['e1', { type: 'episode', parentRatingKey: 'season-9' }]])
          : keys.includes('season-9')
          ? new Map()
          : new Map([['season-1', item]])
      );
      plex.getMetadataSafe.mockResolvedValue({ status: 'error' });

      await service.applyOverlaysToCollectionItems([season], '2', {
        skipRankRefresh: true,
      });

      expect(plex.getMetadataSafe).toHaveBeenCalledWith('season-9');
      expect(apply).toHaveBeenCalledOnce();
      expect(apply.mock.calls[0][7].episodeSeasonKeys).toEqual(
        new Map([['e1', 'season-9']])
      );
    });

    it('renders a held-back item again once Plex no longer shows our overlay', async () => {
      const { fetch, apply } = setup([
        countdown(1, ['target:main', 'target:season']),
      ]);
      fetch.mockResolvedValue({ status: 'unavailable' });
      mocks.overlaidChildren.mockResolvedValue([tracked('season-1')]);
      const tracking = (
        await import('@server/lib/metadata/MetadataTrackingService')
      ).default;
      vi.mocked(tracking.getItemMetadata).mockResolvedValue({
        ourOverlayPosterUrl: 'upload://posters/1',
      } as never);
      mocks.settings.maintainerr = { hostname: 'maintainerr', apiKey: 'key' };
      const show = { ratingKey: 'show-1', target: 'main' as const };

      try {
        // Still ours: both are left alone.
        await service.applyOverlaysToCollectionItems([show, season], '2', {
          skipRankRefresh: true,
        });
        expect(apply).not.toHaveBeenCalled();

        // Posterizarr or the user replaced both posters.
        plex.getCurrentPosterUrl.mockResolvedValue('upload://posters/2');
        await service.applyOverlaysToCollectionItems([show, season], '2', {
          skipRankRefresh: true,
        });
        expect(apply.mock.calls.map((call) => call[1].ratingKey)).toEqual([
          'show-1',
          'season-1',
        ]);

        // A poster lookup that comes back empty is not proof of a replacement.
        apply.mockClear();
        plex.getCurrentPosterUrl.mockResolvedValue(null);
        await service.applyOverlaysToCollectionItems([show, season], '2', {
          skipRankRefresh: true,
        });
        expect(apply).not.toHaveBeenCalled();
      } finally {
        mocks.settings.maintainerr = undefined;
        plex.getCurrentPosterUrl.mockResolvedValue('upload://posters/1');
        vi.mocked(tracking.getItemMetadata).mockResolvedValue(null);
      }
    });

    describe('show posters', () => {
      const show = { ratingKey: 'show-1', target: 'main' as const };
      const trackedShow = async (overlaid: boolean) => {
        const tracking = (
          await import('@server/lib/metadata/MetadataTrackingService')
        ).default;
        vi.mocked(tracking.getItemMetadata).mockResolvedValue(
          (overlaid
            ? { ourOverlayPosterUrl: 'upload://posters/1' }
            : null) as never
        );
      };
      afterEach(() => trackedShow(false));

      it("hands a show the collections and, under 'all', the rollup data", async () => {
        const { fetch, apply } = setup([countdown(1, ['target:main'])]);

        await service.applyOverlaysToCollectionItems([show], '2', {
          skipRankRefresh: true,
        });

        expect(fetch).toHaveBeenCalledOnce();
        expect(apply.mock.calls[0][1].ratingKey).toBe('show-1');
        expect(apply.mock.calls[0][6]).toBe(collections);
        expect(apply.mock.calls[0][7].seasonDetails).toEqual(
          new Map([['season-1', { showKey: 'show-1' }]])
        );
      });

      it("skips the Plex lookups under 'any', where a show needs no rollup", async () => {
        const { apply } = setup([countdown(1, ['target:main'])], false);

        await service.applyOverlaysToCollectionItems([show], '2', {
          skipRankRefresh: true,
        });

        expect(apply.mock.calls[0][6]).toBe(collections);
        expect(apply.mock.calls[0][7].episodeSeasonKeys).toBeUndefined();
        expect(
          plex.getMetadataBatch.mock.calls.some(([keys]) => keys.includes('e1'))
        ).toBe(false);
      });

      it('when a configured Maintainerr is down, keeps a show that has an overlay', async () => {
        const { fetch, apply } = setup([countdown(1, ['target:main'])]);
        fetch.mockResolvedValue({ status: 'unavailable' });
        await trackedShow(true);
        mocks.settings.maintainerr = { hostname: 'maintainerr', apiKey: 'key' };
        const onItemComplete = vi.fn();

        try {
          await service.applyOverlaysToCollectionItems([show], '2', {
            skipRankRefresh: true,
            onItemComplete,
          });
        } finally {
          mocks.settings.maintainerr = undefined;
        }

        expect(apply).not.toHaveBeenCalled();
        expect(onItemComplete).toHaveBeenCalledWith('skipped', show, reason);
      });

      it("holds an overlaid show back on a failed rollup only under 'all'", async () => {
        for (const requireAll of [true, false]) {
          const { apply } = setup([countdown(1, ['target:main'])], requireAll);
          await trackedShow(true);
          plex.getMetadataBatch.mockImplementation(async (keys: string[]) =>
            keys.includes('e1')
              ? new Map()
              : new Map([['show-1', { ratingKey: 'show-1', type: 'show' }]])
          );
          plex.getMetadataSafe.mockResolvedValue({ status: 'error' });

          await service.applyOverlaysToCollectionItems([show], '2', {
            skipRankRefresh: true,
          });

          expect(apply).toHaveBeenCalledTimes(requireAll ? 0 : 1);
          vi.restoreAllMocks();
        }
      });
    });

    describe('episode cards', () => {
      const episode = { ratingKey: 'e1', target: 'episode' as const };
      const episodeItem = {
        ...item,
        ratingKey: 'e1',
        parentRatingKey: 'season-1',
        grandparentRatingKey: 'show-1',
        title: 'Episode 1',
        type: 'episode',
      };
      const setupEpisode = () => {
        const spies = setup([countdown(1, ['target:episode'])]);
        plex.getMetadataBatch.mockResolvedValue(
          new Map<string, unknown>([
            ['e1', episodeItem],
            ['season-1', item],
            ['show-1', { ratingKey: 'show-1', title: 'Show', type: 'show' }],
          ])
        );
        return spies;
      };

      it('hands an episode the Maintainerr collections when an episode template reads the countdown', async () => {
        const { fetch, apply } = setupEpisode();

        await service.applyOverlaysToCollectionItems([episode], '2', {
          skipRankRefresh: true,
        });

        expect(fetch).toHaveBeenCalledOnce();
        expect(apply).toHaveBeenCalledOnce();
        expect(apply.mock.calls[0][1].ratingKey).toBe('e1');
        expect(apply.mock.calls[0][6]).toBe(collections);
        // An episode matches directly: no episode or season lookups in Plex.
        expect(apply.mock.calls[0][7].episodeSeasonKeys).toBeUndefined();
      });

      it('when a configured Maintainerr is down, keeps an episode that has an overlay', async () => {
        const { fetch, apply } = setupEpisode();
        fetch.mockResolvedValue({ status: 'unavailable' });
        mocks.overlaidChildren.mockResolvedValue([
          {
            plexItemRatingKey: 'e1',
            itemType: 'episode',
            ourOverlayPosterUrl: 'upload://posters/1',
          },
        ]);
        mocks.settings.maintainerr = { hostname: 'maintainerr', apiKey: 'key' };
        const onItemComplete = vi.fn();

        try {
          await service.applyOverlaysToCollectionItems([episode], '2', {
            skipRankRefresh: true,
            onItemComplete,
          });
        } finally {
          mocks.settings.maintainerr = undefined;
        }

        expect(apply).not.toHaveBeenCalled();
        expect(onItemComplete).toHaveBeenCalledWith('skipped', episode, reason);
      });
    });

    it("uses the caller's data instead of fetching again", async () => {
      const { fetch, apply } = setup([countdown(1, ['target:season'])]);
      const episodeSeasonKeys = new Map([['e9', 'season-1']]);

      await service.applyOverlaysToCollectionItems([season], '2', {
        skipRankRefresh: true,
        seasonMaintainerr: { collections, episodeSeasonKeys },
      });

      expect(fetch).not.toHaveBeenCalled();
      expect(apply.mock.calls[0][6]).toBe(collections);
      expect(apply.mock.calls[0][7].episodeSeasonKeys).toBe(episodeSeasonKeys);
    });

    it('when a configured Maintainerr is down, keeps a season that has an overlay and renders one that has none', async () => {
      const { fetch, apply } = setup([countdown(1, ['target:season'])]);
      fetch.mockResolvedValue({ status: 'unavailable' });
      mocks.overlaidChildren.mockResolvedValue([
        tracked('season-1'),
        // An episode row is not a season's overlay.
        { plexItemRatingKey: 'season-2', itemType: 'episode' },
      ]);
      plex.getMetadataBatch.mockResolvedValue(
        new Map([
          ['season-1', item],
          ['season-2', { ...item, ratingKey: 'season-2' }],
        ])
      );
      mocks.settings.maintainerr = { hostname: 'maintainerr', apiKey: 'key' };
      const onItemComplete = vi.fn();
      const fresh = { ratingKey: 'season-2', target: 'season' as const };

      try {
        await service.applyOverlaysToCollectionItems([season, fresh], '2', {
          skipRankRefresh: true,
          onItemComplete,
        });
      } finally {
        mocks.settings.maintainerr = undefined;
      }

      expect(onItemComplete).toHaveBeenCalledWith('skipped', season, reason);
      // The season with nothing to lose renders, without a countdown.
      expect(apply).toHaveBeenCalledOnce();
      expect(apply.mock.calls[0][1].ratingKey).toBe('season-2');
      expect(apply.mock.calls[0][6]).toBeUndefined();
    });

    it('still renders seasons when Maintainerr is not configured', async () => {
      const { fetch, apply } = setup([countdown(1, ['target:season'])]);
      fetch.mockResolvedValue({ status: 'unavailable' });

      await service.applyOverlaysToCollectionItems([season], '2', {
        skipRankRefresh: true,
      });

      expect(apply).toHaveBeenCalledOnce();
      expect(apply.mock.calls[0][6]).toBeUndefined();
    });

    describe('when the Plex batch comes back short', () => {
      const twoEpisodes = [
        {
          ...collections[0],
          media: [
            ...collections[0].media,
            { mediaServerId: 'e2', addDate: new Date().toISOString() },
          ],
        },
      ] as MaintainerrCollection[];

      it('keeps a season that has an overlay if the missing episode cannot be looked up', async () => {
        const { fetch, apply } = setup([countdown(1, ['target:season'])]);
        fetch.mockResolvedValue({ status: 'ok', collections: twoEpisodes });
        mocks.overlaidChildren.mockResolvedValue([tracked('season-1')]);
        plex.getMetadataSafe.mockResolvedValue({ status: 'error' });
        const onItemComplete = vi.fn();

        await service.applyOverlaysToCollectionItems([season], '2', {
          skipRankRefresh: true,
          onItemComplete,
        });

        expect(plex.getMetadataSafe).toHaveBeenCalledWith('e2');
        expect(apply).not.toHaveBeenCalled();
        expect(onItemComplete).toHaveBeenCalledWith('skipped', season, reason);
      });

      it('renders with the single lookup when it answers, or without an episode Plex no longer has', async () => {
        const { fetch, apply } = setup([countdown(1, ['target:season'])]);
        fetch.mockResolvedValue({ status: 'ok', collections: twoEpisodes });
        // season-2 is not in the batch either, and Plex no longer has it.
        plex.getMetadataSafe.mockResolvedValue({ status: 'not_found' });
        plex.getMetadataSafe.mockResolvedValueOnce({
          status: 'ok',
          meta: { type: 'episode', parentRatingKey: 'season-2' },
        });

        await service.applyOverlaysToCollectionItems([season], '2', {
          skipRankRefresh: true,
        });
        expect(apply.mock.calls[0][7].episodeSeasonKeys).toEqual(
          new Map([
            ['e1', 'season-1'],
            ['e2', 'season-2'],
          ])
        );

        service['maintainerrBatchCache'].clear();
        plex.getMetadataSafe.mockResolvedValueOnce({ status: 'not_found' });
        await service.applyOverlaysToCollectionItems([season], '2', {
          skipRankRefresh: true,
        });
        expect(apply.mock.calls[1][7].episodeSeasonKeys).toEqual(
          new Map([['e1', 'season-1']])
        );
      });
    });

    it('does not fetch when no season template reads the countdown', async () => {
      // A main-only countdown template no longer reaches season posters.
      const plain = {
        id: 2,
        name: 'Plain',
        getTags: () => ['target:season'],
        getApplicationCondition: () => undefined,
        getTemplateData: () => ({ width: 1000, height: 1500, elements: [] }),
      } as unknown as OverlayTemplate;
      const { fetch, apply } = setup([countdown(1, ['target:main']), plain]);

      await service.applyOverlaysToCollectionItems([season], '2', {
        skipRankRefresh: true,
      });

      expect(fetch).not.toHaveBeenCalled();
      expect(apply.mock.calls[0][2].map((t) => t.id)).toEqual([2]);
      expect(apply.mock.calls[0][6]).toBeUndefined();
    });
  });
});
