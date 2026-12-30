import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'franchise-snapshot-'));

// Read at call time, after configDir is set
vi.mock('@server/utils/appDataVolume', () => ({
  appDataPath: () => configDir,
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  buildFranchiseSnapshot,
  deleteFranchiseSnapshot,
  mergeFranchiseSnapshots,
  readFranchiseSnapshot,
  writeFranchiseSnapshot,
} from './franchiseSnapshot';

afterAll(() => {
  fs.rmSync(configDir, { recursive: true, force: true });
});

const crow = {
  franchiseId: 9888,
  franchiseName: 'The Crow Collection',
  movies: [
    { tmdbId: 9495, title: 'The Crow', releaseDate: '1994-05-11' },
    { tmdbId: 9496, title: 'City of Angels', releaseDate: '' },
  ],
};
const alien = {
  franchiseId: 8091,
  franchiseName: 'Alien Collection',
  movies: [{ tmdbId: 348, title: 'Alien', releaseDate: '1979-05-25' }],
};

describe('buildFranchiseSnapshot', () => {
  it('lists every franchise by name with year, ownership and whether it has a collection', () => {
    const snapshot = buildFranchiseSnapshot(
      '4',
      new Map([
        [crow.franchiseId, crow],
        [alien.franchiseId, alien],
      ]),
      new Set([9888]),
      new Set([9495]),
      new Date('2026-12-23T00:00:00Z')
    );

    expect(snapshot).toEqual({
      syncedAt: '2026-12-23T00:00:00.000Z',
      libraryId: '4',
      franchises: [
        {
          id: 8091,
          name: 'Alien Collection',
          hasCollection: false,
          movies: [
            {
              id: 348,
              title: 'Alien',
              year: 1979,
              releaseDate: '1979-05-25',
              owned: false,
            },
          ],
        },
        {
          id: 9888,
          name: 'The Crow Collection',
          hasCollection: true,
          movies: [
            {
              id: 9495,
              title: 'The Crow',
              year: 1994,
              releaseDate: '1994-05-11',
              owned: true,
            },
            { id: 9496, title: 'City of Angels', owned: false },
          ],
        },
      ],
    });
  });
});

describe('snapshot file', () => {
  it('round-trips through the config folder and is removed with its config', () => {
    const snapshot = buildFranchiseSnapshot(
      '4',
      new Map([[crow.franchiseId, crow]]),
      new Set(),
      new Set()
    );

    writeFranchiseSnapshot('cfg-1', snapshot);
    expect(
      fs.existsSync(path.join(configDir, 'auto-franchise', 'cfg-1.json'))
    ).toBe(true);
    expect(readFranchiseSnapshot('cfg-1')).toEqual(snapshot);

    deleteFranchiseSnapshot('cfg-1');
    expect(readFranchiseSnapshot('cfg-1')).toBeUndefined();
  });

  it('reads a missing or damaged file as no list', () => {
    expect(readFranchiseSnapshot('never-synced')).toBeUndefined();
    fs.mkdirSync(path.join(configDir, 'auto-franchise'), { recursive: true });
    fs.writeFileSync(path.join(configDir, 'auto-franchise', 'bad.json'), '{');
    expect(readFranchiseSnapshot('bad')).toBeUndefined();
  });

  it('keeps the file name to safe characters', () => {
    writeFranchiseSnapshot('../escape', {
      syncedAt: '',
      libraryId: '4',
      franchises: [],
    });
    expect(fs.existsSync(path.join(os.tmpdir(), 'escape.json'))).toBe(false);
    expect(readFranchiseSnapshot('../escape')).toBeDefined();
  });
});

describe('mergeFranchiseSnapshots', () => {
  it('joins linked libraries: a movie owned in either counts as owned', () => {
    const hd = buildFranchiseSnapshot(
      '1',
      new Map([[crow.franchiseId, crow]]),
      new Set([9888]),
      new Set([9495]),
      new Date('2026-12-22T00:00:00Z')
    );
    const uhd = buildFranchiseSnapshot(
      '2',
      new Map([
        [crow.franchiseId, crow],
        [alien.franchiseId, alien],
      ]),
      new Set(),
      new Set([9496]),
      new Date('2026-12-23T00:00:00Z')
    );

    const merged = mergeFranchiseSnapshots([hd, uhd]);

    expect(merged.syncedAt).toBe('2026-12-23T00:00:00.000Z');
    expect(merged.franchises.map((f) => f.name)).toEqual([
      'Alien Collection',
      'The Crow Collection',
    ]);
    const merger = merged.franchises[1];
    expect(merger.hasCollection).toBe(true);
    expect(merger.movies.map((m) => [m.id, m.owned])).toEqual([
      [9495, true],
      [9496, true],
    ]);
    // The source snapshot is not changed by the merge
    expect(hd.franchises[0].movies[1].owned).toBe(false);
  });

  it('is empty before the first sync', () => {
    expect(mergeFranchiseSnapshots([])).toEqual({
      syncedAt: undefined,
      franchises: [],
    });
  });
});
