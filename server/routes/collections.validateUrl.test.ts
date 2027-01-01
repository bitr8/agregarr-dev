import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { validateExternalUrl } from './collections';

describe('validateExternalUrl', () => {
  it.each([
    ['mdblist', 'https://mdblist.com/lists/123456', true],
    ['mdblist', 'https://mdblist.com/lists/someone/my-list', true],
    ['mdblist', 'https://mdblist.com/lists/', false],
    [
      'mdblist',
      'https://mdblist.com/lists/official/movies/justwatch-streaming-charts?locale=en_US&rank=1&provider=nfx',
      true,
    ],
    ['mdblist', 'https://mdblist.com/lists/official/shows/trending', true],
    ['mdblist', 'https://mdblist.com/lists/someone/movies/my-list', false],
    ['anilist', 'https://anilist.co/user/bob/animelist/Favs', true],
    ['anilist', 'https://anilist.co/search/anime/this-season', true],
    ['anilist', 'https://anilist.co/animelist/Favs', false],
    ['anilist', 'https://anilist.co/list/Favs', false],
    ['anilist', 'https://anilist.co/anime/1535', false],
  ])('%s %s -> %s', (type, url, valid) => {
    expect(validateExternalUrl(url, type).isValid).toBe(valid);
  });
});
