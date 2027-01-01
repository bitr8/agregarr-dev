import express from 'express';
import fs from 'fs';
import type { Server } from 'http';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

process.env.CONFIG_DIRECTORY = fs.mkdtempSync(
  path.join(os.tmpdir(), 'agregarr-plexusers-')
);

const plexUsers = [
  { id: '11', title: 'Zed', username: 'zed', email: 'zed@example.test' },
  { id: '12', title: 'Kids', username: '', email: '' },
  { id: '13', title: 'Amy', username: 'amy', email: 'amy@example.test' },
].map((u) => ({ $: { ...u, thumb: '' } }));

vi.mock('@server/middleware/auth', () => ({
  isAuthenticated: () => (_q: unknown, _r: unknown, n: () => void) => n(),
}));

vi.mock('@server/api/plextv', () => ({
  default: class {
    getUsers = async () => ({ MediaContainer: { User: plexUsers } });
    checkUserAccess = async () => true;
  },
}));

vi.mock('@server/datasource', () => {
  const qb = {
    where: () => qb,
    orWhere: () => qb,
    getMany: async () => [],
  };
  return {
    getRepository: () => ({
      findOneOrFail: async () => ({ id: 1, plexToken: 't', plexId: 1 }),
      createQueryBuilder: () => qb,
    }),
  };
});

describe('GET /plex/users', () => {
  let server: Server;
  let base = '';
  beforeAll(async () => {
    const { default: settingsRoutes } = await import('./index');
    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { user: { id: 1 }, session: { userId: 1 } });
      next();
    });
    app.use('/', settingsRoutes);
    await new Promise<void>((r) => {
      server = app.listen(0, () => r());
    });
    base = `http://localhost:${(server.address() as { port: number }).port}`;
  }, 60_000);
  afterAll(() => server?.close());

  const titles = async (query: string) => {
    const r = await fetch(`${base}/plex/users${query}`);
    expect(r.status, await r.clone().text()).toBe(200);
    return ((await r.json()) as { title: string }[]).map((u) => u.title);
  };

  it('keeps managed users without an email when listing all', async () => {
    const all = await titles('?all=true');
    expect(all).toContain('Kids');
    expect(all).toContain('Amy');
    expect(all).toContain('Zed');
  });

  it('sorts the full list case-insensitively, falling back to title', async () => {
    const all = await titles('?all=true');
    expect(all.slice(1)).toEqual(['Amy', 'Kids', 'Zed']);
  });

  it('still requires an email for the import list', async () => {
    const importable = await titles('');
    expect(importable).not.toContain('Kids');
    expect(importable).toEqual(['Amy', 'Zed']);
  });
});
