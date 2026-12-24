import type PlexAPI from '@server/api/plexapi';
import type { BaseCollectionSync } from '@server/lib/collections/core/BaseCollectionSync';
import type { MultiSourceOrchestrator } from '@server/lib/collections/services/MultiSourceOrchestrator';
import type { CollectionConfig } from '@server/lib/settings';
import express from 'express';
import type { Server } from 'http';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const settings = vi.hoisted(() => ({
  clientId: 'test-client',
  main: {},
  plex: {
    libraries: [
      { key: '1', name: 'Movies', type: 'movie' },
      { key: '2', name: 'Films', type: 'movie' },
    ],
    collectionConfigs: [] as Record<string, unknown>[],
    hubConfigs: [],
    preExistingCollectionConfigs: [],
    sortTitleArticleHandling: undefined as string | undefined,
  },
  save: () => undefined,
  markCollectionModified: () => undefined,
}));

// A variable path keeps the client file out of the server typecheck.
const resetBodyModule =
  '@app/components/Collections/BulkEditModal/resetSortTitleBody';
let Sync: typeof BaseCollectionSync;
let Orchestrator: typeof MultiSourceOrchestrator;

vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
vi.mock('@server/entity/User', () => ({ User: class {} }));
vi.mock('@server/middleware/auth', () => ({
  isAuthenticated: () => (_a: unknown, _b: unknown, next: () => void) => next(),
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', async () => {
  const actual = await vi.importActual<object>('@server/lib/settings');
  return { ...actual, getSettings: () => settings };
});
vi.mock('@server/lib/collections/utils/TemplateEngine', () => ({
  templateEngine: {
    getDefaultContext: () => ({}),
    processTemplate: (t: string) => t,
  },
  TemplateEngine: class {},
}));
vi.mock('@server/lib/collections/services/LibraryCacheService', () => ({
  libraryCacheService: {},
}));
vi.mock(
  '@server/lib/collections/services/IndividualCollectionScheduler',
  () => ({
    IndividualCollectionScheduler: {
      refreshAllJobs: vi.fn(),
      reconcileJobs: vi.fn(),
      syncNowOnce: vi.fn(),
      cancelCollectionSync: vi.fn(),
    },
  })
);
vi.mock('@server/routes/reorder', () => ({
  autoReorderLibrary: vi.fn().mockResolvedValue(undefined),
}));

const base = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  name: 'Neon Noir',
  type: 'trakt',
  subtype: 'trending',
  libraryId: '1',
  libraryName: 'Movies',
  template: 'Neon Noir',
  isLibraryPromoted: false,
  everLibraryPromoted: false,
  sortOrderLibrary: 0,
  sortTitleOverride: 'ZZZ Neon',
  sortTitleOverrideIsFullTitle: true,
  ...over,
});
const group = (over: Record<string, unknown> = {}) =>
  base({
    name: 'Auto Genres',
    template: '{value}',
    type: 'plex',
    subtype: 'genre',
    sortTitleOverride: 'ZZZ',
    ...over,
  });

// Plex stand-in: the real PlexAPI, with its PUT backed by a map.
const plex = async (titles: Record<string, string>) => {
  const { default: Api } = await vi.importActual<{
    default: typeof PlexAPI;
  }>('@server/api/plexapi');
  const api = new Api({
    plexToken: 'test-token',
    plexSettings: { name: 't', ip: '127.0.0.1', port: 32400, libraries: [] },
  });
  vi.spyOn(api, 'addLabelToCollection').mockResolvedValue(true);
  vi.spyOn(api, 'updateCollectionTitle').mockResolvedValue(undefined);
  const put = vi
    .spyOn(
      api as unknown as { safePutQuery: (url: string) => Promise<void> },
      'safePutQuery'
    )
    .mockImplementation(async (url) => {
      const q = new URL(url, 'http://plex').searchParams;
      const value = q.get('titleSort.value');
      if (value !== null) titles[q.get('id') as string] = value;
    });
  return { api, put, titles };
};

