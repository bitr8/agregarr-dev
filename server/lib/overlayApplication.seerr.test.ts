import { beforeEach, expect, it, vi } from 'vitest';

const { applyOverlaysToLibrary, seerrForJob, fetchSeerr } = vi.hoisted(() => {
  const fetchSeerr = vi.fn();
  return {
    fetchSeerr,
    applyOverlaysToLibrary: vi.fn(() => Promise.resolve()),
    seerrForJob: vi.fn(() => fetchSeerr),
  };
});

vi.mock('@server/datasource', () => ({
  getRepository: () => ({
    find: () =>
      Promise.resolve(
        ['1', '2'].map((libraryId) => ({
          libraryId,
          libraryName: `Library ${libraryId}`,
          mediaType: 'movie',
          fullSyncTargets: ['main'],
          enabledOverlays: [{ templateId: 1, enabled: true }],
        }))
      ),
  }),
}));
vi.mock('@server/lib/posterizarrTrigger', () => ({
  default: { busy: false },
}));
vi.mock('@server/lib/overlays/PlexBasePosterDownloadJob', () => ({
  plexBasePosterDownloadJob: { running: false },
}));
vi.mock('@server/lib/overlaysQuickSync', () => ({
  default: { status: { running: false } },
}));
vi.mock('@server/lib/collectionsSync', () => ({
  default: { status: { running: false } },
}));
vi.mock('@server/lib/metadata/MetadataTrackingService', () => ({
  default: { getLibraryKeysWithSeasonOverlays: () => Promise.resolve([]) },
}));
vi.mock('@server/lib/overlays/OverlayLibraryService', () => ({
  overlayLibraryService: {
    getAllRunningLibraries: () => [],
    beginOutcomeRun: () => undefined,
    maintainerrForJob: () => vi.fn(),
    seerrForJob,
    applyOverlaysToLibrary,
  },
}));

import overlayApplication from './overlayApplication';

beforeEach(() => vi.clearAllMocks());

it('builds one Seerr fetch for the whole job and gives it to every library', async () => {
  await overlayApplication.run();

  expect(applyOverlaysToLibrary).toHaveBeenCalledTimes(2);
  expect(seerrForJob).toHaveBeenCalledTimes(1);
  for (const call of applyOverlaysToLibrary.mock.calls as unknown[][]) {
    expect(call[3]).toBe(fetchSeerr);
  }
});
