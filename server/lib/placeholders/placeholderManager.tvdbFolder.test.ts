import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  enabled: false,
  editions: false,
  idType: undefined as 'tvdb' | 'tmdb' | undefined,
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    main: {
      placeholderFolderTvdbId: state.enabled,
      placeholderFolderTvIdType: state.idType,
      placeholderEditions: state.editions,
    },
  }),
}));
vi.mock('@server/lib/plexVersion', () => ({
  plexSupportsTvEditions: () => state.editions,
}));

import {
  createPlaceholder,
  resolvePlaceholderPaths,
  scanForMarkerFiles,
  wantsTvFolderId,
} from './placeholderManager';

let base: string;
let lib: string;
let trailer: string;

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'ph-tvdb-'));
  lib = path.join(base, 'lib');
  trailer = path.join(base, 'trailer.mp4');
  await fs.mkdir(lib);
  await fs.writeFile(trailer, 'x');
  state.enabled = false;
  state.editions = false;
  state.idType = undefined;
});

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

const show = (extra: Record<string, unknown> = {}) => ({
  tmdbId: 42,
  tvdbId: 12345,
  title: 'Some Show',
  year: 2025,
  mediaType: 'tv' as const,
  libraryPath: '/lib',
  ...extra,
});

describe('tv placeholder folder tvdb hint', () => {
  it('hint on builds Title (Year) {tvdb-ID}, hint off is the legacy path', () => {
    const on = resolvePlaceholderPaths(show({ tvFolderId: 'tvdb' }));
    const off = resolvePlaceholderPaths(show());
    expect(on.folderName).toBe('Some Show (2025) {tvdb-12345}');
    expect(on.destinationPath).toBe(
      path.join(
        '/lib',
        'Some Show (2025) {tvdb-12345}',
        'Season 00',
        'S00E00.Trailer.mp4'
      )
    );
    expect(off.folderName).toBe('Some Show (2025)');
  });

  it('puts the id before the edition suffix', () => {
    state.editions = true;
    const on = resolvePlaceholderPaths(show({ tvFolderId: 'tvdb' }));
    expect(on.folderName).toBe(
      'Some Show (2025) {tvdb-12345} {edition-Trailer}'
    );
  });

  it('a Sonarr folder name wins verbatim, hint ignored', () => {
    const r = resolvePlaceholderPaths(
      show({ tvFolderId: 'tvdb', sonarrFolderName: 'Some Show (2025) [x]' })
    );
    expect(r.folderName).toBe('Some Show (2025) [x]');
  });

  it('no tvdb id keeps the title/year fallback', () => {
    const r = resolvePlaceholderPaths(
      show({ tvFolderId: 'tvdb', tvdbId: undefined })
    );
    expect(r.folderName).toBe('Some Show (2025)');
  });

  it('setting off, nothing on disk: no hint', async () => {
    expect(await wantsTvFolderId(show({ libraryPath: lib }))).toBeUndefined();
  });

  it('setting on, nothing on disk: hint', async () => {
    state.enabled = true;
    expect(await wantsTvFolderId(show({ libraryPath: lib }))).toBe('tvdb');
  });

  it('never hints for movies, Sonarr-named shows or shows without an id', async () => {
    state.enabled = true;
    expect(
      await wantsTvFolderId(show({ libraryPath: lib, mediaType: 'movie' }))
    ).toBeUndefined();
    expect(
      await wantsTvFolderId(show({ libraryPath: lib, sonarrFolderName: 'S' }))
    ).toBeUndefined();
    expect(
      await wantsTvFolderId(show({ libraryPath: lib, tvdbId: undefined }))
    ).toBeUndefined();
  });

  it('toggle on: an existing legacy placeholder keeps its folder', async () => {
    const opts = show({ libraryPath: lib });
    await createPlaceholder({ ...opts, trailerPath: trailer });
    state.enabled = true;
    expect(await wantsTvFolderId(opts)).toBeUndefined();
  });

  it('toggle off: an existing hinted placeholder keeps its folder', async () => {
    state.enabled = true;
    const opts = show({ libraryPath: lib });
    const hint = await wantsTvFolderId(opts);
    await createPlaceholder({
      ...opts,
      tvFolderId: hint,
      trailerPath: trailer,
    });
    state.enabled = false;
    expect(await wantsTvFolderId(opts)).toBe('tvdb');
  });

  it('a legacy folder owned by a different show does not block the hint', async () => {
    state.enabled = true;
    const other = show({ libraryPath: lib, tmdbId: 777, tvdbId: 888 });
    await createPlaceholder({ ...other, trailerPath: trailer });
    await fs.writeFile(trailer, 'x');
    expect(await wantsTvFolderId(show({ libraryPath: lib }))).toBe('tvdb');
  });

  it('a legacy folder with a matching marker keeps the legacy form', async () => {
    state.enabled = true;
    const opts = show({ libraryPath: lib });
    await createPlaceholder({ ...opts, trailerPath: trailer });
    expect(await wantsTvFolderId(opts)).toBeUndefined();
  });

  it('a legacy marker with the same tvdb id keeps legacy even if the tmdb id differs', async () => {
    state.enabled = true;
    const opts = show({ libraryPath: lib });
    await createPlaceholder({ ...opts, trailerPath: trailer });
    await fs.writeFile(
      path.join(lib, 'Some Show (2025)', 'Season 00', '.comingsoon'),
      JSON.stringify({ title: 'Some Show', tmdbId: 99, tvdbId: 12345 })
    );
    expect(await wantsTvFolderId({ ...opts, tmdbId: 42 })).toBeUndefined();
  });

  it('a legacy folder with an unreadable marker keeps the legacy form', async () => {
    state.enabled = true;
    const opts = show({ libraryPath: lib });
    await createPlaceholder({ ...opts, trailerPath: trailer });
    await fs.writeFile(
      path.join(lib, 'Some Show (2025)', 'Season 00', '.comingsoon'),
      'not json'
    );
    expect(await wantsTvFolderId(opts)).toBeUndefined();
  });

  it('setting on, legacy existence check errors: falls back to legacy', async () => {
    state.enabled = true;
    await fs.writeFile(path.join(lib, 'Some Show (2025)'), 'x');
    expect(await wantsTvFolderId(show({ libraryPath: lib }))).toBeUndefined();
  });

  it('marker scan finds hinted and legacy folders side by side', async () => {
    const a = show({ libraryPath: lib });
    const b = show({
      libraryPath: lib,
      tmdbId: 43,
      tvdbId: 999,
      title: 'Other',
    });
    await createPlaceholder({ ...a, trailerPath: trailer });
    await fs.writeFile(trailer, 'x');
    await createPlaceholder({
      ...b,
      tvFolderId: 'tvdb',
      trailerPath: trailer,
    });

    const markers = await scanForMarkerFiles(lib);
    expect(
      markers
        .map((m) => path.basename(path.dirname(path.dirname(m.filePath))))
        .sort()
    ).toEqual(['Other (2025) {tvdb-999}', 'Some Show (2025)']);
    for (const m of markers) {
      await expect(fs.access(m.placeholderPath)).resolves.toBeUndefined();
    }
  });
});

