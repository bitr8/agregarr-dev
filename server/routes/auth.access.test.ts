import axios from 'axios';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const OWNER = { id: 1, plexId: 100, email: 'owner@example.test' };
const ALLOWED = { id: 2, plexId: 200, email: 'allowed@example.test' };
const STRANGER = { id: 3, plexId: 300, email: 'other@example.test' };

const state = vi.hoisted(() => ({
  main: { apiKey: 'k', locale: 'en', allowedPlexUserIds: [] as number[] },
  users: [] as {
    id: number;
    plexId?: number;
    email: string;
    filter: () => object;
  }[],
  account: { id: 0, email: '' },
  hasServerAccess: true,
  saved: [] as unknown[],
  regenerated: 0,
}));

vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    main: state.main,
    updateAdminPlexInfo: vi.fn(),
  }),
}));
vi.mock('@server/api/plextv', () => ({
  default: class {
    getUser = async () => ({ ...state.account, username: 'u', title: 'u' });
    checkUserAccess = async () => state.hasServerAccess;
  },
}));
vi.mock('@server/datasource', () => ({
  getRepository: () => ({
    count: async () => state.users.length,
    findOne: async ({ where }: { where: { id: number } }) =>
      state.users.find((u) => u.id === where.id) ?? null,
    findOneOrFail: async ({ where }: { where: { id: number } }) => {
      const u = state.users.find((x) => x.id === where.id);
      if (!u) throw new Error('missing');
      return u;
    },
    save: async (u: { id?: number }) => {
      state.saved.push(u);
      u.id = u.id ?? 99;
      return u;
    },
    createQueryBuilder: () => {
      let byEmail = false;
      let nullOnly = false;
      const qb = {
        where: (sql: string) => {
          byEmail = sql.includes('email');
          return qb;
        },
        andWhere: (sql: string) => {
          nullOnly = sql.includes('IS NULL');
          return qb;
        },
        getOne: async () =>
          state.users.find((u) =>
            byEmail
              ? u.email === state.account.email.toLowerCase() &&
                (!nullOnly || !u.plexId)
              : u.plexId === state.account.id
          ) ?? null,
      };
      return qb;
    },
  }),
}));
vi.mock('@server/entity/User', () => ({
  User: class {
    constructor(init: object) {
      Object.assign(this, init);
    }
    filter() {
      return { ...this };
    }
  },
}));

import { clearAccessCache } from '@server/lib/userAccess';
import { checkUser, isAuthenticated } from '@server/middleware/auth';
import authRoutes from './auth';
import userRoutes from './user';

