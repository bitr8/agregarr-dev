import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({
  main: {} as { lastOverlaysQuickSyncAt?: string },
  plex: { libraries: [] as { key: string; name: string; type: string }[] },
  load() {
    return this;
  },
  save: vi.fn(),
}));
const cfg = vi.hoisted(() => ({ configs: [] as Record<string, unknown>[] }));
const plex = vi.hoisted(() => ({ getRecentlyAddedByType: vi.fn() }));
const applyOverlays = vi.hoisted(() => vi.fn());

vi.mock('@server/lib/settings', () => ({ getSettings: () => settings }));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/entity/MediaItemMetadata', () => ({
  MediaItemMetadata: class {},
}));
vi.mock('@server/entity/OverlayLibraryConfig', () => ({
  OverlayLibraryConfig: class {},
}));
vi.mock('@server/datasource', () => {
  const query = {
    select: () => query,
    where: () => query,
    getMany: async () => [],
  };
  return {
    getRepository: () => ({
      find: async () => cfg.configs,
      createQueryBuilder: () => query,
    }),
  };
});
vi.mock('@server/api/plexapi', () => ({
  default: class {
    getStatus = async () => true;
    getRecentlyAddedByType = plex.getRecentlyAddedByType;
  },
}));
vi.mock('@server/lib/overlays/placeholderSeasons', () => ({
  partitionPlaceholderSeasons: vi.fn(),
  plexPlaceholderShowResolver: vi.fn(),
}));
vi.mock('@server/lib/collections/core/CollectionUtilities', () => ({
  getAdminUser: async () => ({ plexToken: 'token' }),
}));
vi.mock('@server/lib/overlays/PlexBasePosterDownloadJob', () => ({
  plexBasePosterDownloadJob: { running: false },
}));
vi.mock('@server/lib/overlayApplication', () => ({
  default: { status: { running: false } },
}));
vi.mock('@server/lib/overlays/OverlayLibraryService', () => ({
  overlayLibraryService: {
    applyOverlaysToCollectionItems: applyOverlays,
    maintainerrForJob: () => vi.fn(),
    seerrForJob: () => vi.fn(),
  },
}));

import overlaysQuickSync from './overlaysQuickSync';

const START = Date.parse('2026-12-01T12:00:00.000Z');
const PREVIOUS = '2026-12-01T11:00:00.000Z';
const SAVED = new Date(START - 1000).toISOString();
const DAY = 24 * 60 * 60 * 1000;
const addLibrary = (key: string) => {
  settings.plex.libraries.push({ key, name: `Lib ${key}`, type: 'movie' });
  cfg.configs.push({
    libraryId: key,
    libraryName: `Lib ${key}`,
    mediaType: 'movie',
    enabledOverlays: [{ templateId: 1, enabled: true, layerOrder: 0 }],
    quickSyncTargets: ['main'],
  });
};
// The service reports each item through onItemComplete instead of throwing
const reportItem = (outcome: string, transient?: boolean) =>
  applyOverlays.mockImplementationOnce(async (items, _libraryId, options) =>
    options.onItemComplete(outcome, items[0], undefined, transient)
  );

describe('overlaysQuickSync watermark', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    settings.main = { lastOverlaysQuickSyncAt: PREVIOUS };
    settings.plex.libraries = [];
    settings.save.mockClear();
    cfg.configs = [];
    plex.getRecentlyAddedByType.mockReset();
    plex.getRecentlyAddedByType.mockResolvedValue([
      { ratingKey: '10', title: 'New movie', type: 'movie' },
    ]);
    applyOverlays.mockReset();
    // The run takes a minute
    applyOverlays.mockImplementation(async () => {
      vi.setSystemTime(START + 60_000);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves the run's start time, a second early, rather than its completion time", async () => {
    addLibrary('1');

    await overlaysQuickSync.run();

    expect(plex.getRecentlyAddedByType).toHaveBeenCalledWith(
      '1',
      { addedAt: Date.parse(PREVIOUS) },
      1
    );
    expect(settings.main.lastOverlaysQuickSyncAt).toBe(SAVED);
    expect(settings.save).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous timestamp when a library fails', async () => {
    addLibrary('1');
    addLibrary('2');
    plex.getRecentlyAddedByType.mockRejectedValueOnce(new Error('Plex 500'));

    await overlaysQuickSync.run();

    expect(applyOverlays).toHaveBeenCalledTimes(1);
    expect(settings.main.lastOverlaysQuickSyncAt).toBe(PREVIOUS);
  });

  it('keeps the previous timestamp when an item fails in a way worth retrying', async () => {
    addLibrary('1');
    reportItem('error', true);

    await overlaysQuickSync.run();

    expect(settings.main.lastOverlaysQuickSyncAt).toBe(PREVIOUS);
  });

  it('advances past an item that fails for good', async () => {
    addLibrary('1');
    reportItem('error');

    await overlaysQuickSync.run();

    expect(settings.main.lastOverlaysQuickSyncAt).toBe(SAVED);
  });

  it('keeps the previous timestamp when an item is skipped because a source failed', async () => {
    addLibrary('1');
    reportItem('skipped', true);

    await overlaysQuickSync.run();

    expect(settings.main.lastOverlaysQuickSyncAt).toBe(PREVIOUS);
  });

  it('advances past an item skipped because nothing changed', async () => {
    addLibrary('1');
    reportItem('skipped');

    await overlaysQuickSync.run();

    expect(settings.main.lastOverlaysQuickSyncAt).toBe(SAVED);
  });

  it('keeps the previous timestamp when the run is cancelled', async () => {
    addLibrary('1');
    addLibrary('2');
    applyOverlays.mockImplementationOnce(async () =>
      overlaysQuickSync.cancel()
    );

    await overlaysQuickSync.run();

    expect(applyOverlays).toHaveBeenCalledTimes(1);
    expect(settings.main.lastOverlaysQuickSyncAt).toBe(PREVIOUS);
  });

  it("pins a held first run's 24-hour window so it doesn't roll", async () => {
    settings.main = {};
    addLibrary('1');
    reportItem('skipped', true);

    await overlaysQuickSync.run();

    expect(settings.main.lastOverlaysQuickSyncAt).toBe(
      new Date(START - DAY).toISOString()
    );
  });

  it('never holds the timestamp more than a day behind the run', async () => {
    settings.main = {
      lastOverlaysQuickSyncAt: new Date(START - 3 * DAY).toISOString(),
    };
    addLibrary('1');
    reportItem('skipped', true);

    await overlaysQuickSync.run();

    expect(settings.main.lastOverlaysQuickSyncAt).toBe(
      new Date(START - DAY).toISOString()
    );
  });

  it('still advances when a configured library no longer exists in Plex settings', async () => {
    addLibrary('1');
    cfg.configs.push({ ...cfg.configs[0], libraryId: 'gone' });

    await overlaysQuickSync.run();

    expect(settings.main.lastOverlaysQuickSyncAt).toBe(SAVED);
  });
});