describe('tv placeholder folder tmdb hint', () => {
  it('tmdb builds Title (Year) {tmdb-ID} before the edition suffix', () => {
    state.editions = true;
    const r = resolvePlaceholderPaths(show({ tvFolderId: 'tmdb' }));
    expect(r.folderName).toBe('Some Show (2025) {tmdb-42} {edition-Trailer}');
  });

  it('a Sonarr folder name wins over tmdb too', () => {
    const r = resolvePlaceholderPaths(
      show({ tvFolderId: 'tmdb', sonarrFolderName: 'Some Show (2025) [x]' })
    );
    expect(r.folderName).toBe('Some Show (2025) [x]');
  });

  it('setting on with tmdb chosen: tmdb hint', async () => {
    state.enabled = true;
    state.idType = 'tmdb';
    expect(await wantsTvFolderId(show({ libraryPath: lib }))).toBe('tmdb');
  });

  it('tmdb chosen works for a show with no tvdb id', async () => {
    state.enabled = true;
    state.idType = 'tmdb';
    expect(
      await wantsTvFolderId(show({ libraryPath: lib, tvdbId: undefined }))
    ).toBe('tmdb');
  });

  it('tmdb chosen but setting off: no hint', async () => {
    state.idType = 'tmdb';
    expect(await wantsTvFolderId(show({ libraryPath: lib }))).toBeUndefined();
  });

  it('switching tvdb to tmdb keeps an existing tvdb folder', async () => {
    state.enabled = true;
    const opts = show({ libraryPath: lib });
    await createPlaceholder({
      ...opts,
      tvFolderId: await wantsTvFolderId(opts),
      trailerPath: trailer,
    });
    state.idType = 'tmdb';
    expect(await wantsTvFolderId(opts)).toBe('tvdb');
  });

  it('switching tmdb to tvdb or off keeps an existing tmdb folder', async () => {
    state.enabled = true;
    state.idType = 'tmdb';
    const opts = show({ libraryPath: lib });
    await createPlaceholder({
      ...opts,
      tvFolderId: await wantsTvFolderId(opts),
      trailerPath: trailer,
    });
    await expect(
      fs.access(path.join(lib, 'Some Show (2025) {tmdb-42}', 'Season 00'))
    ).resolves.toBeUndefined();
    state.idType = 'tvdb';
    expect(await wantsTvFolderId(opts)).toBe('tmdb');
    state.enabled = false;
    expect(await wantsTvFolderId(opts)).toBe('tmdb');
  });

  it('tmdb chosen: an existing legacy placeholder keeps its folder', async () => {
    const opts = show({ libraryPath: lib });
    await createPlaceholder({ ...opts, trailerPath: trailer });
    state.enabled = true;
    state.idType = 'tmdb';
    expect(await wantsTvFolderId(opts)).toBeUndefined();
  });

  it('tmdb chosen: a legacy folder marked with a tvdb id still matches a show that has none', async () => {
    const opts = show({ libraryPath: lib });
    await createPlaceholder({ ...opts, trailerPath: trailer });
    state.enabled = true;
    state.idType = 'tmdb';
    expect(
      await wantsTvFolderId({ ...opts, tvdbId: undefined })
    ).toBeUndefined();
  });

  it('a failed tvdb probe does not hide an existing tmdb folder', async () => {
    state.enabled = true;
    state.idType = 'tmdb';
    const opts = show({ libraryPath: lib });
    await createPlaceholder({
      ...opts,
      tvFolderId: 'tmdb',
      trailerPath: trailer,
    });
    await fs.writeFile(path.join(lib, 'Some Show (2025) {tvdb-12345}'), 'x');
    expect(await wantsTvFolderId(opts)).toBe('tmdb');
  });
});
