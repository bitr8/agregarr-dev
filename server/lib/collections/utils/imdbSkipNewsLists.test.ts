import { buildMultiSourceSyncConfig } from '@server/lib/collections/services/CollectionSyncService';
import { MultiSourceOrchestrator } from '@server/lib/collections/services/MultiSourceOrchestrator';
import { ImdbCollectionSync } from '@server/lib/collections/sources/imdb';
import { ImdbAxiosClient } from '@server/lib/collections/utils/ImdbAxiosClient';
import {
  NEWS_LIST_TITLE,
  RandomListManager,
} from '@server/lib/collections/utils/RandomListManager';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import express from 'express';
import * as OpenApiValidator from 'express-openapi-validator';
import type { AddressInfo } from 'net';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@server/logger', () => ({
  default: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Titles from IMDb's editors' lists page and user reports
const NEWS = [
  "What's New on Prime Video in January 2027",
  "What's New on Netflix in December 2026",
  'January TV and Streaming Calendar',
  'October 2026 TV and Streaming Calendar',
  'New and Upcoming Book-to-Screen Adaptations',
  'New and Upcoming Horror Movies and Series',
  '2027 Sundance Film Festival Guide',
  'Crunchyroll Winter 2027 Anime Lineup!',
  'TV Tracker: Renewed and Canceled Shows',
  'Everything Coming to Netflix in March 2021',
  'Everything Coming to HBO Max in June 2021',
  'Everything Coming to Amazon Prime Video in May',
  'Everything Coming to Disney+ in May',
  'Everything New on Netflix in May',
  'New & Upcoming Horror Movies',
  'TV Premiere Calendar',
  'September 2026 TV and Streaming Guide',
  'Cannes Film Festival 2026 Film Guide',
  'New Horror Coming to Streaming in July 2026',
  '  The Most Anticipated Movies of 2026',
  'The Most Anticipated Movies and Series for May 2026',
  'Most Anticipated Indian Movies: July-December 2026',
  'Weekly Watchlist: The Most Watchlisted Movies and Shows on IMDb (Week of 6/1/2026)',
];
const EVERGREEN = [
  'Marvel Cinematic Universe films ranked by IMDb rating',
  'The Billion-Dollar Movie Club: 67 Movies to Reach $1 Billion Worldwide',
  'Theatrical Releases You Can Stream or Rent at Home',
  '15 Spicy Series + Movies Streaming Now',
  '50+ New Holiday Romance Movies to Stream at Home in 2026',
  '35 New Holiday Romance Movies to Stream at Home in 2025',
  '30+ Movies to Watch Over the Holidays',
  'What to Watch While Playing GTA VI',
  'Halloween Horrors to Stream Tonight',
  'Nostalgia Night: Family Movie Picks',
  'How to Watch the Complete Marvel Cinematic Universe Timeline in Chronological Order',
  'Marvel Cinematic Universe TV Shows, Ranked',
  "IMDb's Top 50 anime series ranked by fans",
  'Best Films About Coming to Disney World',
  'Top 10 Most Popular Indian Movies of 2025',
  "IMDb's Asian Pacific American Heritage Month Watchlist",
  'The Big List of Summer Movies 2026',
];

const manager = RandomListManager as unknown as {
  imdbListNames: Map<string, string>;
  discoveryCache: Map<string, { urls: string[] }>;
  syncRunSelectedUrls: Set<string>;
  FALLBACK_LISTS: { imdb: string[] };
  readConfig(): unknown;
  validateUrlForMediaType(url: string): Promise<boolean>;
  getLastRandomUrl(): Promise<string | undefined>;
  persistLastRandomUrl(): Promise<void>;
};

const listUrl = (i: number) => `https://www.imdb.com/list/ls7${i}/`;
const listsPage = (names: string[]) =>
  `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        mainColumnData: {
          userListSearch: {
            edges: names.map((name, i) => ({
              node: {
                id: `ls7${i}`,
                name: { originalText: name },
                listType: { id: 'TITLES' },
                items: { total: 50 },
              },
            })),
          },
        },
      },
    },
  })}</script>`;

const serve = (html: string) => {
  const get = vi.fn(async (url: string) => {
    void url;
    return { status: 200, data: html };
  });
  vi.spyOn(ImdbAxiosClient, 'getInstance').mockResolvedValue({ get } as never);
  return get;
};

