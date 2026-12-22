import {
  addTemplate,
  makeDataSource,
  newUuid,
  setFile,
  tileData,
  zipOf,
} from '@server/lib/overlays/overlaySets/testSupport';
import express from 'express';
import * as OpenApiValidator from 'express-openapi-validator';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import type { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const holder = vi.hoisted(() => ({ ds: null as unknown }));

vi.mock('@server/datasource', () => {
  const proxy = new Proxy(
    {},
    {
      get: (_t, key) => {
        const ds = holder.ds as Record<string | symbol, unknown>;
        const value = ds[key];
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(ds)
          : value;
      },
    }
  );
  return {
    default: proxy,
    getRepository: (e: unknown) =>
      (holder.ds as DataSource).getRepository(e as never),
  };
});
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    plex: { collectionConfigs: [] },
    main: { apiKey: '' },
  }),
}));
vi.mock('@server/middleware/auth', () => ({
  isAuthenticated: () => (_q: unknown, _s: unknown, next: () => void) => next(),
  checkUser: (_q: unknown, _s: unknown, next: () => void) => next(),
}));

const authed = (init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: { 'x-api-key': 'test', ...(init.headers as Record<string, string>) },
});

describe('overlay set routes', () => {
  let server: Server;
  let base: string;
  let ds: DataSource;

  beforeAll(async () => {
    ds = await makeDataSource();
    holder.ds = ds;
    const { default: setsRouter } = await import('./overlaySets');
    const { default: uploadsRouter } = await import('./uploads');
    const app = express();
    app.use(express.json());
    app.use(
      OpenApiValidator.middleware({
        apiSpec: path.resolve(process.cwd(), 'agregarr-api.yml'),
        validateRequests: true,
        ignorePaths: /\/uploads\//,
      })
    );
    app.use('/api/v1/overlay-sets', setsRouter);
    app.use('/api/v1/uploads', uploadsRouter);
    app.use(
      (
        err: { status?: number; message?: string },
        _req: express.Request,
        res: express.Response,
        next: express.NextFunction
      ) => {
        void next;
        res
          .status(err.status ?? 500)
          .json({ validator: true, message: err.message });
      }
    );
    await new Promise<void>((resolve) => {
      server = app.listen(0, resolve);
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await ds.destroy();
  });

  it('GET /overlay-sets is routed through the validator', async () => {
    const res = await fetch(`${base}/overlay-sets`, authed());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sets: [] });
  });

  it('GET /overlay-sets/export/prefill is routed through the validator', async () => {
    const res = await fetch(
      `${base}/overlay-sets/export/prefill?templateIds=999`,
      authed()
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Template not found' });
  });

  it.each(['998,999', '998%2C999'])(
    'prefill accepts a list of template ids (%s)',
    async (ids) => {
      const res = await fetch(
        `${base}/overlay-sets/export/prefill?templateIds=${ids}`,
        authed()
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Template not found' });
    }
  );

  it('POST /overlay-sets/export is routed through the validator', async () => {
    const res = await fetch(
      `${base}/overlay-sets/export`,
      authed({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'X',
          members: [
            { templateId: 999, mediaTypes: ['movie'], defaultEnabled: true },
          ],
        }),
      })
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Template not found' });
  });

  it('exports a zip, and only then records the set', async () => {
    const t = await addTemplate(ds, 'Route Tpl', tileData('#123123'));
    const res = await fetch(
      `${base}/overlay-sets/export`,
      authed({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Route Set',
          members: [
            { templateId: t.id, mediaTypes: ['movie'], defaultEnabled: true },
          ],
        }),
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toContain(
      'route-set.overlayset.zip'
    );
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(0, 2).toString()).toBe('PK');
    await vi.waitFor(async () => {
      const list = await (await fetch(`${base}/overlay-sets`, authed())).json();
      expect(list.sets[0]).toMatchObject({
        name: 'Route Set',
        revision: 1,
        memberCount: 1,
      });
    });
  });

  const form = (zip: Buffer, fields: Record<string, string> = {}) => {
    const body = new FormData();
    body.set('file', new Blob([new Uint8Array(zip)]), 'x.overlayset.zip');
    for (const [k, v] of Object.entries(fields)) body.set(k, v);
    return body;
  };

  it('inspect then import over multipart', async () => {
    const zip = await setFile({
      uuid: newUuid(),
      revision: 1,
      templates: [{ key: 'a', name: 'Alpha', fill: '#abcabc' }],
    });
    const inspected = await (
      await fetch(`${base}/uploads/overlay-set/inspect`, {
        method: 'POST',
        body: form(zip),
      })
    ).json();
    expect(inspected).toMatchObject({
      kind: 'set',
      direction: 'new',
      installedRevision: null,
      assetCount: 0,
      missingFonts: [],
      collections: [],
      rows: [{ key: 'a', name: 'Alpha', status: 'new', templateId: null }],
    });
    const imported = await fetch(`${base}/uploads/overlay-set/import`, {
      method: 'POST',
      body: form(zip, {
        choices: JSON.stringify({ expectManifestHash: inspected.manifestHash }),
      }),
    });
    expect(imported.status).toBe(200);
    expect(await imported.json()).toMatchObject({
      set: { name: 'Test Set', revision: 1 },
      rows: [{ key: 'a', outcome: 'created' }],
      newOnReimport: false,
    });
  });

  it('inspect maps errors to codes and statuses', async () => {
    const notOverlay = await fetch(`${base}/uploads/overlay-set/inspect`, {
      method: 'POST',
      body: form(await zipOf({ 'x.txt': 'x' })),
    });
    expect(notOverlay.status).toBe(400);
    expect(await notOverlay.json()).toEqual({
      code: 'NOT_OVERLAY_FILE',
      error: "This file isn't an overlay template or overlay set.",
    });

    const template = await fetch(`${base}/uploads/overlay-set/inspect`, {
      method: 'POST',
      body: form(await zipOf({ 'template.json': '{}' })),
    });
    expect(await template.json()).toEqual({ kind: 'template' });

    const newer = await fetch(`${base}/uploads/overlay-set/inspect`, {
      method: 'POST',
      body: form(
        await setFile({
          uuid: newUuid(),
          revision: 1,
          templates: [{ key: 'a' }],
          mutate: (m) => {
            m.formatVersion = 3;
          },
        })
      ),
    });
    expect(newer.status).toBe(400);
    expect((await newer.json()).code).toBe('NEWER_FORMAT');

    const wrong = await fetch(`${base}/uploads/overlay-set/inspect`, {
      method: 'POST',
      body: form(
        await setFile({
          uuid: newUuid(),
          name: 'Elsewhere',
          revision: 1,
          templates: [{ key: 'a' }],
        }),
        { expectSetUuid: newUuid() }
      ),
    });
    expect(wrong.status).toBe(409);
    expect((await wrong.json()).code).toBe('WRONG_SET');
  });

  it.each([
    ['GET', '/overlay-sets/nope/apply/1/preview?disableOthers=1', undefined],
    ['POST', '/overlay-sets/nope/apply/1', { disableOthers: true }],
    [
      'POST',
      '/overlay-sets/nope/remove',
      { mode: 'uninstall', templates: 'keep' },
    ],
  ])('%s %s reaches the set service', async (method, url, body) => {
    const res = await fetch(
      `${base}${url}`,
      authed({
        method,
        headers: { 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('SET_NOT_FOUND');
  });

  it('rejects a malformed remove body', async () => {
    const res = await fetch(
      `${base}/overlay-sets/nope/remove`,
      authed({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'uninstall', templates: 'shred' }),
      })
    );
    expect(res.status).toBe(400);
  });
});
