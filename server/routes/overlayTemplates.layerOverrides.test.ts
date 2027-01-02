import {
  closeDb,
  makeTemplate,
  openDb,
} from '@server/lib/overlays/overlaySets/testDb';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const renderer = vi.hoisted(() => ({
  getPosterDimensions: vi.fn(async () => ({ width: 1000, height: 1500 })),
  renderOverlayElements: vi.fn(async () => []),
  compositeOverlays: vi.fn(async (poster: Buffer) => poster),
}));

vi.mock('@server/datasource', async () => {
  const { db } = await import('@server/lib/overlays/overlaySets/testDb');
  return { getRepository: (target: never) => db.ds.getRepository(target) };
});
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({}),
  getTmdbLanguage: () => Promise.resolve('en'),
}));
vi.mock('@server/lib/overlays/OverlayTemplateRenderer', () => ({
  overlayTemplateRenderer: renderer,
}));
vi.mock('@server/lib/overlays/overlayPreviewArtwork', () => ({
  createOverlayPreviewArtwork: (poster: Buffer) => Promise.resolve(poster),
}));
vi.mock('@server/lib/overlays/PresetTemplates', () => ({
  presetTemplateService: {},
}));
vi.mock('@server/middleware/auth', () => ({
  isAuthenticated: () => (_req: unknown, _res: unknown, next: () => void) =>
    next(),
}));
vi.mock('@server/api/themoviedb', () => ({
  default: class {
    getMovie = () => Promise.reject(new Error('offline'));
    getTvShow = this.getMovie;
  },
}));

let server: Server;

beforeEach(async () => {
  vi.clearAllMocks();
  await openDb();
  const { default: router } = await import('./overlayTemplates');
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

it.each([
  ['target:main', undefined, 1],
  ['target:main', 'off', 0],
  ['target:season', undefined, 0],
  ['target:season', 'on', 1],
] as const)(
  'the combined preview: a %s layer with main %s is drawn %i times',
  async (tag, main, times) => {
    const { id } = await makeTemplate('layer', [tag]);
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/combined-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        templateIds: [id],
        layerOverrides: main && [{ templateId: id, targets: { main } }],
      }),
    });
    expect(res.status).toBe(200);
    expect(renderer.renderOverlayElements).toHaveBeenCalledTimes(times);
  }
);
