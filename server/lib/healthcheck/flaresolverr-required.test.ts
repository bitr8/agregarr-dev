import axios from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ settings: undefined as unknown }));

// Fall back to real settings: TemplateEngine calls getSettings() at import time
vi.mock('@server/lib/settings', async (importOriginal) => {
  const actual = (await importOriginal()) as { getSettings: () => unknown };
  return {
    ...actual,
    getSettings: () => state.settings ?? actual.getSettings(),
  };
});

vi.mock('axios', () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

import { CloudflareSolver } from '@server/lib/collections/utils/CloudflareSolver';
import {
  connectionFlareSolverrCheck,
  flareSolverrRequiredCheck,
} from '@server/lib/healthcheck';

const mockGet = vi.mocked(axios.get);

const settingsWith = (
  configs: Record<string, unknown>[],
  cloudflareSolvers?: { id: string; name: string; url: string }[]
) => ({
  main: { cloudflareSolvers },
  plex: { collectionConfigs: configs },
});

const solverOne = {
  id: 'a',
  name: 'FlareSolverr',
  url: 'http://solver-a:8191',
};
const solverTwo = { id: 'b', name: 'Byparr', url: 'http://solver-b:8191' };

describe('flareSolverrRequiredCheck', () => {
  it('skips when no networks configs exist', async () => {
    state.settings = settingsWith([{ type: 'trakt' }, { type: 'letterboxd' }]);
    expect((await flareSolverrRequiredCheck.run()).status).toBe('skipped');
  });

  it('errors when a networks config exists without any solver', async () => {
    state.settings = settingsWith([{ type: 'networks' }]);
    const result = await flareSolverrRequiredCheck.run();
    expect(result.status).toBe('error');
    expect(result.message).toContain('Byparr');
  });

  it('errors when the solver list is empty', async () => {
    state.settings = settingsWith([{ type: 'networks' }], []);
    expect((await flareSolverrRequiredCheck.run()).status).toBe('error');
  });

  it('errors when entries exist but none has a URL', async () => {
    state.settings = settingsWith(
      [{ type: 'networks' }],
      [{ id: 'a', name: 'Empty', url: '' }]
    );
    expect((await flareSolverrRequiredCheck.run()).status).toBe('error');
  });

  it('detects networks sources inside multi-source configs', async () => {
    state.settings = settingsWith([
      {
        type: 'multi-source',
        sources: [{ type: 'trakt' }, { type: 'networks' }],
      },
    ]);
    expect((await flareSolverrRequiredCheck.run()).status).toBe('error');
  });

  it('still requires the solver for missing-flagged configs', async () => {
    state.settings = settingsWith([{ type: 'networks', missing: true }]);
    expect((await flareSolverrRequiredCheck.run()).status).toBe('error');
  });

  it('passes when a solver is configured', async () => {
    state.settings = settingsWith([{ type: 'networks' }], [solverOne]);
    expect((await flareSolverrRequiredCheck.run()).status).toBe('ok');
  });
});

describe('connectionFlareSolverrCheck', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips when no solvers are configured', async () => {
    state.settings = settingsWith([]);
    expect((await connectionFlareSolverrCheck.run()).status).toBe('skipped');
    state.settings = settingsWith([], []);
    expect((await connectionFlareSolverrCheck.run()).status).toBe('skipped');
  });

  it('reports ok with a count when all solvers respond', async () => {
    state.settings = settingsWith([], [solverOne, solverTwo]);
    mockGet.mockResolvedValue({ data: {} });
    const result = await connectionFlareSolverrCheck.run();
    expect(result.status).toBe('ok');
    expect(result.message).toContain('2/2');
  });

  it('warns naming the dead instance when only some fail', async () => {
    state.settings = settingsWith([], [solverOne, solverTwo]);
    mockGet
      .mockResolvedValueOnce({ data: {} })
      .mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const result = await connectionFlareSolverrCheck.run();
    expect(result.status).toBe('warning');
    expect(result.message).toContain('Byparr');
    expect(result.message).not.toContain("'FlareSolverr'");
  });

  it('errors when every solver is unreachable', async () => {
    state.settings = settingsWith([], [solverOne, solverTwo]);
    mockGet.mockRejectedValue(new Error('ECONNREFUSED'));
    const result = await connectionFlareSolverrCheck.run();
    expect(result.status).toBe('error');
    expect(result.message).toContain('FlareSolverr');
    expect(result.message).toContain('Byparr');
  });

  const timeoutErr = () =>
    Object.assign(new Error('timeout of 10000ms exceeded'), {
      code: 'ECONNABORTED',
    });
  const mockPost = vi.mocked(axios.post);

  // Starts a real solve on `instanceUrl` that stays in flight until released
  const startSolve = (instanceUrl: string, page: string) => {
    let release!: (err: Error) => void;
    mockPost.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          release = reject;
        })
    );
    const solve = CloudflareSolver.fetchPage(page).catch(() => undefined);
    return async () => {
      release(new Error('solve failed'));
      await solve;
    };
  };

  it('does not retry a timeout', async () => {
    state.settings = settingsWith([], [solverOne]);
    mockGet.mockReset();
    mockGet.mockRejectedValue(timeoutErr());
    const result = await connectionFlareSolverrCheck.run();
    expect(result.status).toBe('error');
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('reports busy, not unreachable, when the probed solver is mid-solve', async () => {
    state.settings = settingsWith([], [solverOne]);
    mockGet.mockReset();
    mockGet.mockRejectedValue(timeoutErr());
    const finish = startSolve(solverOne.url, 'https://busy-a.example/');
    const result = await connectionFlareSolverrCheck.run();
    await finish();
    expect(result.status).toBe('ok');
    expect(result.message).toContain('busy');
  });

  it('a solve on solver A does not mask a dead solver B', async () => {
    state.settings = settingsWith([], [solverOne, solverTwo]);
    mockGet.mockReset();
    mockGet.mockRejectedValue(timeoutErr());
    const finish = startSolve(solverOne.url + '/', 'https://busy-b.example/');
    const result = await connectionFlareSolverrCheck.run();
    await finish();
    expect(result.status).toBe('warning');
    expect(result.message).toContain('Byparr');
    expect(result.message).not.toContain("'FlareSolverr'");
  });

  it('clears the in-flight entry after a rejected solve', async () => {
    state.settings = settingsWith([], [solverOne]);
    const finish = startSolve(solverOne.url, 'https://busy-c.example/');
    expect(CloudflareSolver.isSolving(solverOne.url)).toBe(true);
    await finish();
    expect(CloudflareSolver.isSolving(solverOne.url)).toBe(false);
    mockGet.mockReset();
    mockGet.mockRejectedValue(timeoutErr());
    expect((await connectionFlareSolverrCheck.run()).status).toBe('error');
  });
});

