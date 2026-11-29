import type { CollectionConfig } from '@server/lib/settings';
import { describe, expect, it, vi, type MockInstance } from 'vitest';

const { getTags } = vi.hoisted(() => ({ getTags: vi.fn() }));

vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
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
vi.mock('@server/lib/posterStorage', () => ({ generatePoster: vi.fn() }));
vi.mock('@server/lib/collections/services/ServiceUserManager', () => ({
  serviceUserManager: {},
}));
vi.mock('@server/lib/collections/utils/TemplateEngine', () => ({
  templateEngine: { getDefaultContext: () => ({}) },
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    radarr: [{ id: 1, isDefault: true }],
    sonarr: [{ id: 2, isDefault: true }],
    plex: { collectionConfigs: [], libraries: [] },
  }),
}));

import { RadarrTagCollectionSync } from './radarr';
import { SonarrTagCollectionSync } from './sonarr';

describe('Radarr/Sonarr tag template context', () => {
  it('carries the tag label so {tagLabel} can be replaced', async () => {
    getTags.mockResolvedValue([{ id: 7, label: 'keep-4k' }]);
    const radarrSync = new RadarrTagCollectionSync();
    (
      vi.spyOn(
        radarrSync as never,
        'getRadarrClient'
      ) as unknown as MockInstance
    ).mockReturnValue({
      getTags,
    } as never);
    const radarr = await (
      radarrSync as unknown as {
        createTemplateContext: (
          c: CollectionConfig,
          m: 'movie'
        ) => Promise<{ tagLabel?: string }>;
      }
    ).createTemplateContext({ radarrTagId: 7 } as CollectionConfig, 'movie');
    expect(radarr.tagLabel).toBe('keep-4k');

    const sonarrSync = new SonarrTagCollectionSync();
    (
      vi.spyOn(
        sonarrSync as never,
        'getSonarrClient'
      ) as unknown as MockInstance
    ).mockReturnValue({
      getTags,
    } as never);
    const sonarr = await (
      sonarrSync as unknown as {
        createTemplateContext: (
          c: CollectionConfig,
          m: 'tv'
        ) => Promise<{ tagLabel?: string }>;
      }
    ).createTemplateContext({ sonarrTagId: 7 } as CollectionConfig, 'tv');
    expect(sonarr.tagLabel).toBe('keep-4k');
  });
});
