import axios from 'axios';
import express from 'express';
import session from 'express-session';
import fs from 'fs';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({ main: { apiKey: 'k', allowedPlexUserIds: [] } }),
}));
vi.mock('@server/datasource', () => ({
  getRepository: () => ({
    findOne: async ({ where }: { where: { id: number } }) =>
      where.id === 1 ? { id: 1 } : null,
  }),
}));

import { checkUser } from './auth';
import { authedStatic } from './authedStatic';

describe('authedStatic with the real session middleware', () => {
  let server: Server;
  let baseURL: string;
  let dir: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-'));
    fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
    const sessionMiddleware = session({
      name: 'agregarr.sid',
      secret: 'test',
      resave: false,
      saveUninitialized: false,
    });
    const app = express();
    app.get('/login', sessionMiddleware, (req, res) => {
      req.session.userId = 1;
      res.send('ok');
    });
    app.use('/files', ...authedStatic(sessionMiddleware, dir));
    app.use(
      '/files-year',
      ...authedStatic(sessionMiddleware, dir, { maxAgeSeconds: 31536000 })
    );
    app.use('/api', sessionMiddleware, checkUser);
    server = await new Promise<Server>((resolve) => {
      const l = app.listen(0, '127.0.0.1', () => resolve(l));
    });
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((e) => (e ? reject(e) : resolve()))
    );
    fs.rmSync(dir, { recursive: true });
  });

  it('serves a file to a signed-in cookie with private caching', async () => {
    const login = await axios.get(`${baseURL}/login`);
    const cookie = String(login.headers['set-cookie']?.[0]).split(';')[0];
    const res = await axios.get(`${baseURL}/files-year/a.txt`, {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(200);
    expect(res.data).toBe('hello');
    expect(res.headers['cache-control']).toBe('private, max-age=31536000');
  });

  it('refuses a request without a cookie', async () => {
    const res = await axios.get(`${baseURL}/files/a.txt`, {
      validateStatus: () => true,
    });
    expect(res.status).toBe(403);
  });
});
