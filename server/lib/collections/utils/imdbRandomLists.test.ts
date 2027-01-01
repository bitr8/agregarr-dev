import { MultiSourceOrchestrator } from '@server/lib/collections/services/MultiSourceOrchestrator';
import { AwsWafTokenSolver } from '@server/lib/collections/utils/AwsWafTokenSolver';
import { ImdbAxiosClient } from '@server/lib/collections/utils/ImdbAxiosClient';
import { extractImdbListTitle } from '@server/lib/collections/utils/imdbListTitle';
import { RandomListManager } from '@server/lib/collections/utils/RandomListManager';
import axios from 'axios';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 30_000 });

vi.mock('@server/logger', () => ({
  default: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

const fixture = (name: string) =>
  fs.readFileSync(path.join(__dirname, '__fixtures__', name), 'utf-8');
const listPage = fixture('imdb-list-page.html');
const privatePage = fixture('imdb-private-list-page.html');
const userListsPage = fixture('imdb-user-lists-page.html');
const withoutNextData = (html: string) =>
  html.replace(/<script id="__NEXT_DATA__".*<\/script>/, '');

const LIST_NAME = 'Top 100 Greatest Movies of All Time (The Ultimate List)';
const LIST_URL = 'https://www.imdb.com/list/ls055592025/';
const PRIVATE_IDS = /ls004285815|ls058982944|ls009668711/;

const manager = RandomListManager as unknown as {
  configDir: string;
  extractTitleFromUrl(url: string, sourceType: 'imdb'): Promise<string>;
  discoverImdbLists(targetMediaType?: 'movie' | 'tv'): Promise<string[]>;
};

const serve = (html: string) => {
  const get = vi.fn(async (url: string) => {
    void url;
    return { status: 200, data: html };
  });
  vi.spyOn(ImdbAxiosClient, 'getInstance').mockResolvedValue({ get } as never);
  return get;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('IMDb WAF cookie', () => {
  it('is sent after a redirect to another directory and on later lists', async () => {
    const server = http.createServer((req, res) => {
      if (!req.headers.cookie?.includes('aws-waf-token=solved')) {
        res.writeHead(202).end();
      } else if (req.url?.startsWith('/user/ur1/')) {
        res.writeHead(301, { Location: '/user/p.abc/lists/' }).end();
      } else {
        res.writeHead(200).end(`page ${req.url}`);
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const solve = vi
      .spyOn(AwsWafTokenSolver, 'getCookies')
      .mockResolvedValue([{ name: 'aws-waf-token', value: 'solved' }] as never);

    try {
      ImdbAxiosClient.reset();
      const client = await ImdbAxiosClient.getInstance();
      // the client only solves for URLs that mention imdb.com
      const first = await client.get(`${origin}/user/ur1/lists/?imdb.com`, {
        proxy: false,
      });
      const second = await client.get(`${origin}/list/ls1/?imdb.com`, {
        proxy: false,
      });

      expect(first.status).toBe(200);
      expect(first.data).toBe('page /user/p.abc/lists/');
      expect(second.status).toBe(200);
      expect(solve).toHaveBeenCalledTimes(1);
    } finally {
      ImdbAxiosClient.reset();
      server.close();
    }
  });
});

describe('IMDb list titles', () => {
  it.each([
    ['the list name', listPage, LIST_NAME],
    ['the page title without list data', withoutNextData(listPage), LIST_NAME],
    ['the default for a private list', privatePage, 'IMDb List'],
  ])('uses %s', async (_, html, expected) => {
    serve(html);

    expect(await manager.extractTitleFromUrl(LIST_URL, 'imdb')).toBe(expected);
  });

  it('has no title when the page names none', () => {
    expect(extractImdbListTitle('<html></html>')).toBeNull();
    expect(extractImdbListTitle(privatePage)).toBeNull();
  });

  it('gets a multi-source title through the WAF-aware client', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 202, data: '' });
    serve(listPage);
    const orchestrator = MultiSourceOrchestrator.prototype as unknown as {
      fetchCustomListTitle(source: unknown): Promise<string | null>;
    };

    expect(
      await orchestrator.fetchCustomListTitle({
        type: 'imdb',
        customUrl: LIST_URL,
      })
    ).toBe(LIST_NAME);
  });
});

describe('IMDb list discovery', () => {
  const titleLists = [
    'https://www.imdb.com/list/ls521170945/',
    'https://www.imdb.com/list/ls527509021/',
  ];

  it('keeps title lists only and stops when a page repeats', async () => {
    const get = serve(userListsPage);

    expect(await manager.discoverImdbLists('movie')).toEqual(titleLists);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('does not add unfiltered links when no list matches TV', async () => {
    serve(userListsPage);

    expect(await manager.discoverImdbLists('tv')).toEqual([]);
  });

  it('reads links with a query string without list data', async () => {
    serve(withoutNextData(userListsPage));

    expect(await manager.discoverImdbLists('movie')).toEqual(
      expect.arrayContaining(titleLists)
    );
  });

  it('never offers a private list as a default', async () => {
    serve('');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'random-lists-'));
    const originalConfigDir = manager.configDir;
    try {
      RandomListManager.clearCache();
      RandomListManager.initialize(dir);

      const template = fs.readFileSync(
        path.join(dir, 'random-lists', 'imdb.txt'),
        'utf-8'
      );
      const fallback = await RandomListManager.getRandomUrls('imdb', 'movie');

      expect(template).not.toMatch(PRIVATE_IDS);
      expect(fallback).toHaveLength(4);
      expect(fallback.join()).not.toMatch(PRIVATE_IDS);
    } finally {
      manager.configDir = originalConfigDir;
      RandomListManager.clearCache();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const listsPage = (nodes: object[]) =>
    `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          mainColumnData: {
            userListSearch: { edges: nodes.map((node) => ({ node })) },
          },
        },
      },
    })}</script>`;
  const node = (id: string, name: string, total = 50) => ({
    id,
    name: { originalText: name },
    listType: { id: 'TITLES' },
    items: { total },
  });

  it('skips lists too short to fill a collection', async () => {
    serve(listsPage([node('ls1', 'Five things', 5), node('ls2', 'Ten', 10)]));

    expect(await manager.discoverImdbLists('movie')).toEqual([
      'https://www.imdb.com/list/ls2/',
    ]);
  });

  it('keeps paging past a page with no TV lists', async () => {
    const pages = [
      listsPage([node('ls1', 'Best movies')]),
      listsPage([node('ls2', 'Best TV shows')]),
    ];
    const get = vi.fn(async (url: string) => ({
      data: pages[Number(url.match(/page=(\d+)/)?.[1] ?? 1) - 1] ?? '',
    }));
    vi.spyOn(ImdbAxiosClient, 'getInstance').mockResolvedValue({
      get,
    } as never);

    expect(await manager.discoverImdbLists('tv')).toEqual([
      'https://www.imdb.com/list/ls2/',
    ]);
  });
});

describe('IMDb random list selection', () => {
  const pool = Array.from(
    { length: 215 },
    (_, i) => `https://www.imdb.com/list/ls9${i}/`
  );
  const setup = (valid: (url: string) => boolean, mediaPool = pool) => {
    RandomListManager.beginSyncRun();
    const target = RandomListManager as unknown as {
      getRandomUrls(): Promise<string[]>;
      readConfig(): unknown;
      validateUrlForMediaType(url: string): Promise<boolean>;
    };
    vi.spyOn(target, 'getRandomUrls').mockResolvedValue(mediaPool);
    vi.spyOn(target, 'readConfig').mockReturnValue({
      enabled: false,
      urls: [],
      excludes: [],
    });
    return vi
      .spyOn(target, 'validateUrlForMediaType')
      .mockImplementation(async (url) => valid(url));
  };

  it.each(['movie', 'tv'] as const)(
    'checks at most 25 %s lists before giving up',
    async (mediaType) => {
      const validate = setup(() => false);

      expect(
        await RandomListManager.getRandomUrl('imdb', 20, mediaType)
      ).toBeNull();
      expect(validate).toHaveBeenCalledTimes(25);
    }
  );

  it('still reaches a built-in list when no discovered list fits', async () => {
    setup((url) => url === LIST_URL);

    expect(await RandomListManager.getRandomUrl('imdb', 20, 'movie')).toBe(
      LIST_URL
    );
  });

  const claim = (urls: string[]) => {
    const { syncRunSelectedUrls } = RandomListManager as unknown as {
      syncRunSelectedUrls: Set<string>;
    };
    urls.forEach((url) => syncRunSelectedUrls.add(url));
  };

  it('spends its checks on lists no other collection has taken', async () => {
    const free = pool[200];
    setup((url) => url === free);
    claim(pool.filter((url) => url !== free));

    expect(await RandomListManager.getRandomUrl('imdb', 20, 'tv')).toBe(free);
  });

  it('reuses a taken list when nothing else fits', async () => {
    setup(() => false);
    claim([pool[7]]);

    expect(await RandomListManager.getRandomUrl('imdb', 20, 'tv')).toBe(
      pool[7]
    );
  });

  it('lets a second collection reuse a built-in list', async () => {
    setup((url) => url === LIST_URL);

    for (const collection of ['first', 'second']) {
      expect(
        await RandomListManager.getRandomUrl('imdb', 20, 'movie'),
        collection
      ).toBe(LIST_URL);
    }
  });

  it('falls back to the last-used list when nothing else fits', async () => {
    const last = pool[150];
    setup((url) => url === last);
    vi.spyOn(
      RandomListManager as unknown as {
        getLastRandomUrl(): Promise<string | undefined>;
      },
      'getLastRandomUrl'
    ).mockResolvedValue(last);

    expect(
      await RandomListManager.getRandomUrl(
        'imdb',
        20,
        'tv',
        undefined,
        'config'
      )
    ).toBe(last);
  });
});