const userConfig = (enabled: boolean, urls: string[] = []) =>
  vi
    .spyOn(manager, 'readConfig')
    .mockReturnValue({ enabled, urls, excludes: [] });

// every list passes validation, so anything offered can be picked
const validateAll = () =>
  vi.spyOn(manager, 'validateUrlForMediaType').mockResolvedValue(true);

const pick = (
  skip: boolean | undefined,
  mediaType: 'movie' | 'tv' = 'movie'
) => {
  RandomListManager.beginSyncRun();
  return RandomListManager.getRandomUrl(
    'imdb',
    20,
    mediaType,
    undefined,
    undefined,
    skip
  );
};

const offered = async (
  skip: boolean | undefined,
  mediaType: 'movie' | 'tv' = 'movie'
) => {
  const validate = validateAll().mockResolvedValue(false);
  validate.mockClear();
  RandomListManager.beginSyncRun();
  await RandomListManager.getRandomUrl(
    'imdb',
    20,
    mediaType,
    undefined,
    undefined,
    skip
  );
  return validate.mock.calls.map(([url]) => url);
};

// small enough that the picker checks every list instead of sampling
const POOL = [...NEWS.slice(0, 10), ...EVERGREEN.slice(0, 10)];
const newsUrls = POOL.slice(0, 10).map((_, i) => listUrl(i));
const goodUrls = POOL.slice(10).map((_, i) => listUrl(10 + i));

