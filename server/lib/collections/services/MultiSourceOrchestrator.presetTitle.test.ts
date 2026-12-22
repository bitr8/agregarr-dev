import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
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
  getSettings: () => ({ plex: { libraries: [], collectionConfigs: [] } }),
}));

import { MultiSourceOrchestrator } from './MultiSourceOrchestrator';

const title = (type: string, subtype: string) =>
  (
    new MultiSourceOrchestrator() as unknown as {
      getPresetTitleForSource: (s: unknown) => string;
    }
  ).getPresetTitleForSource({ id: 's', type, subtype });

describe('dynamic cycle preset titles', () => {
  it.each([
    ['myanimelist', 'bypopularity', 'Most Popular Anime'],
    ['myanimelist', 'favorite', 'Most Favorited Anime'],
    ['comingsoon', 'tmdb_anticipated', 'Coming Soon'],
    ['tmdb', 'random', 'Random Lists'],
    ['trakt', 'random', 'Random Lists'],
    ['imdb', 'random', 'Random Lists'],
  ])('%s %s -> %s', (type, subtype, expected) => {
    expect(title(type, subtype)).toBe(expected);
  });
});