const sync = async (
  api: PlexAPI,
  key: string,
  name: string,
  titleSort: string | undefined,
  id = 'c1',
  previousName = name
) => {
  const config = settings.plex.collectionConfigs.find((c) => c.id === id);
  await (
    Sync.prototype as unknown as {
      updateCollectionMetadata: (...a: unknown[]) => Promise<unknown>;
    }
  ).updateCollectionMetadata.call(
    Object.assign(Object.create(Sync.prototype), {
      source: 'trakt',
    }),
    api,
    key,
    {
      collectionName: name,
      mediaType: 'movie',
      customLabel: 'Agregarr',
      libraryKey: '1',
      config,
      existingTitle: previousName,
      existingTitleSort: titleSort,
    }
  );
};

describe('clearing a Sort Title', () => {
  let server: Server;
  let url = '';

  beforeAll(async () => {
    const { default: routes } = await import('./collections');
    const app = express();
    app.use(express.json());
    app.use('/', routes);
    await new Promise<void>((r) => {
      server = app.listen(0, () => r());
    });
    url = `http://localhost:${(server.address() as { port: number }).port}`;
    ({ BaseCollectionSync: Sync } = await import(
      '@server/lib/collections/core/BaseCollectionSync'
    ));
    ({ MultiSourceOrchestrator: Orchestrator } = await import(
      '@server/lib/collections/services/MultiSourceOrchestrator'
    ));
  }, 60_000);
  afterAll(() => server?.close());
  beforeEach(() => {
    settings.plex.sortTitleArticleHandling = undefined;
  });

  const seed = (...configs: Record<string, unknown>[]) => {
    settings.plex.collectionConfigs = configs;
  };
  const save = async (body: object, id = 'c1') => {
    const res = await fetch(`${url}/${id}/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const panelClear = () =>
    save({ sortTitleOverride: '', groupSortTitleOptIn: false });
  const restart = () => {
    settings.plex = JSON.parse(JSON.stringify(settings.plex));
  };

  it('rewrites the title after a panel clear', async () => {
    seed(base());
    await panelClear();
    const { api, titles } = await plex({ '9': 'ZZZ Neon' });
    await sync(api, '9', 'Neon Noir', titles['9']);
    expect(titles['9']).toBe('Neon Noir');
  });

  it('rewrites the title after a Bulk Edit reset', async () => {
    seed(base());
    const { collectionSortTitleResetBody } = await import(resetBodyModule);
    await save(collectionSortTitleResetBody(base()));
    const { api, titles } = await plex({ '9': 'ZZZ Neon' });
    await sync(api, '9', 'Neon Noir', titles['9']);
    expect(titles['9']).toBe('Neon Noir');
  });

  it('rewrites a legacy prefix override', async () => {
    seed(base({ sortTitleOverrideIsFullTitle: undefined }));
    await panelClear();
    const { api, titles } = await plex({ '9': 'ZZZ NeonNeon Noir' });
    await sync(api, '9', 'Neon Noir', titles['9']);
    expect(titles['9']).toBe('Neon Noir');
  });

  it('rewrites every member of a group that never opted in', async () => {
    seed(group());
    await panelClear();
    const { api, titles } = await plex({ '1': 'ZZZ_Drama', '2': 'ZZZ_War' });
    await sync(api, '1', 'Drama', titles['1']);
    await sync(api, '2', 'War', titles['2']);
    expect(titles).toEqual({ '1': 'Drama', '2': 'War' });
  });

  it('rewrites every member of an opted-in group', async () => {
    seed(group({ groupSortTitleOptIn: true }));
    await panelClear();
    const { api, titles } = await plex({ '1': 'ZZZ_Drama', '2': 'ZZZ_War' });
    await sync(api, '1', 'Drama', titles['1']);
    await sync(api, '2', 'War', titles['2']);
    expect(titles).toEqual({ '1': 'Drama', '2': 'War' });
  });

  it('leaves a hand-set title alone when Agregarr never held an override', async () => {
    seed(base({ sortTitleOverride: undefined }));
    await panelClear();
    const { api, put, titles } = await plex({ '9': 'ZZZ Neon' });
    await sync(api, '9', 'Neon Noir', titles['9']);
    expect(put).not.toHaveBeenCalled();
  });

  it('retries after a rejected write and a restart', async () => {
    seed(base());
    await panelClear();
    const { api, put, titles } = await plex({ '9': 'ZZZ Neon' });
    put.mockRejectedValueOnce(new Error('500'));
    await sync(api, '9', 'Neon Noir', titles['9']);
    expect(titles['9']).toBe('ZZZ Neon');
    restart();
    await sync(api, '9', 'Neon Noir', titles['9']);
    expect(titles['9']).toBe('Neon Noir');
  });

  it('covers each linked library', async () => {
    seed(
      base({ isLinked: true, linkId: 7 }),
      base({ id: 'c2', libraryId: '2', isLinked: true, linkId: 7 })
    );
    await panelClear();
    const { api, titles } = await plex({ '1': 'ZZZ Neon', '2': 'ZZZ Neon' });
    await sync(api, '1', 'Neon Noir', titles['1']);
    await sync(api, '2', 'Neon Noir', titles['2'], 'c2');
    expect(titles).toEqual({ '1': 'Neon Noir', '2': 'Neon Noir' });
  });

  it('does not reset a linked library when the edited one had no title', async () => {
    seed(
      base({ isLinked: true, linkId: 7, sortTitleOverride: undefined }),
      base({ id: 'c2', libraryId: '2', isLinked: true, linkId: 7 })
    );
    await save({ sortTitleOverride: '' });
    expect(settings.plex.collectionConfigs[1].everLibraryPromoted).toBe(false);
  });

  it('rewrites a multi-source collection', async () => {
    seed(base({ type: 'multi-source', isMultiSource: true }));
    await panelClear();
    const { api, titles } = await plex({ '9': 'ZZZ Neon' });
    await (
      new Orchestrator() as unknown as {
        updateSortTitle: (...a: unknown[]) => Promise<void>;
      }
    ).updateSortTitle(
      api,
      '9',
      'Neon Noir',
      settings.plex.collectionConfigs[0] as unknown as CollectionConfig,
      titles['9']
    );
    expect(titles['9']).toBe('Neon Noir');
  });

  it('works again the second time a title is typed and cleared', async () => {
    seed(base({ sortTitleOverride: undefined, groupSortTitleOptIn: true }));
    const { api, titles } = await plex({ '9': 'Neon Noir' });
    for (let round = 0; round < 2; round += 1) {
      await save({ sortTitleOverride: 'ZZZ Neon' });
      await sync(api, '9', 'Neon Noir', titles['9']);
      expect(titles['9']).toBe('ZZZ Neon');
      await panelClear();
      await sync(api, '9', 'Neon Noir', titles['9']);
      expect(titles['9']).toBe('Neon Noir');
    }
  });

  it('leaves a title typed in Plex after the reset alone', async () => {
    seed(base());
    await panelClear();
    const { api, titles } = await plex({ '9': 'ZZZ Neon' });
    await sync(api, '9', 'Neon Noir', titles['9']);
    titles['9'] = 'ZZZ Neon';
    await sync(api, '9', 'Neon Noir', titles['9']);
    await sync(api, '9', 'Neon Noir', titles['9']);
    expect(titles['9']).toBe('ZZZ Neon');
  });

  it('does not reset on a save that leaves the title alone', async () => {
    seed(base());
    await save({ sortTitleOverride: 'ZZZ Neon', maxItems: 5 });
    expect(settings.plex.collectionConfigs[0].everLibraryPromoted).toBe(false);
  });
});
