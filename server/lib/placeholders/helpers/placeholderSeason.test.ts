import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  root: undefined as string | undefined,
}));
vi.mock('@server/datasource', () => ({
  getRepository: () => ({ find: mocks.find }),
}));
vi.mock('@server/lib/placeholders/services/PlaceholderCleanup', () => ({
  rootOf: () => mocks.root,
}));

import {
  folderHasRealContent,
  isSeasonDownloaded,
  latestAcross,
  latestSeasonWithFiles,
  savedPlaceholderSeason,
} from './placeholderSeason';

const series = (...files: [season: number, count: number][]) =>
  ({
    seasons: files.map(([seasonNumber, episodeFileCount]) => ({
      seasonNumber,
      monitored: true,
      statistics: { episodeFileCount },
    })),
  } as never);

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ph-season-'));
  mocks.root = dir;
  mocks.find.mockReset();
});

describe('latestSeasonWithFiles', () => {
  it.each([
    ['the newest season with files', series([1, 10], [2, 8], [3, 0]), 2],
    ['no season when only Specials have files', series([0, 4], [1, 0]), 0],
    ['no season when nothing has files', series([1, 0]), 0],
    [
      'unknown without season counts',
      { seasons: [{ seasonNumber: 1 }] },
      undefined,
    ],
    ['unknown without seasons', {}, undefined],
  ])('gives %s', (_, show, expected) => {
    expect(latestSeasonWithFiles(show as never)).toBe(expected);
  });
});

describe('isSeasonDownloaded', () => {
  const has = (latestSeasonWithFiles?: number) => ({
    downloaded: true,
    latestSeasonWithFiles,
  });
  it.each([
    ['older seasons only', has(2), 3, false],
    ['the season itself', has(3), 3, true],
    ['a later season', has(4), 3, true],
    ['Specials only', has(0), 1, false],
    ['no season saved', has(2), undefined, true],
    ['no season counts from Sonarr', has(undefined), 3, true],
    ['nothing downloaded', { downloaded: false }, 3, false],
    ['a show Sonarr does not have', undefined, 3, false],
  ])('with %s', (_, status, season, expected) => {
    expect(isSeasonDownloaded(status, season)).toBe(expected);
  });
});

describe('latestAcross', () => {
  const files = (latestSeasonWithFiles?: number) => ({
    downloaded: true,
    latestSeasonWithFiles,
  });
  it('takes the later season of two Sonarr instances', () => {
    expect(latestAcross(files(2), files(3))).toBe(3);
  });
  it('is unknown when an instance with files has no season counts', () => {
    expect(latestAcross(files(undefined), files(3))).toBeUndefined();
  });
  it('ignores an instance with no files', () => {
    expect(latestAcross({ downloaded: false }, files(3))).toBe(3);
  });
});

describe('savedPlaceholderSeason', () => {
  const save = async (marker: object) => {
    await fs.mkdir(path.join(dir, 'Show/Season 00'), { recursive: true });
    await fs.writeFile(
      path.join(dir, 'Show/Season 00/.comingsoon'),
      JSON.stringify(marker)
    );
    mocks.find.mockResolvedValue([
      { configId: 'c', placeholderPath: 'Show/Season 00/t.mp4' },
    ]);
  };

  it('reads the season from the marker', async () => {
    await save({ seasonNumber: 3 });
    expect(await savedPlaceholderSeason(1)).toBe(3);
  });

  it('is unknown for a placeholder saved without one', async () => {
    await save({});
    expect(await savedPlaceholderSeason(1)).toBeUndefined();
  });

  it('is unknown when the file is gone', async () => {
    mocks.find.mockResolvedValue([
      { configId: 'c', placeholderPath: 'None/Season 00/t.mp4' },
    ]);
    expect(await savedPlaceholderSeason(1)).toBeUndefined();
  });
});

describe('folderHasRealContent', () => {
  it.each([
    ['a placeholder folder', ['Season 00/S00E00.Trailer.mp4'], false],
    [
      'a placeholder with its own files',
      ['.plexmatch', 'Season 00/.comingsoon'],
      false,
    ],
    ['a placeholder with a system folder', ['@eaDir/x', '.cache/y'], false],
    ['a show folder', ['Season 01/a.mkv'], true],
    ['episodes with no season folder', ['Show - S03E01.mkv'], true],
    ['real specials', ['Season 00/Show - S00E01.mkv'], true],
  ])('tells %s', async (_, files, expected) => {
    for (const file of files) {
      await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await fs.writeFile(path.join(dir, file), '');
    }
    expect(await folderHasRealContent(dir)).toBe(expected);
  });
  it.each(['Season 01', 'Show - S03E01.mkv'])(
    'counts a linked %s',
    async (name) => {
      await fs.symlink(os.tmpdir(), path.join(dir, name));
      expect(await folderHasRealContent(dir)).toBe(true);
    }
  );
  it('is false for a folder that does not exist', async () => {
    expect(await folderHasRealContent(path.join(dir, 'none'))).toBe(false);
  });
  it('is true when the folder cannot be read', async () => {
    await fs.writeFile(path.join(dir, 'file'), '');
    expect(await folderHasRealContent(path.join(dir, 'file'))).toBe(true);
  });
});