beforeEach(() => {
  manager.imdbListNames.clear();
  manager.discoveryCache.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('news-style list titles', () => {
  it.each(NEWS)('matches %s', (title) => {
    expect(NEWS_LIST_TITLE.test(title)).toBe(true);
  });

  it.each(EVERGREEN)('keeps %s', (title) => {
    expect(NEWS_LIST_TITLE.test(title)).toBe(false);
  });
});

describe('skipping news-style lists', () => {
  it('never offers one, and offers every other list', async () => {
    serve(listsPage(POOL));
    userConfig(false);

    const checked = await offered(true);

    expect(checked).toEqual(expect.arrayContaining(goodUrls));
    expect(checked.filter((url) => newsUrls.includes(url))).toEqual([]);
  });

  it.each([false, undefined])(
    'offers the whole pool and logs no more when %s',
    async (skip) => {
      serve(listsPage(POOL));
      userConfig(false);

      const checked = await offered(skip);

      expect(checked).toEqual(
        expect.arrayContaining([...newsUrls, ...goodUrls])
      );
      expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(
        'news-style'
      );
      expect(logger.warn).toHaveBeenCalledTimes(1);
    }
  );

  it('leaves the shared pool alone for the next collection', async () => {
    const get = serve(listsPage(POOL));
    userConfig(false);

    await offered(true);
    const requests = get.mock.calls.length;

    expect(await offered(false)).toEqual(expect.arrayContaining(newsUrls));
    expect(get).toHaveBeenCalledTimes(requests);
    expect(manager.discoveryCache.get('imdb-movie')?.urls).toHaveLength(
      POOL.length
    );
  });

  it('does not reuse a news list from last time or another collection', async () => {
    serve(listsPage([NEWS[0], EVERGREEN[0]]));
    userConfig(false);
    vi.spyOn(manager, 'getLastRandomUrl').mockResolvedValue(listUrl(0));
    vi.spyOn(manager, 'persistLastRandomUrl').mockResolvedValue();
    vi.spyOn(manager, 'validateUrlForMediaType').mockResolvedValue(false);
    RandomListManager.beginSyncRun();
    manager.syncRunSelectedUrls.add(listUrl(0));

    expect(
      await RandomListManager.getRandomUrl(
        'imdb',
        20,
        'movie',
        undefined,
        'config',
        true
      )
    ).toBeNull();
  });

  it('falls back to the built-in movie lists when all are news', async () => {
    serve(listsPage(NEWS));
    userConfig(false);
    validateAll();

    expect(manager.FALLBACK_LISTS.imdb).toContain(await pick(true));
    expect(logger.warn).toHaveBeenCalledWith(
      'Every discovered IMDb list is news-style, using the built-in lists',
      expect.anything()
    );
  });

  it('picks nothing and says why when all TV lists are news', async () => {
    serve(listsPage(['January TV and Streaming Calendar']));
    userConfig(false);
    validateAll();

    expect(await pick(true, 'tv')).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      'Every discovered IMDb list is news-style, so there is none to pick',
      expect.anything()
    );
  });

  it('keeps lists and says so when titles are unknown', async () => {
    serve(`<a href="/list/ls70/?ref_=x">${NEWS[0]}</a>`);
    userConfig(false);

    expect(await offered(true)).toContain(listUrl(0));
    expect(logger.warn).toHaveBeenCalledWith(
      'IMDb list titles are unknown, so news-style lists cannot be skipped',
      expect.anything()
    );
  });

  it('keeps a news list the user put in imdb.txt', async () => {
    serve(listsPage(NEWS));
    userConfig(false);
    await offered(false);
    userConfig(true, [listUrl(0)]);
    validateAll();

    expect(await pick(true)).toBe(listUrl(0));
  });
});

describe('IMDb random sync', () => {
  it.each([true, undefined])(
    'passes the collection option (%s) to the picker',
    async (imdbSkipNewsLists) => {
      const get = vi
        .spyOn(RandomListManager, 'getRandomUrlWithTitle')
        .mockResolvedValue(null);

      getSettings().plex.libraries = [{ key: '1', type: 'movie' }] as never;

      await expect(
        new ImdbCollectionSync().fetchSourceData({
          id: '1',
          name: 'Random',
          type: 'imdb',
          subtype: 'random',
          libraryId: '1',
          imdbSkipNewsLists,
        } as never)
      ).rejects.toBeTruthy();
      expect(get.mock.calls[0][5]).toBe(imdbSkipNewsLists);
    }
  );
});

describe('preview source cache', () => {
  const key = (imdbSkipNewsLists?: boolean) =>
    (
      new ImdbCollectionSync() as unknown as {
        generateCacheKey(config: unknown): string;
      }
    ).generateCacheKey({
      type: 'imdb',
      subtype: 'random',
      libraryId: '1',
      imdbSkipNewsLists,
    });

  it('separates the option, and keeps the old key when off', () => {
    expect(key(true)).not.toBe(key(false));
    expect(key(false)).toBe(key(undefined));
    expect(key(false)).toBe('imdb:imdb:random:1');
  });
});

describe('multi-source sync', () => {
  it('passes the collection option to its IMDb source', () => {
    const orchestrator = MultiSourceOrchestrator.prototype as unknown as {
      createTempConfig(
        source: unknown,
        parent: unknown
      ): { imdbSkipNewsLists?: boolean };
    };
    getSettings().plex.libraries = [{ key: '1', type: 'movie' }] as never;
    const source = { id: 's1', type: 'imdb', subtype: 'random', priority: 1 };
    const parent = buildMultiSourceSyncConfig({
      id: '1',
      libraryId: '1',
      sources: [source],
      imdbSkipNewsLists: true,
    } as never);

    expect(
      orchestrator.createTempConfig(source, parent).imdbSkipNewsLists
    ).toBe(true);
  });
});

describe('settings update request', () => {
  it('does not turn the option off when the field is left out', async () => {
    const app = express();
    app.use(express.json());
    app.use(
      OpenApiValidator.middleware({
        apiSpec: path.join(process.cwd(), 'agregarr-api.yml'),
        validateRequests: true,
        validateSecurity: false,
      })
    );
    let received: unknown;
    app.put('/api/v1/collections/:id/settings', (req, res) => {
      received = req.body;
      res.sendStatus(204);
    });
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const { port } = server.address() as AddressInfo;
      const response = await fetch(
        `http://127.0.0.1:${port}/api/v1/collections/1/settings`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: '1',
            name: 'Renamed',
            type: 'imdb',
            subtype: 'random',
            template: '',
            visibilityConfig: {
              usersHome: false,
              serverOwnerHome: false,
              libraryRecommended: false,
            },
            maxItems: 20,
          }),
        }
      );

      expect(response.status).toBe(204);
      expect(received).not.toHaveProperty('imdbSkipNewsLists');
    } finally {
      server.close();
    }
  });
});
