import {
  closeDb,
  makeConfig,
  makeTemplate,
  openDb,
} from '@server/lib/overlays/overlaySets/testDb';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@server/datasource', async () => {
  const { db } = await import('@server/lib/overlays/overlaySets/testDb');
  return { getRepository: (target: never) => db.ds.getRepository(target) };
});
vi.mock('@server/lib/settings', () => ({ getSettings: () => ({}) }));
vi.mock('@server/lib/overlays/OverlayLibraryService', () => ({
  overlayLibraryService: {},
}));
vi.mock('@server/lib/collections/core/CollectionUtilities', () => ({
  getAdminUser: () => Promise.resolve({ plexToken: 'token' }),
}));
vi.mock('@server/api/plexapi', () => ({
  default: class {
    getMetadata = () =>
      Promise.resolve({
        ratingKey: '20',
        type: 'season',
        title: 'Season 1',
        librarySectionID: '2',
        librarySectionTitle: 'Shows',
      });
  },
}));

let server: Server;

beforeEach(async () => {
  await openDb();
  const { default: router } = await import('./overlayTest');
  const app = express();
  app.use(express.json());
  app.use(router);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closeDb();
});

const testSeason = async (tag: string, season?: 'on' | 'off') => {
  const { id } = await makeTemplate('layer', [tag]);
  await makeConfig('2', {
    enabledOverlays: [{ templateId: id, enabled: true, layerOrder: 0 }],
    layerOverrides: season ? [{ templateId: id, targets: { season } }] : [],
  });
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ratingKey: '20' }),
  });
  return ((await res.json()) as { error?: string }).error ?? '';
};

it.each([
  ['target:season', undefined, true],
  ['target:season', 'off', false],
  ['target:main', undefined, false],
  ['target:main', 'on', true],
] as const)(
  'the Test route: a %s layer with season %s draws on a season: %s',
  async (tag, season, draws) => {
    const error = await testSeason(tag, season);
    // A layer that draws goes on to render, which these mocks don't support
    if (draws) expect(error).toBe('Failed to test overlay');
    else expect(error).toMatch(/No enabled templates target season/);
  }
);
