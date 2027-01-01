import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    plex: { collectionConfigs: [], libraries: [] },
    overlays: {},
    maintainerr: { hostname: 'maintainerr', port: 6246, apiKey: 'key' },
  }),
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
const mockGetLibraryItemsByType = vi.fn();
const mockGetLibraryContents = vi.fn();
vi.mock('@server/api/plexapi', () => ({
  default: class {
    getMetadataBatch = mockGetMetadataBatch;
    getMetadataSafe = () => Promise.resolve({ status: 'not_found' });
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

vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: { getItemMetadata: () => Promise.resolve(undefined) },
}));

vi.mock('@server/lib/placeholders/services/PlaceholderContextService', () => ({
  placeholderContextService: {
    isPlaceholderItem: () => false,
    isPlaceholderItemAsync: () => Promise.resolve(false),
  },
}));

import type { LayerOverride } from './layerOverrides';
import { overlayLibraryService } from './OverlayLibraryService';

type Item = { ratingKey: string; target?: string };
type Internals = {
  requiredContextFieldsByLibrary: Map<string, Set<string>>;
  applyOverlaysToCollectionItems: (
    items: Item[],
    libraryId: string,
    options?: {
      fetchMaintainerr?: () => Promise<unknown>;
      onItemComplete?: (outcome: string, item: Item) => void;
    }
  ) => Promise<void>;
  applyOverlaysToItem: (...args: unknown[]) => Promise<{ skipped: boolean }>;
  buildCollectionMembershipMap: () => Promise<Map<string, string[]>>;
  cleanupDepartedSeasonOverlays: (...args: unknown[]) => Promise<void>;
  fetchSeasonImdbRatings: (...args: unknown[]) => Promise<Map<string, number>>;
  runEpisodeScan: (...args: unknown[]) => Promise<void>;
  processLibraryOverlays: (
    libraryId: string,
    config: unknown,
    checkCancelled?: () => boolean,
    fetchMaintainerr?: () => Promise<unknown>
  ) => Promise<void>;
};
const svc = overlayLibraryService as unknown as Internals;

const NOW = new Date('2026-12-24T00:00:00.000Z');
const item = (ratingKey: string, type: string, extra: object = {}) => ({
  ratingKey,
  type,
  title: type,
  guid: `plex://${type}/1`,
  librarySectionID: 'lib',
  index: 1,
  Media: [],
  ...extra,
});
const show = item('10', 'show', { childCount: 1, leafCount: 1 });
const season = item('20', 'season', { parentRatingKey: '10', leafCount: 1 });
const episode = item('30', 'episode', {
  parentRatingKey: '20',
  grandparentRatingKey: '10',
  parentIndex: 1,
});
const ITEMS = [
  { ratingKey: '10', target: 'main' },
  { ratingKey: '20', target: 'season' },
  { ratingKey: '30', target: 'episode' },
];

const layer = (id: number, field: string, ...tags: string[]) => ({
  id,
  name: `Layer ${id}`,
  getTags: () => tags,
  getTemplateData: () => ({
    elements: [
      {
        type: 'variable',
        properties: { segments: [{ type: 'variable', field }] },
      },
    ],
  }),
  getApplicationCondition: (): unknown => null,
});

/** The layer, drawn only on items that have the field. */
const onlyWith = (field: string, base: ReturnType<typeof layer>) => ({
  ...base,
  getApplicationCondition: (): unknown => ({
    sections: [{ rules: [{ field, operator: 'exists', value: true }] }],
  }),
});

const maintainerr = (seasonKeys: string[]) => () =>
  Promise.resolve({
    status: 'ok',
    collections: [
      {
        id: 1,
        type: 'season',
        isActive: true,
        arrAction: 0,
        deleteAfterDays: 7,
        media: seasonKeys.map((mediaServerId) => ({
          mediaServerId,
          addDate: NOW.toISOString(),
        })),
      },
    ],
  });

let config: Record<string, unknown>;
const setUp = (
  layers: ReturnType<typeof layer>[],
  layerOverrides?: LayerOverride[],
  extra: object = {}
) => {
  config = {
    libraryId: 'lib',
    libraryName: 'Shows',
    mediaType: 'show',
    enabledOverlays: layers.map(({ id }) => ({
      templateId: id,
      enabled: true,
      layerOrder: id,
    })),
    fullSyncTargets: ['main', 'season', 'episode'],
    layerOverrides,
    ...extra,
  };
  mockFindOne.mockResolvedValue(config);
  mockFindByIds.mockResolvedValue(layers);
};

/** The layers handed to the renderer, by rating key. */
let drawn: Record<string, number[]>;
const fullSync = (
  seasonKeys: string[] = [],
  fetchMaintainerr: () => Promise<unknown> = maintainerr(seasonKeys)
) => svc.processLibraryOverlays('lib', config, undefined, fetchMaintainerr);
let cleanup: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  drawn = {};
  const meta = new Map([show, season, episode].map((m) => [m.ratingKey, m]));
  mockGetMetadataBatch.mockImplementation((keys: string[]) =>
    Promise.resolve(new Map(keys.map((key) => [key, meta.get(key)])))
  );
  mockGetLibraryContents.mockResolvedValue({ items: [show], totalSize: 1 });
  mockGetLibraryItemsByType.mockImplementation((_lib: string, type: number) =>
    Promise.resolve([type === 3 ? season : episode])
  );
  vi.spyOn(svc, 'applyOverlaysToItem').mockImplementation(
    (_plex, target, templates) => {
      drawn[(target as Item).ratingKey] = (templates as { id: number }[]).map(
        (t) => t.id
      );
      return Promise.resolve({ skipped: false });
    }
  );
  cleanup = vi.spyOn(svc, 'cleanupDepartedSeasonOverlays').mockResolvedValue();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('layer overrides decide which targets a layer draws on', () => {
  const layers = [
    layer(1, 'title', 'target:main', 'target:season'),
    layer(2, 'title', 'target:episode'),
  ];
  const cases: [string, LayerOverride[] | undefined, typeof drawn][] = [
    ['none', undefined, { '10': [1], '20': [1], '30': [2] }],
    [
      'Off for one target',
      [{ templateId: 1, targets: { season: 'off' } }],
      { '10': [1], '30': [2] },
    ],
    [
      'On for targets the template lacks',
      [
        { templateId: 1, targets: { episode: 'on' } },
        { templateId: 2, targets: { main: 'on', season: 'on' } },
      ],
      { '10': [1, 2], '20': [1, 2], '30': [1, 2] },
    ],
  ];

  it.each(cases)('in a full sync: %s', async (_name, overrides, expected) => {
    setUp(layers, overrides);
    await fullSync();
    expect(drawn).toEqual(expected);
  });

  it.each(cases)('per item: %s', async (_name, overrides, expected) => {
    setUp(layers, overrides);
    await svc.applyOverlaysToCollectionItems(ITEMS, 'lib');
    expect(drawn).toEqual(expected);
  });

  it('On is enough to sync a target no template has', async () => {
    setUp(
      [layers[0]],
      [{ templateId: 1, targets: { season: 'off', episode: 'on' } }]
    );
    await fullSync();
    expect(drawn).toEqual({ '10': [1], '30': [1] });
  });

  it('a layer with nowhere left to draw adds no lookups to a full sync', async () => {
    const fields = async (overrides?: LayerOverride[]) => {
      setUp([layers[0], layer(3, 'imdbRating', 'target:main')], overrides);
      await fullSync();
      return svc.requiredContextFieldsByLibrary.get('lib')?.has('imdbRating');
    };

    expect(await fields()).toBe(true);
    expect(await fields([{ templateId: 3, targets: { main: 'off' } }])).toBe(
      false
    );
    // Still read where it draws
    expect(
      await fields([{ templateId: 3, targets: { main: 'off', season: 'on' } }])
    ).toBe(true);
  });

  it('a layer that is Off everywhere triggers no collection lookups', async () => {
    const lookups = vi
      .spyOn(svc, 'buildCollectionMembershipMap')
      .mockResolvedValue(new Map());
    const withCollection = [...layers, layer(3, 'collection', 'target:main')];

    setUp(withCollection);
    await svc.applyOverlaysToCollectionItems(ITEMS, 'lib');
    expect(lookups).toHaveBeenCalledTimes(1);

    setUp(withCollection, [{ templateId: 3, targets: { main: 'off' } }]);
    await svc.applyOverlaysToCollectionItems(ITEMS, 'lib');
    await fullSync();
    expect(lookups).toHaveBeenCalledTimes(1);
  });

  it('a layer that is Off for seasons triggers no season lookups', async () => {
    const ratings = vi
      .spyOn(svc, 'fetchSeasonImdbRatings')
      .mockResolvedValue(new Map());
    const imdb = [layer(1, 'imdbRating', 'target:season'), layers[1]];
    const seasonItem = [ITEMS[1]];

    setUp(imdb);
    await svc.applyOverlaysToCollectionItems(seasonItem, 'lib');
    expect(ratings).toHaveBeenCalledTimes(1);

    setUp(imdb, [{ templateId: 1, targets: { season: 'off' } }]);
    await svc.applyOverlaysToCollectionItems(seasonItem, 'lib');
    expect(ratings).toHaveBeenCalledTimes(1);

    await fullSync();
    expect(mockGetLibraryItemsByType).not.toHaveBeenCalledWith('lib', 3);
  });
});

describe('the season subpass', () => {
  const countdown = layer(1, 'daysUntilAction', 'target:main');
  const badge = layer(2, 'title', 'target:season');
  const toggleOn = { enableMaintainerrSeasonOverlays: true };
  const mainOnly = { ...toggleOn, fullSyncTargets: ['main'] };
  const OFF: LayerOverride[] = [{ templateId: 1, targets: { season: 'off' } }];
  const SHOW_OFF: LayerOverride[] = [
    { templateId: 1, targets: { main: 'off' } },
  ];

  it('draws a countdown layer by default, whatever its targets', async () => {
    setUp([countdown], [], mainOnly);
    await fullSync(['20']);

    expect(drawn['20']).toEqual([1]);
    expect(cleanup.mock.calls[0][2]).toEqual(new Set(['20']));
  });

  it('stops at an explicit Off, and restores the seasons it drew', async () => {
    setUp([countdown], OFF, mainOnly);
    await fullSync(['20']);

    expect(drawn).toEqual({ '10': [1] });
    expect(cleanup.mock.calls[0][2]).toEqual(new Set());
  });

  it('still draws by default when the show poster is Off', async () => {
    setUp([countdown], [{ templateId: 1, targets: { main: 'off' } }], mainOnly);
    await fullSync(['20']);

    expect(drawn).toEqual({ '20': [1] });
    expect(cleanup.mock.calls[0][2]).toEqual(new Set(['20']));
  });

  it('still draws beside a season layer outside the sync scope', async () => {
    setUp(
      [countdown, badge],
      [{ templateId: 1, targets: { main: 'off' } }],
      mainOnly
    );
    await fullSync(['20']);

    expect(drawn).toEqual({ '20': [1] });
  });

  it('draws only the countdown that is not Off', async () => {
    setUp(
      [countdown, layer(3, 'daysUntilAction', 'target:main')],
      OFF,
      mainOnly
    );
    await fullSync(['20']);

    expect(drawn['20']).toEqual([3]);
    expect(cleanup.mock.calls[0][2]).toEqual(new Set(['20']));
  });

  it('draws a layer that is On for seasons with the countdown', async () => {
    setUp(
      [countdown, layer(2, 'title', 'target:main')],
      [{ templateId: 2, targets: { season: 'on' } }],
      toggleOn
    );
    await fullSync(['20']);

    expect(drawn['20']).toEqual([1, 2]);
  });

  it.each(['unavailable', 'unreachable'])(
    'restores seasons left without a layer when Maintainerr is %s',
    async (status) => {
      setUp(
        [countdown, badge],
        [...OFF, { templateId: 2, targets: { season: 'off' } }],
        toggleOn
      );
      const fetchMaintainerr = vi.fn().mockResolvedValue({ status });
      await fullSync([], fetchMaintainerr);

      expect(cleanup.mock.calls[0][2]).toEqual(new Set());
      // Still asked for the show poster's countdown only
      expect(fetchMaintainerr).toHaveBeenCalledTimes(1);

      setUp([badge], [{ templateId: 2, targets: { season: 'off' } }], toggleOn);
      await fullSync([], fetchMaintainerr);
      expect(fetchMaintainerr).toHaveBeenCalledTimes(1);
    }
  );

  it('keeps the other season layers when the countdown is Off', async () => {
    setUp([countdown, badge], OFF, toggleOn);
    await fullSync(['20']);

    expect(drawn['20']).toEqual([2]);
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('leaves out a badge that is Off, keeping the countdown', async () => {
    setUp(
      [countdown, badge],
      [{ templateId: 2, targets: { season: 'off' } }],
      toggleOn
    );
    await fullSync(['20']);

    expect(drawn['20']).toEqual([1]);
  });

  it.each<[string, string, LayerOverride[], boolean]>([
    ['a show layer Off for shows', 'target:main', SHOW_OFF, true],
    [
      'one Off for seasons too',
      'target:main',
      [{ templateId: 1, targets: { main: 'off', season: 'off' } }],
      false,
    ],
    ['an episode layer without overrides', 'target:episode', [], false],
  ])(
    'the episode scan fetches the stream details of a countdown: %s',
    async (_name, tag, overrides, expected) => {
      const scan = vi.spyOn(svc, 'runEpisodeScan').mockResolvedValue();
      setUp(
        [
          onlyWith('hdr10Plus', layer(1, 'daysUntilAction', tag)),
          layer(3, 'title', 'target:main'),
        ],
        overrides,
        { ...mainOnly, enableEpisodeScanning: true }
      );
      await fullSync(['20']);
      expect((scan.mock.calls[0][3] as Set<string>).has('hdr10Plus')).toBe(
        expected
      );
    }
  );

  it('an outage only holds back seasons whose countdown it draws', async () => {
    const outcomes: string[] = [];
    const apply = () =>
      svc.applyOverlaysToCollectionItems([ITEMS[1]], 'lib', {
        fetchMaintainerr: () => Promise.resolve({ status: 'unreachable' }),
        onItemComplete: (outcome) => outcomes.push(outcome),
      });

    setUp([countdown, badge], [], toggleOn);
    await apply();
    setUp([countdown, badge], OFF, toggleOn);
    await apply();
    setUp([countdown, badge], SHOW_OFF, toggleOn);
    await apply();

    expect(outcomes).toEqual(['skipped', 'success', 'skipped']);
  });
});

describe('turning the last layer Off', () => {
  const main = layer(1, 'title', 'target:main');
  const seasonal = layer(2, 'title', 'target:season');
  const OFF: LayerOverride[] = [{ templateId: 2, targets: { season: 'off' } }];

  it.each([
    ['with a show layer left', [main, seasonal]],
    ['with nothing left at all', [seasonal]],
  ])('restores the season posters, %s', async (_name, layers) => {
    setUp(layers);
    await fullSync();
    expect(cleanup).not.toHaveBeenCalled();

    setUp(layers, OFF);
    await fullSync();
    expect(cleanup.mock.calls[0][2]).toEqual(new Set());
  });

  it('keeps season posters when Plex merely lists nothing', async () => {
    mockGetLibraryContents.mockResolvedValue({ items: [], totalSize: 0 });
    setUp([main, seasonal], OFF);
    await fullSync();
    expect(cleanup).not.toHaveBeenCalled();
  });
});

describe('season posters only quick sync draws', () => {
  const seasonal = layer(1, 'title', 'target:season');
  const quickOnly = {
    fullSyncTargets: ['main'],
    quickSyncTargets: ['main', 'season'],
  };
  const rows: [string, LayerOverride[]][] = [
    ['no overrides', []],
    ['the layer On', [{ templateId: 1, targets: { season: 'on' } }]],
    ['it Off elsewhere', [{ templateId: 1, targets: { main: 'off' } }]],
    ['another Off', [{ templateId: 9, targets: { season: 'off' } }]],
  ];

  it.each(rows)('survive a full sync with %s', async (_name, overrides) => {
    setUp([seasonal], overrides, quickOnly);
    await fullSync();
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('no overrides: a library that lists nothing is left alone', async () => {
    setUp([layer(1, 'title', 'target:episode')], [], quickOnly);
    await fullSync();
    expect(cleanup).not.toHaveBeenCalled();
  });

  const toggleOn = { ...quickOnly, enableMaintainerrSeasonOverlays: true };
  const countdown = layer(2, 'daysUntilAction', 'target:season');
  const main = layer(3, 'title', 'target:main');
  const OFF = { season: 'off' } as const;

  it.each<[string, LayerOverride[], typeof drawn]>([
    ['no overrides', [], {}],
    [
      'an override',
      [{ templateId: 1, targets: { main: 'off' } }],
      { '20': [2] },
    ],
    [
      'one on a disabled layer',
      [{ templateId: 9, targets: OFF }],
      { '20': [2] },
    ],
  ])(
    'survive a countdown pass with nothing else to sync, %s',
    async (_name, overrides, expected) => {
      setUp([seasonal, countdown], overrides, toggleOn);
      await fullSync(['20']);
      expect(drawn).toEqual(expected);
      expect(cleanup).not.toHaveBeenCalled();
    }
  );

  it('survive an override with the season countdown toggle off', async () => {
    setUp(
      [seasonal, countdown],
      [{ templateId: 1, targets: { main: 'off' } }],
      quickOnly
    );
    await fullSync(['20']);
    expect(drawn).toEqual({});
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('do not exist without season in Quick scope, so departed seasons are restored', async () => {
    setUp([seasonal, countdown], [{ templateId: 9, targets: OFF }], {
      ...toggleOn,
      quickSyncTargets: ['main'],
    });
    await fullSync(['20']);
    expect(drawn).toEqual({ '20': [2] });
    expect(cleanup.mock.calls[0][2]).toEqual(new Set(['20']));

    await fullSync([]);
    expect(cleanup.mock.calls[1][2]).toEqual(new Set());
  });

  describe.each<[string, LayerOverride[]]>([
    ['no overrides', []],
    ['the show layer Off for seasons', [{ templateId: 3, targets: OFF }]],
  ])('beside a show layer, %s', (_name, overrides) => {
    beforeEach(() => setUp([seasonal, main], overrides, toggleOn));

    it.each(['unavailable', 'unreachable'])(
      'survive while Maintainerr is %s',
      async (status) => {
        await fullSync([], () => Promise.resolve({ status }));
        expect(cleanup).not.toHaveBeenCalled();
      }
    );

    it('are cleaned up only where nothing is leaving', async () => {
      await fullSync(['20']);
      expect(cleanup.mock.calls[0][2]).toEqual(new Set(['20']));
    });
  });

  it('survive an outage with the countdown Off, which then leaves its seasons', async () => {
    setUp(
      [seasonal, countdown, main],
      [{ templateId: 2, targets: OFF }],
      toggleOn
    );
    await fullSync([], () => Promise.resolve({ status: 'unreachable' }));
    expect(cleanup).not.toHaveBeenCalled();

    await fullSync(['20']);
    expect(drawn['20']).toBeUndefined();
    expect(cleanup.mock.calls[0][2]).toEqual(new Set());
  });

  it('survive a layer that shows the countdown but draws without one', async () => {
    const overrides: LayerOverride[] = [
      { templateId: 2, targets: { main: 'off', season: 'on' } },
    ];
    setUp([countdown], overrides, toggleOn);
    await fullSync(['20']);
    expect(cleanup).not.toHaveBeenCalled();

    // Nothing but the pass draws this one, so the pass cleans up after itself
    setUp([onlyWith('daysUntilAction', countdown)], overrides, toggleOn);
    await fullSync(['20']);
    expect(cleanup.mock.calls[0][2]).toEqual(new Set(['20']));
  });

  const leaving = { field: 'daysUntilAction', operator: 'lte', value: 7 };
  const other = { field: 'title', operator: 'eq', value: 'Other' };
  it.each<[string, object[], boolean]>([
    [
      'hides while leaving',
      [{ rules: [{ ...leaving, operator: 'exists', value: false }] }],
      true,
    ],
    [
      'hides on the last day',
      [{ rules: [{ ...leaving, operator: 'neq', value: 0 }] }],
      true,
    ],
    [
      'needs one or another rule',
      [{ rules: [leaving, { ...other, ruleOperator: 'or' }] }],
      true,
    ],
    [
      'needs one or another section',
      [{ rules: [leaving] }, { sectionOperator: 'or', rules: [other] }],
      true,
    ],
    [
      'needs one and another rule',
      [{ rules: [other, { ...leaving, ruleOperator: 'and' }] }],
      false,
    ],
    [
      'needs one and another section',
      [{ rules: [other] }, { sectionOperator: 'and', rules: [leaving] }],
      false,
    ],
  ])(
    'survive if the badge can draw without a countdown: %s',
    async (_name, sections, survives) => {
      const badge = {
        ...seasonal,
        getApplicationCondition: (): unknown => ({ sections }),
      };
      setUp([badge], [], toggleOn);
      await fullSync();
      expect(cleanup).not.toHaveBeenCalled();

      setUp([badge], [{ templateId: 9, targets: OFF }], toggleOn);
      await fullSync();
      expect(cleanup).toHaveBeenCalledTimes(survives ? 0 : 1);
    }
  );

  it('survive a Maintainerr outage with an Off on a disabled layer', async () => {
    setUp(
      [seasonal, layer(2, 'title', 'target:main')],
      [{ templateId: 9, targets: { season: 'off' } }],
      { ...quickOnly, enableMaintainerrSeasonOverlays: true }
    );
    await fullSync([], () => Promise.resolve({ status: 'unreachable' }));
    expect(cleanup).not.toHaveBeenCalled();
  });
});
