import type PlexAPI from '@server/api/plexapi';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';
import type PlexHubManager from './PlexHubManager';

process.env.CONFIG_DIRECTORY = fs.mkdtempSync(
  path.join(os.tmpdir(), 'agregarr-hubreorder-')
);

interface Hub {
  identifier: string;
  promotedToRecommended: boolean;
  promotedToOwnHome: boolean;
  promotedToSharedHome: boolean;
}

const fakePlex = (
  order: string[],
  dropFirstMoveOf?: string,
  hidden: string[] = []
) => {
  const hubs: Hub[] = order.map((identifier, i) => ({
    identifier,
    promotedToRecommended: i % 2 === 0 && !hidden.includes(identifier),
    promotedToOwnHome: i % 3 === 0 && !hidden.includes(identifier),
    promotedToSharedHome: !hidden.includes(identifier),
  }));
  const calls: string[] = [];
  let dropped = false;
  const indexOf = (id: string) => hubs.findIndex((h) => h.identifier === id);

  const api = {
    plexClient: {
      query: async () => ({
        MediaContainer: { Hub: hubs.map((h) => ({ ...h })) },
      }),
    },
    safePutQuery: async (url: string) => {
      calls.push(`PUT ${url}`);
      const move = url.match(/manage\/([^/]+)\/move(?:\?after=(.+))?$/);
      if (!move) throw new Error(`unexpected PUT ${url}`);
      const [, id, after] = move;
      if (id === dropFirstMoveOf && !dropped) {
        dropped = true;
        return;
      }
      const [hub] = hubs.splice(indexOf(id), 1);
      // an anchor missing from the list puts the hub first
      hubs.splice(after ? indexOf(after) + 1 : 0, 0, hub);
    },
    safeDeleteQuery: async (url: string) => {
      calls.push(`DELETE ${url}`);
      hubs.splice(indexOf(url.split('/').pop() as string), 1);
    },
    safePostQuery: async (url: string) => {
      calls.push(`POST ${url}`);
      const [, section, ratingKey] = url.match(
        /sections\/(\d+)\/manage\?metadataItemId=(\d+)/
      ) as RegExpMatchArray;
      hubs.push({
        identifier: `custom.collection.${section}.${ratingKey}`,
        promotedToRecommended: false,
        promotedToOwnHome: false,
        promotedToSharedHome: false,
      });
    },
    recordWrite: () => undefined,
  };

  return {
    api: api as unknown as PlexAPI,
    calls,
    order: () => hubs.map((h) => h.identifier),
    flags: () => Object.fromEntries(hubs.map((h) => [h.identifier, { ...h }])),
    moved: () =>
      calls
        .filter((c) => c.includes('/move'))
        .map((c) => c.split('/manage/')[1].split('/move')[0]),
  };
};

const permutations = (items: string[]): string[][] =>
  items.length <= 1
    ? [items]
    : items.flatMap((item) =>
        permutations(items.filter((i) => i !== item)).map((rest) => [
          item,
          ...rest,
        ])
      );

let Manager: typeof PlexHubManager;

beforeAll(async () => {
  const { getSettings } = await import('@server/lib/settings');
  getSettings().plex.preExistingCollectionConfigs = ['1', '2'].flatMap(
    (libraryId) =>
      ['901', '902'].map((collectionRatingKey) => ({
        libraryId,
        collectionRatingKey,
        excludeFromOrdering: true,
      }))
  ) as never;
  Manager = (await import('./PlexHubManager')).default;
});

