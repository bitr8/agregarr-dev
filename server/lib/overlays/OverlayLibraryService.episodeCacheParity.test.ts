import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeMediaCacheService as RealCacheService } from './EpisodeMediaCacheService';
import type {
  AggregatedMediaInfo,
  EpisodeMediaInfo,
} from './episodeMediaTypes';

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({ plex: { machineId: 'srv' } }),
}));

vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));

vi.mock(
  '@server/lib/collections/services/PreExistingCollectionConfigService',
  () => ({
    preExistingCollectionConfigService: { getConfigs: () => [] },
  })
);

vi.mock('@server/lib/placeholders/services/PlaceholderContextService', () => ({
  placeholderContextService: {
    isPlaceholderItemAsync: () => Promise.resolve(false),
  },
}));

const state = vi.hoisted(() => ({
  fresh: [] as EpisodeMediaInfo[],
  truncated: false,
  cache: new Map<string, EpisodeMediaInfo>(),
  saves: 0,
}));

vi.mock('./PlexEpisodeMediaScanner', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  PlexEpisodeMediaScanner: class {
    trailerRatingKeys: string[] = [];
    listTruncated = false;
    scanLibraryEpisodes = () => {
      this.listTruncated = state.truncated;
      return Promise.resolve(state.fresh);
    };
  },
}));

vi.mock('./EpisodeMediaCacheService', async (importOriginal) => {
  const actual = await importOriginal<{
    EpisodeMediaCacheService: typeof RealCacheService;
  }>();
  return {
    ...actual,
    EpisodeMediaCacheService: class extends actual.EpisodeMediaCacheService {
      getCachedEpisodes = () =>
        Promise.resolve({ episodes: [...state.cache.values()] });
      saveEpisodes = (_s: string, _l: string, eps: EpisodeMediaInfo[]) => {
        state.saves++;
        for (const ep of eps) state.cache.set(ep.ratingKey, ep);
        return Promise.resolve();
      };
      deleteEpisodes = (_s: string, _l: string, keys: string[]) => {
        for (const k of keys) state.cache.delete(k);
        return Promise.resolve();
      };
      cleanExpired = () => Promise.resolve();
    },
  };
});

import { overlayLibraryService } from './OverlayLibraryService';

type Internals = {
  runEpisodeScan: (
    plexApi: unknown,
    libraryId: string,
    required: Set<string>,
    showPoster: Set<string>
  ) => Promise<void>;
  aggregatedMediaByLibrary: Map<string, Map<string, AggregatedMediaInfo>>;
  aggregatedMediaCacheMemo: Map<string, unknown>;
};
const svc = overlayLibraryService as unknown as Internals;

const row = (
  ratingKey: string,
  over: Partial<EpisodeMediaInfo> = {}
): EpisodeMediaInfo => ({
  ratingKey,
  showRatingKey: 'show-1',
  seasonRatingKey: 'season-1',
  seasonNumber: 1,
  episodeNumber: 1,
  resolution: '1080',
  hdr: false,
  dolbyVision: false,
  hdr10Plus: false,
  videoCodec: 'h264',
  audioCodec: 'aac',
  audioChannels: 2,
  bitDepth: 8,
  mediaHash: `hash-${ratingKey}`,
  hasStreamDetail: false,
  versionCount: 1,
  addedAt: 100,
  ...over,
});

const metadataStatus = vi.hoisted(() => ({
  byKey: {} as Record<string, 'ok' | 'not_found' | 'error'>,
}));

const plexApi = {
  getMetadataBatch: () => Promise.resolve(new Map()),
  getMetadataSafe: (key: string) =>
    Promise.resolve({ status: metadataStatus.byKey[key] ?? 'not_found' }),
};

const BRANCHES = [
  { name: 'all-cached branch', required: new Set<string>(), detail: false },
  { name: 'stream-detail branch', required: new Set(['hdr']), detail: true },
];

const seedCache = (rows: EpisodeMediaInfo[]) => {
  state.cache = new Map(rows.map((r) => [r.ratingKey, r]));
};

const quickAggregation = async () => {
  svc.aggregatedMediaCacheMemo.clear();
  return overlayLibraryService.getAggregatedMediaFromCache('lib');
};

beforeEach(() => {
  state.fresh = [];
  state.truncated = false;
  state.cache = new Map();
  state.saves = 0;
  metadataStatus.byKey = {};
  svc.aggregatedMediaByLibrary.clear();
  svc.aggregatedMediaCacheMemo.clear();
});

