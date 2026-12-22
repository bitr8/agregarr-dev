import type { CollectionConfig } from '@server/lib/settings';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { discoverTv } = vi.hoisted(() => ({ discoverTv: vi.fn() }));

vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getDiscoverMovies = vi.fn();
    getDiscoverTv = discoverTv;
  },
}));
vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
vi.mock('@server/entity/CollectionMetadata', () => ({
  CollectionMetadata: class {},
}));
vi.mock('@server/entity/PosterTemplate', () => ({ PosterTemplate: class {} }));
vi.mock('@server/entity/User', () => ({ User: class {} }));
vi.mock('@server/api/imdbRatings', () => ({ default: class {} }));
vi.mock('@server/lib/cache', () => ({
  default: { getCache: vi.fn(() => ({ data: {} })) },
}));
vi.mock('@server/lib/posterStorage', () => ({ generatePoster: vi.fn() }));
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
  getSettings: () => ({
    plex: {
      libraries: [{ key: '5', type: 'show' }],
      collectionConfigs: [],
    },
    save: vi.fn(),
  }),
  getTmdbLanguage: vi.fn(async () => 'en'),
}));

import { TmdbCollectionSync } from './tmdb';

describe('TMDB TV company URL', () => {
  beforeEach(() => {
    discoverTv.mockReset();
    discoverTv.mockResolvedValue({ results: [] });
  });

  it('queries Discover by company, not network', async () => {
    await new TmdbCollectionSync().fetchSourceData({
      id: 'cfg-1',
      name: 'Company',
      type: 'tmdb',
      subtype: 'custom',
      libraryId: '5',
      isActive: true,
      tmdbCustomCollectionUrl: 'https://www.themoviedb.org/company/3268-hbo/tv',
    } as unknown as CollectionConfig);

    const arg = discoverTv.mock.calls[0][0];
    expect(arg).toMatchObject({ company: 3268 });
    expect(arg).not.toHaveProperty('network');
  });

  it('still routes /network/ URLs through with_networks', async () => {
    await new TmdbCollectionSync().fetchSourceData({
      id: 'cfg-2',
      name: 'Network',
      type: 'tmdb',
      subtype: 'custom',
      libraryId: '5',
      isActive: true,
      tmdbCustomCollectionUrl: 'https://www.themoviedb.org/network/213-netflix',
    } as unknown as CollectionConfig);

    const arg = discoverTv.mock.calls[0][0];
    expect(arg).toMatchObject({ network: 213 });
    expect(arg).not.toHaveProperty('company');
  });
});