describe('flareSolverrRequiredCheck FlixPatrol block', () => {
  const mockPost = vi.mocked(axios.post);
  // Solver backoff is static state: a fresh instance per test keeps fetches reaching the mock
  let n = 0;
  const useFreshSolver = () =>
    (state.settings = settingsWith(
      [{ type: 'networks' }],
      [{ id: `fp${++n}`, name: 'Solver', url: `http://fp-${n}:8191` }]
    ));
  const fetchFp = (path: string) =>
    CloudflareSolver.fetchPage(`https://flixpatrol.com/${path}/`).catch(
      () => undefined
    );

  it('stays ok when the solver is only unreachable', async () => {
    useFreshSolver();
    mockPost.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    await fetchFp('unreachable');
    expect((await flareSolverrRequiredCheck.run()).status).toBe('ok');
  });

  it('stays ok on a 404 or a solver crash', async () => {
    useFreshSolver();
    mockPost.mockResolvedValueOnce({
      data: { status: 'ok', solution: { status: 404, response: '<html/>' } },
    });
    await fetchFp('missing-slug');
    useFreshSolver();
    mockPost.mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 500'), {
        response: { status: 500, data: { message: 'Error: Chrome crashed' } },
      })
    );
    await fetchFp('crashed');
    expect((await flareSolverrRequiredCheck.run()).status).toBe('ok');
  });

  it('errors when the solver reports a Cloudflare challenge failure', async () => {
    useFreshSolver();
    mockPost.mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 500'), {
        response: {
          status: 500,
          data: {
            message: 'Error solving the challenge. Timeout after 60.0 seconds.',
          },
        },
      })
    );
    await fetchFp('challenge-timeout');
    expect((await flareSolverrRequiredCheck.run()).status).toBe('error');
  });

  it('clears once a later fetch succeeds', async () => {
    useFreshSolver();
    mockPost.mockResolvedValueOnce({
      data: {
        status: 'ok',
        solution: {
          status: 200,
          response: '<html><title>Top 10</title></html>',
        },
      },
    });
    await fetchFp('recovered');
    expect((await flareSolverrRequiredCheck.run()).status).toBe('ok');
  });

  it('suggests another solver before a VPN when Cloudflare refused the page', async () => {
    useFreshSolver();
    mockPost.mockResolvedValueOnce({
      data: { status: 'ok', solution: { status: 403, response: '<html/>' } },
    });
    await fetchFp('blocked');
    const result = await flareSolverrRequiredCheck.run();
    expect(result.status).toBe('error');
    expect(result.message).toMatch(/Trawl.*every sync fails.*VPN/);
    expect(result.message).toContain('MDBList');
  });
});
