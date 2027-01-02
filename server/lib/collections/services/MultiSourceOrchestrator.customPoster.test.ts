import type { MultiSourceCollectionConfig } from '@server/lib/settings';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  lastUpload: null as null | {
    lastPosterInputHash: string;
    lastPosterUploadUrl: string;
  },
  recordPosterApplication: vi.fn(),
  updatePosterLocalPath: vi.fn(),
}));

vi.mock('@server/datasource', () => ({
  getRepository: () => ({ findOne: async () => h.lastUpload }),
}));
vi.mock('@server/lib/placeholders/services/PlaceholderCleanup', () => ({
  handlePlaceholderCleanup: vi.fn(),
}));
vi.mock('@server/entity/CollectionMetadata', () => ({
  CollectionMetadata: class {},
}));
vi.mock('@server/entity/CollectionMissingItems', () => ({
  CollectionMissingItems: class {},
}));
vi.mock('@server/entity/PosterTemplate', () => ({ PosterTemplate: class {} }));
vi.mock('@server/entity/User', () => ({ User: class {} }));
vi.mock('@server/api/imdbRatings', () => ({ default: class {} }));
vi.mock('@server/lib/cache', () => ({ default: { getCache: vi.fn() } }));
vi.mock('@server/lib/posterStorage', () => ({
  generatePoster: async () => '/no/such/generated.jpg',
  getPosterPath: (file: string) => `/config/posters/${file}`,
}));
vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: {
    recordPosterApplication: h.recordPosterApplication,
    updatePosterLocalPath: h.updatePosterLocalPath,
  },
}));
vi.mock('@server/lib/collections/services/ServiceUserManager', () => ({
  serviceUserManager: {},
}));
vi.mock('@server/lib/collections/utils/TemplateEngine', () => ({
  templateEngine: {},
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({ plex: { libraries: [], collectionConfigs: [] } }),
}));

import { MultiSourceOrchestrator } from './MultiSourceOrchestrator';

type Internals = {
  updateCollectionMetadataStandardized: (...a: unknown[]) => Promise<void>;
  generateMultiSourcePoster: (...a: unknown[]) => Promise<void>;
};

const plex = () => {
  let posterUrl = '/library/collections/77/composite/1';
  return {
    addLabelToCollection: vi.fn(),
    updateCollectionTitle: vi.fn(),
    updateCollectionVisibility: vi.fn(),
    getCurrentPosterUrl: vi.fn(async () => posterUrl),
    updateCollectionPoster: vi.fn(async () => {
      posterUrl = '/library/metadata/77/thumb/2';
    }),
  };
};

const sync = async (
  client: ReturnType<typeof plex>,
  config: Partial<MultiSourceCollectionConfig>
) => {
  const o = new MultiSourceOrchestrator() as unknown as Internals;
  const autoPoster = vi
    .spyOn(o, 'generateMultiSourcePoster')
    .mockResolvedValue(undefined);
  await o.updateCollectionMetadataStandardized(
    client,
    '77',
    {
      customLabel: 'agregarrmulti-source5',
      visibilityConfig: {},
      customPoster: config.customPoster,
      libraryKey: '4',
      config: { id: '5', name: 'Valentine Picks', ...config },
    },
    []
  );
  return autoPoster;
};

describe('multi-source custom poster', () => {
  beforeEach(() => {
    h.lastUpload = null;
    h.recordPosterApplication.mockReset();
  });

  it('uploads the custom poster when the auto poster is off', async () => {
    const client = plex();
    await sync(client, { customPoster: 'hearts.png', autoPoster: false });

    expect(client.updateCollectionPoster).toHaveBeenCalledWith(
      '77',
      '/config/posters/hearts.png'
    );
    expect(h.recordPosterApplication).toHaveBeenCalledWith(
      '77',
      'hearts.png',
      '/library/metadata/77/thumb/2',
      expect.objectContaining({ configId: '5', libraryKey: '4' })
    );
  });

  it("picks this library's poster from a per-library mapping", async () => {
    const client = plex();
    await sync(client, {
      customPoster: { '4': 'movies.png', '9': 'shows.png' },
      autoPoster: false,
    });

    expect(client.updateCollectionPoster).toHaveBeenCalledWith(
      '77',
      '/config/posters/movies.png'
    );
  });

  it('skips the upload while Plex still shows the poster it last uploaded', async () => {
    const client = plex();
    h.lastUpload = {
      lastPosterInputHash: 'hearts.png',
      lastPosterUploadUrl: '/library/collections/77/composite/1',
    };
    await sync(client, { customPoster: 'hearts.png', autoPoster: false });

    expect(client.updateCollectionPoster).not.toHaveBeenCalled();
  });

  it('leaves a saved custom poster out while the auto poster is on', async () => {
    const client = plex();
    const autoPoster = await sync(client, {
      customPoster: 'hearts.png',
      autoPoster: true,
    });

    expect(client.updateCollectionPoster).not.toHaveBeenCalled();
    expect(h.recordPosterApplication).not.toHaveBeenCalled();
    expect(autoPoster).toHaveBeenCalled();
  });

  it('leaves the poster alone when none is set', async () => {
    const client = plex();
    await sync(client, { autoPoster: false });

    expect(client.updateCollectionPoster).not.toHaveBeenCalled();
  });

  it('forgets the custom poster file once a generated poster is uploaded', async () => {
    const client = plex();
    const o = new MultiSourceOrchestrator() as unknown as Internals;
    await o.generateMultiSourcePoster(
      { id: '5', name: 'Valentine Picks', sources: [] },
      '77',
      client,
      []
    );

    expect(client.updateCollectionPoster).toHaveBeenCalledWith(
      '77',
      '/no/such/generated.jpg'
    );
    expect(h.updatePosterLocalPath).toHaveBeenCalledWith('77', null);
  });
});