describe('sign-in access', () => {
  let server: Server;
  let baseURL: string;
  let sessionUserId: number | undefined;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { session: object }).session = {
        userId: sessionUserId,
        regenerate(cb: (e?: Error) => void) {
          state.regenerated += 1;
          cb();
        },
      };
      next();
    });
    app.use(checkUser);
    app.use('/auth', authRoutes);
    app.use('/user', userRoutes);
    app.get('/protected', isAuthenticated(), (_req, res) =>
      res.json({ ok: true })
    );
    app.use(
      (
        err: { status?: number; message?: string },
        _req: express.Request,
        res: express.Response,
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        _next: express.NextFunction
      ) => res.status(err.status ?? 500).json({ message: err.message })
    );
    server = await new Promise<Server>((resolve) => {
      const l = app.listen(0, '127.0.0.1', () => resolve(l));
    });
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((e) => (e ? reject(e) : resolve()))
    );
  });

  beforeEach(() => {
    state.main.allowedPlexUserIds = [];
    state.users = [OWNER, ALLOWED].map((u) => ({
      ...u,
      filter() {
        return { id: u.id };
      },
    }));
    state.hasServerAccess = true;
    state.saved = [];
    state.regenerated = 0;
    clearAccessCache();
    sessionUserId = undefined;
  });

  const signIn = (u: { plexId: number; email: string }) => {
    state.account = { id: u.plexId, email: u.email };
    return axios.post(
      `${baseURL}/auth/plex`,
      { authToken: 't' },
      { validateStatus: () => true }
    );
  };

  it('signs the owner in with an empty allow-list', async () => {
    const res = await signIn(OWNER);
    expect(res.status).toBe(200);
  });

  it('refuses a non-owner Plex user with server access who is not allowed', async () => {
    const res = await signIn(STRANGER);
    expect(res.status).toBe(403);
    expect(state.saved).toHaveLength(0);
  });

  it('refuses an already-imported non-owner user who is not allowed', async () => {
    const res = await signIn(ALLOWED);
    expect(res.status).toBe(403);
  });

  it('signs in an allowed user, creating the row if needed', async () => {
    state.main.allowedPlexUserIds = [STRANGER.plexId];
    const res = await signIn(STRANGER);
    expect(res.status).toBe(200);
    expect(state.saved).toHaveLength(1);
  });

  it('still requires Plex server access for an allowed user', async () => {
    state.main.allowedPlexUserIds = [STRANGER.plexId];
    state.hasServerAccess = false;
    const res = await signIn(STRANGER);
    expect(res.status).toBe(403);
  });

  it('drops the session of an existing non-owner user not on the allow-list', async () => {
    sessionUserId = ALLOWED.id;
    const res = await axios.get(`${baseURL}/protected`, {
      validateStatus: () => true,
    });
    expect(res.status).toBe(403);
  });

  it('keeps the session of an allowed user and of the owner', async () => {
    state.main.allowedPlexUserIds = [ALLOWED.plexId];
    sessionUserId = ALLOWED.id;
    expect((await axios.get(`${baseURL}/protected`)).status).toBe(200);
    sessionUserId = OWNER.id;
    state.main.allowedPlexUserIds = [];
    expect((await axios.get(`${baseURL}/protected`)).status).toBe(200);
  });

  it('API key acts as the owner, but not as a non-allowed user', async () => {
    const headers = { 'X-API-Key': 'k' };
    expect((await axios.get(`${baseURL}/protected`, { headers })).status).toBe(
      200
    );
    const res = await axios.get(`${baseURL}/protected`, {
      headers: { ...headers, 'X-API-User': String(ALLOWED.id) },
      validateStatus: () => true,
    });
    expect(res.status).toBe(403);
    const bad = await axios.get(`${baseURL}/protected`, {
      headers: { 'X-API-Key': 'wrong' },
      validateStatus: () => true,
    });
    expect(bad.status).toBe(403);
  });

  it('regenerates the session on successful sign-in only', async () => {
    expect((await signIn(OWNER)).status).toBe(200);
    expect(state.regenerated).toBe(1);
    expect((await signIn(STRANGER)).status).toBe(403);
    expect(state.regenerated).toBe(1);
  });

  it('drops an allowed user whose Plex share was revoked, after the cache expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      state.main.allowedPlexUserIds = [ALLOWED.plexId];
      sessionUserId = ALLOWED.id;
      expect((await axios.get(`${baseURL}/protected`)).status).toBe(200);
      state.hasServerAccess = false;
      expect((await axios.get(`${baseURL}/protected`)).status).toBe(200);
      vi.setSystemTime(Date.now() + 61 * 60 * 1000);
      const res = await axios.get(`${baseURL}/protected`, {
        validateStatus: () => true,
      });
      expect(res.status).toBe(403);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let an allowed user take over the owner via email', async () => {
    state.main.allowedPlexUserIds = [ALLOWED.plexId, 300];
    sessionUserId = ALLOWED.id;
    const owner = state.users[0];
    const edit = await axios.post(
      `${baseURL}/user/${OWNER.id}/settings/main`,
      { email: 'x@example.test' },
      { validateStatus: () => true }
    );
    expect(edit.status).toBe(403);
    owner.email = OWNER.email;
    sessionUserId = undefined;
    const login = await signIn({ plexId: 300, email: OWNER.email });
    expect(login.data.id).not.toBe(OWNER.id);
    expect(owner.plexId).toBe(OWNER.plexId);
  });

  it('never rebinds a row that already has a different Plex id', async () => {
    state.users[0].plexId = 100;
    state.main.allowedPlexUserIds = [300];
    await signIn({ plexId: 300, email: OWNER.email });
    expect(state.users[0].plexId).toBe(100);
  });
});