describe.each(BRANCHES)('episode cache parity ($name)', (branch) => {
  // In the detail branch A is not yet detail-fetched, which forces that branch.
  const a = row('a', { hasStreamDetail: !branch.detail });
  const b = row('b', { episodeNumber: 2, hasStreamDetail: true });
  const c = row('c', {
    episodeNumber: 3,
    resolution: '4k',
    versionCount: 2,
    hasStreamDetail: true,
  });

  it('removes a deleted episode so quick sync matches the full scan', async () => {
    seedCache([a, b, c]);
    state.fresh = [row('a'), row('b', { episodeNumber: 2 })];

    await svc.runEpisodeScan(plexApi, 'lib', branch.required, new Set());

    const full = svc.aggregatedMediaByLibrary.get('lib');
    expect(full?.get('show-1')?.episodeMultiVersionCount).toBe(0);
    expect(state.cache.has('c')).toBe(false);
    expect(await quickAggregation()).toEqual(full);
  });

  it('keeps the cached row when the Plex listing was truncated', async () => {
    seedCache([a, b, c]);
    state.fresh = [row('a'), row('b', { episodeNumber: 2 })];
    state.truncated = true;

    await svc.runEpisodeScan(plexApi, 'lib', branch.required, new Set());

    expect(state.cache.has('c')).toBe(true);
  });

  it('moves a re-parented episode in both the full and quick aggregation', async () => {
    seedCache([a, b]);
    state.fresh = [
      row('a'),
      row('b', {
        showRatingKey: 'show-2',
        seasonRatingKey: 'season-9',
        seasonNumber: 9,
        episodeNumber: 5,
      }),
    ];

    await svc.runEpisodeScan(plexApi, 'lib', branch.required, new Set());

    const full = svc.aggregatedMediaByLibrary.get('lib');
    expect(full?.has('show-2')).toBe(true);
    expect(full?.has('season-9')).toBe(true);
    expect(state.cache.get('b')).toMatchObject({
      showRatingKey: 'show-2',
      seasonRatingKey: 'season-9',
      seasonNumber: 9,
      episodeNumber: 5,
    });
    expect(await quickAggregation()).toEqual(full);
  });
});

describe.each(BRANCHES)('absent episode confirmation ($name)', (branch) => {
  const a = row('a', { hasStreamDetail: !branch.detail });
  const c = row('c', { episodeNumber: 3, hasStreamDetail: true });

  const run = async (status: 'ok' | 'not_found' | 'error') => {
    seedCache([a, c]);
    state.fresh = [row('a')];
    metadataStatus.byKey = { c: status };
    await svc.runEpisodeScan(plexApi, 'lib', branch.required, new Set());
  };

  it('keeps a row Plex still has', async () => {
    await run('ok');
    expect(state.cache.has('c')).toBe(true);
  });

  it('keeps a row when the Plex check errors', async () => {
    await run('error');
    expect(state.cache.has('c')).toBe(true);
  });

  it('deletes a row Plex reports as not found', async () => {
    await run('not_found');
    expect(state.cache.has('c')).toBe(false);
  });
});

describe('identity when Plex omits parent keys', () => {
  it('keeps the cached identity and does not resave for it', async () => {
    seedCache([row('a'), row('b', { episodeNumber: 2 })]);
    state.fresh = [
      row('a'),
      row('b', { showRatingKey: '', seasonRatingKey: '', episodeNumber: 2 }),
    ];

    await svc.runEpisodeScan(plexApi, 'lib', new Set(), new Set());

    expect(state.saves).toBe(0);
    expect(state.cache.get('b')?.showRatingKey).toBe('show-1');
    expect(
      svc.aggregatedMediaByLibrary.get('lib')?.get('show-1')?.episodeCount
    ).toBe(2);
  });
});

describe('empty Plex listing', () => {
  it('checks and removes nothing', async () => {
    seedCache([row('a')]);
    state.fresh = [];
    const check = vi.spyOn(plexApi, 'getMetadataSafe');

    await svc.runEpisodeScan(plexApi, 'lib', new Set(), new Set());

    expect(check).not.toHaveBeenCalled();
    expect(state.cache.has('a')).toBe(true);
    check.mockRestore();
  });
});
