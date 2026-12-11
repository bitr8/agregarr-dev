import { DirectDownloadService } from '@server/lib/collections/services/DirectDownloadService';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const arr = vi.hoisted(() => ({
  tags: [] as { id: number; label: string }[],
  createFails: false,
  added: [] as { tags: number[] }[],
}));

vi.mock('@server/api/themoviedb', () => ({ default: class {} }));
vi.mock('@server/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    radarr: [
      {
        id: 0,
        isDefault: true,
        tags: [7],
        activeProfileId: 1,
        tagRequestsMode: 'single',
      },
    ],
    sonarr: [
      {
        id: 0,
        isDefault: true,
        tags: [7],
        activeProfileId: 1,
        tagRequestsMode: 'single',
      },
    ],
  }),
}));
vi.mock('@server/lib/collections/services/MissingItemFilterService', () => ({
  missingItemFilterService: {
    getTvSeasonCount: async () => 1,
    selectSeasonsToGrab: async () => [1],
  },
}));

const fakeArr = vi.hoisted(
  () =>
    class {
      static buildUrl(): string {
        return 'http://arr';
      }
      getTags = async () => arr.tags;
      createTag = async ({ label }: { label: string }) => {
        if (arr.createFails) throw new Error('boom');
        return { id: 42, label };
      };
      addMovie = async (req: { tags: number[] }) => {
        arr.added.push(req);
      };
      addSeries = async (req: { tags: number[] }) => {
        arr.added.push(req);
      };
    }
);
vi.mock('@server/api/servarr/radarr', () => ({ default: fakeArr }));
vi.mock('@server/api/servarr/sonarr', () => ({ default: fakeArr }));

type Priv = {
  addMovieToRadarr: (...a: unknown[]) => Promise<void>;
  addSeriesToSonarr: (...a: unknown[]) => Promise<void>;
};

const movie = { title: 'M', tmdbId: 1, year: 2020 };
const show = { title: 'S', tmdbId: 2, tvdbId: 3, year: 2020 };

describe.each([
  [
    'Radarr',
    'directDownloadRadarrTags',
    (s: Priv, cfg: object) => s.addMovieToRadarr(movie, cfg, 'trakt'),
  ],
  [
    'Sonarr',
    'directDownloadSonarrTags',
    (s: Priv, cfg: object) => s.addSeriesToSonarr(show, cfg, 0, 'trakt'),
  ],
])('direct download tags (%s)', (_name, field, add) => {
  const svc = new DirectDownloadService() as unknown as Priv;
  const run = async (cfg: object): Promise<number[]> => {
    await add(svc, { name: 'c', ...cfg });
    return arr.added[0].tags;
  };

  beforeEach(() => {
    arr.tags = [{ id: 42, label: 'agregarr' }];
    arr.createFails = false;
    arr.added = [];
  });

  it('does not re-add a server default the user removed (empty list)', async () => {
    expect(await run({ [field]: [] })).toEqual([42]);
  });

  it('sends only the collection tags plus the auto tag', async () => {
    expect(await run({ [field]: [5] })).toEqual([42, 5]);
  });

  it('keeps server defaults for configs with no saved tag list', async () => {
    expect((await run({})).sort((a, b) => a - b)).toEqual([7, 42]);
  });

  it('keeps server defaults when auto tag creation fails and no list is saved', async () => {
    arr.tags = [];
    arr.createFails = true;
    expect(await run({})).toEqual([7]);
  });

  it('sends only the collection list when auto tag creation fails', async () => {
    arr.tags = [];
    arr.createFails = true;
    expect(await run({ [field]: [5] })).toEqual([5]);
  });
});
