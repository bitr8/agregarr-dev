import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanupPlaceholderForRealContent } from './PlaceholderCleanup';

type Row = {
  id: number;
  configId: string;
  placeholderPath: string;
  plexRatingKey: string;
  tmdbId: number;
  mediaType: 'tv';
};

const state = vi.hoisted(() => ({ rows: [] as Row[] }));
const removePlaceholder = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    main: {
      placeholderTVRootFolders: { '1': '/rootA', '2': '/rootB' },
      placeholderMovieRootFolders: {},
    },
    plex: {
      collectionConfigs: [
        { id: 'cfgA', libraryId: '1' },
        { id: 'cfgB', libraryId: '2' },
      ],
    },
  }),
}));
vi.mock('@server/datasource', () => ({
  getRepository: () => ({
    find: async ({ where }: { where: Partial<Row> }) =>
      state.rows.filter(
        (r) => r.tmdbId === where.tmdbId && r.mediaType === where.mediaType
      ),
    delete: async (arg: number[] | Partial<Row>) => {
      state.rows = Array.isArray(arg)
        ? state.rows.filter((r) => !arg.includes(r.id))
        : state.rows.filter(
            (r) => !(r.tmdbId === arg.tmdbId && r.mediaType === arg.mediaType)
          );
    },
  }),
}));
vi.mock('@server/lib/placeholders/placeholderManager', () => ({
  resolveRecordPath: (root: string, p: string) => `${root}/${p}`,
  removePlaceholder,
}));
vi.mock('@server/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const mkRow = (id: number, configId: string, rk: string): Row => ({
  id,
  configId,
  placeholderPath: 'Show {edition-Trailer}',
  plexRatingKey: rk,
  tmdbId: 1,
  mediaType: 'tv',
});

const plex = () => ({ removeLabelFromItem: vi.fn(async () => undefined) });
const labelled = (p: ReturnType<typeof plex>) =>
  p.removeLabelFromItem.mock.calls.map((c) => (c as unknown[])[0]);

beforeEach(() => {
  removePlaceholder.mockClear();
  state.rows = [mkRow(1, 'cfgA', '100'), mkRow(2, 'cfgB', '500')];
});

describe('cleanupPlaceholderForRealContent scopeToPath', () => {
  it('leaves another root record and its label alone', async () => {
    const p = plex();
    const ok = await cleanupPlaceholderForRealContent(
      1,
      '/rootA/Show {edition-Trailer}',
      'tv',
      p as never,
      '100',
      { scopeToPath: true }
    );
    expect(ok).toBe(true);
    expect(state.rows.map((r) => r.id)).toEqual([2]);
    expect(labelled(p)).toEqual(['100']);
  });

  it('without the option removes every record and label for the tmdbId', async () => {
    const p = plex();
    await cleanupPlaceholderForRealContent(
      1,
      '/rootA/Show {edition-Trailer}',
      'tv',
      p as never,
      '100'
    );
    expect(state.rows).toEqual([]);
    expect(labelled(p)).toEqual(['100', '500']);
  });
});