describe.each([
  { type: 'movie' as const, section: '1', builtIn: 'movie.recentlyadded' },
  { type: 'show' as const, section: '2', builtIn: 'tv.recentlyadded' },
])('reorderHubs on a $type library', ({ type, section, builtIn }) => {
  const id = (ratingKey: number) => `custom.collection.${section}.${ratingKey}`;
  const exA = id(901);
  const exB = id(902);
  const [x, y, z, w] = [11, 12, 13, 14].map(id);
  const excluded = [exA, exB];
  const url = (hub: string, after: string) =>
    `PUT /hubs/sections/${section}/manage/${hub}/move?after=${after}`;
  const anchor = type === 'show' ? 'tv.ondeck' : 'movie.inprogress';

  const reorder = async (
    plex: ReturnType<typeof fakePlex>,
    desired: string[],
    libraryType: 'movie' | 'show' | undefined = type
  ) =>
    new Manager(plex.api).reorderHubs(section, desired, undefined, libraryType);

  it('keeps excluded rows at the top above the managed ones', async () => {
    const plex = fakePlex([exA, exB, x, y]);
    const before = plex.flags();

    await reorder(plex, [y, x]);

    expect(plex.order()).toEqual([exA, exB, y, x]);
    expect(plex.flags()).toEqual(before);
    expect(plex.moved().filter((h) => excluded.includes(h))).toEqual([]);
  });

  it('keeps the top rows when no library type is given', async () => {
    const plex = fakePlex([exA, exB, x, y, builtIn]);

    await new Manager(plex.api).reorderHubs(section, [y, x]);

    expect(plex.order()).toEqual([exA, exB, y, x, builtIn]);
  });

  it('holds the top rows for every managed order', async () => {
    const start = [x, y, z, w];
    for (const desired of permutations(start)) {
      const plex = fakePlex([exA, exB, ...start, builtIn]);
      await reorder(plex, desired);

      expect(plex.order()).toEqual([exA, exB, ...desired, builtIn]);
      expect(plex.moved().filter((h) => excluded.includes(h))).toEqual([]);
    }
  });

  it('makes the same calls as before when nothing is excluded', async () => {
    const plex = fakePlex([x, y, z, builtIn]);

    await reorder(plex, [z, x, y]);

    expect(plex.order()).toEqual([z, x, y, builtIn]);
    expect(plex.calls).toEqual([url(z, anchor), url(x, z), url(y, x)]);
  });

  it('uses the built-in anchor when excluded rows are only in the middle', async () => {
    const plex = fakePlex([x, exA, y, z]);
    const before = plex.flags();

    await reorder(plex, [z, x, y]);

    expect(plex.calls[0]).toBe(url(z, anchor));
    expect(plex.order()).toEqual([z, x, y, exA]);
    expect(plex.flags()).toEqual(before);
    expect(plex.moved()).not.toContain(exA);
  });

  it('ignores an excluded row in the requested order', async () => {
    const plex = fakePlex([exA, exB, x, y]);

    await reorder(plex, [exA, y, x]);

    expect(plex.order()).toEqual([exA, exB, y, x]);
    expect(plex.moved()).not.toContain(exA);
  });

  it('keeps excluded rows first on the shelf below hidden built-in hubs', async () => {
    const plex = fakePlex([builtIn, exA, exB, x, y], undefined, [builtIn]);
    const before = plex.flags();

    await expect(reorder(plex, [y, x])).resolves.toBe(false);

    expect(plex.order()).toEqual([exA, exB, y, x, builtIn]);
    expect(plex.flags()).toEqual(before);
    expect(plex.moved().filter((h) => excluded.includes(h))).toEqual([]);
  });

  it('keeps excluded rows first for every order of hidden managed hubs', async () => {
    for (const desired of permutations([x, y, z, w])) {
      const plex = fakePlex([x, y, exA, exB, z, w, builtIn], undefined, [x, y]);
      if (desired.join() === [x, y, z, w].join()) continue;
      await expect(reorder(plex, desired)).resolves.toBe(false);

      expect(plex.order()).toEqual([exA, exB, ...desired, builtIn]);
      expect(plex.moved().filter((h) => excluded.includes(h))).toEqual([]);
    }
  });

  it.each([[[]], [[builtIn]]])(
    'recovers without a reset when Plex ignores the first move (hidden: %j)',
    async (hidden) => {
      const plex = fakePlex([...hidden, exA, exB, x, y], y, hidden);

      await reorder(plex, [y, x]);

      expect(plex.order()).toEqual([exA, exB, y, x, ...hidden]);
    }
  );

  it('uses the built-in anchor when a visible hub sits above the excluded rows', async () => {
    const plex = fakePlex([builtIn, exA, x, y]);

    await reorder(plex, [y, x]);

    expect(plex.calls[0]).toBe(url(y, anchor));
  });

  it('leaves excluded rows alone while recovering a failed move', async () => {
    const plex = fakePlex([exA, exB, x, z, y], z);

    await expect(reorder(plex, [y, z, x])).resolves.toBe(true);

    expect(plex.order()).toEqual([exA, exB, y, z, x]);
    expect(plex.calls.filter((c) => c.startsWith('DELETE'))).toEqual([
      `DELETE /hubs/sections/${section}/manage/${z}`,
    ]);
    expect(plex.moved().filter((h) => excluded.includes(h))).toEqual([]);
  });
});
