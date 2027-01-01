import {
  closeDb,
  db,
  makeConfig,
  makeTemplate,
  openDb,
  readConfig,
} from '@server/lib/overlays/overlaySets/testDb';
import { presetTemplateService } from '@server/lib/overlays/PresetTemplates';
import express from 'express';
import * as OpenApiValidator from 'express-openapi-validator';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@server/datasource', async () => {
  const { db } = await import('@server/lib/overlays/overlaySets/testDb');
  return { getRepository: (target: never) => db.ds.getRepository(target) };
});
vi.mock('@server/lib/settings', () => ({ getSettings: () => ({}) }));
vi.mock('@server/lib/overlayApplication', () => ({ default: {} }));
vi.mock('@server/lib/overlays/OverlayLibraryService', () => ({
  overlayLibraryService: {},
}));
vi.mock('@server/middleware/auth', () => ({
  isAuthenticated:
    () => (req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { id: 1 };
      next();
    },
}));

const OFF = { season: 'off' } as const;
let server: Server;
let base: string;

beforeEach(async () => {
  await openDb();
  const { default: router } = await import('./overlayLibraryConfigs');
  const app = express();
  app.use(express.json());
  app.use(
    OpenApiValidator.middleware({
      apiSpec: path.resolve(process.cwd(), 'agregarr-api.yml'),
      validateRequests: true,
      validateSecurity: false,
    })
  );
  app.use('/api/v1/overlay-library-configs', router);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${
    (server.address() as AddressInfo).port
  }/api/v1/overlay-library-configs`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closeDb();
});

const save = (body: object) =>
  fetch(`${base}/2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      libraryName: 'Shows',
      mediaType: 'show',
      enabledOverlays: [],
      ...body,
    }),
  });
const stored = async () => (await readConfig('2'))?.layerOverrides;

describe('saving layer overrides', () => {
  it('only touches them when the request has the field', async () => {
    const overrides = [{ templateId: 1, targets: OFF }];
    expect((await save({ layerOverrides: overrides })).status).toBe(200);
    expect(await stored()).toEqual(overrides);

    // An older script or a stale tab
    expect((await save({ libraryName: 'Renamed' })).status).toBe(200);
    expect((await readConfig('2'))?.libraryName).toBe('Renamed');
    expect(await stored()).toEqual(overrides);

    expect((await save({ layerOverrides: [] })).status).toBe(200);
    expect(await stored()).toEqual([]);
  });

  it('stores a movie library’s choices for main only', async () => {
    await save({
      mediaType: 'movie',
      layerOverrides: [{ templateId: 1, targets: { main: 'off', ...OFF } }],
    });
    expect(await stored()).toEqual([
      { templateId: 1, targets: { main: 'off' } },
    ]);
  });

  it('starts a new library with none', async () => {
    await save({});
    expect(await stored()).toEqual([]);
  });

  it.each([{ templateId: 1, targets: OFF }, null])(
    'the API spec rejects anything but a list (%o)',
    async (layerOverrides) => {
      expect((await save({ layerOverrides })).status).toBe(400);
    }
  );
});

it('a stored null still loads every library', async () => {
  await makeConfig('1', {});
  await makeConfig('2', {});
  await db.ds.query(
    `UPDATE "overlay_library_config" SET "layerOverrides" = 'null' WHERE "libraryId" = '2'`
  );

  const res = await fetch(base);
  expect(res.status).toBe(200);
  const { configs } = (await res.json()) as { configs: unknown[] };
  expect(configs).toHaveLength(2);
});

describe('overrides of layers that are gone', () => {
  it('loading a library clears them, even when its enabled layers are intact', async () => {
    const kept = await makeTemplate('kept');
    await makeConfig('2', {
      enabledOverlays: [{ templateId: kept.id, enabled: true, layerOrder: 0 }],
      layerOverrides: [
        { templateId: kept.id, targets: OFF },
        { templateId: 999, targets: OFF },
      ],
    });

    expect((await fetch(`${base}/2`)).status).toBe(200);

    expect(await stored()).toEqual([{ templateId: kept.id, targets: OFF }]);
  });

  it('dropping an old preset clears them', async () => {
    const old = await makeTemplate('No longer shipped', [], true);
    const own = await makeTemplate('own');
    await makeConfig('2', {
      layerOverrides: [old, own].map(({ id }) => ({
        templateId: id,
        targets: OFF,
      })),
    });

    await presetTemplateService.createPresetTemplates();

    expect(await stored()).toEqual([{ templateId: own.id, targets: OFF }]);
  });
});
