import logger from '@server/logger';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TraktAPI from './trakt';

const httpError = (status: number) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data: {} },
  });

function authedApi() {
  const onTokenRefreshed = vi.fn();
  const api = new TraktAPI({
    clientId: 'client-id',
    clientSecret: 'client-secret',
    accessToken: 'old-access',
    refreshToken: 'old-refresh',
    tokenExpiresAt: Date.now() + 7 * 24 * 3600 * 1000,
    onTokenRefreshed,
  });
  return { api, onTokenRefreshed };
}

function mockGet(api: TraktAPI, ...results: (number | unknown[])[]) {
  const get = vi.fn();
  for (const r of results) {
    if (typeof r === 'number') get.mockRejectedValueOnce(httpError(r));
    else get.mockResolvedValueOnce({ data: r, headers: {} });
  }
  (api as unknown as { axios: { get: typeof get } }).axios.get = get;
  return get;
}

function mockRefresh(outcome: 'ok' | number) {
  const post = vi.spyOn(axios, 'post');
  if (outcome === 'ok') {
    post.mockResolvedValue({
      data: {
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 604800,
      },
    });
  } else {
    post.mockRejectedValue(httpError(outcome));
  }
  return post;
}

afterEach(() => vi.restoreAllMocks());

describe('TraktAPI request auth retry', () => {
  it('does not refresh the token when Trakt answers 403', async () => {
    const { api, onTokenRefreshed } = authedApi();
    const get = mockGet(api, 403);
    const post = mockRefresh('ok');

    await expect(api.getTrending('movies')).rejects.toMatchObject({
      response: { status: 403 },
    });
    expect(get).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    expect(onTokenRefreshed).not.toHaveBeenCalled();
  });

  it('refreshes once on 401 and retries with the new token', async () => {
    const { api, onTokenRefreshed } = authedApi();
    const get = mockGet(api, 401, [{ movie: { title: 'A' } }]);
    const post = mockRefresh('ok');

    await expect(api.getTrending('movies')).resolves.toHaveLength(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'old-refresh',
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(onTokenRefreshed).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
      })
    );
  });

  it('reports a failed refresh and rethrows the original 401', async () => {
    const { api } = authedApi();
    const get = mockGet(api, 401);
    mockRefresh(400);
    const warn = vi.spyOn(logger, 'warn');

    await expect(api.getTrending('movies')).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(get).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'Trakt token refresh failed during request',
      expect.objectContaining({ error: expect.stringContaining('400') })
    );
  });

  it('does not blame the refresh when the retried request fails', async () => {
    const { api } = authedApi();
    mockGet(api, 401, 404);
    mockRefresh('ok');
    const warn = vi.spyOn(logger, 'warn');

    await expect(api.getTrending('movies')).rejects.toMatchObject({
      response: { status: 404 },
    });
    expect(warn).not.toHaveBeenCalledWith(
      'Trakt token refresh failed during request',
      expect.anything()
    );
  });
});
