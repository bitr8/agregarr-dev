import { describe, expect, it } from 'vitest';
import {
  fetchPreviewPosters,
  shouldShowPreviewLoading,
} from './previewPosters';

const base = { isPreviewSelected: true, isLoading: false, posterUrlCount: 0 };

describe('shouldShowPreviewLoading', () => {
  it('spins while posters are pending', () => {
    expect(shouldShowPreviewLoading(base)).toBe(true);
  });

  it('stops spinning once the fetch failed or came back empty', () => {
    expect(shouldShowPreviewLoading({ ...base, settled: true })).toBe(false);
  });

  it('still spins while images load after the fetch', () => {
    expect(
      shouldShowPreviewLoading({
        ...base,
        settled: true,
        isLoading: true,
        posterUrlCount: 3,
      })
    ).toBe(true);
  });

  it('does not spin with no preview selected', () => {
    expect(
      shouldShowPreviewLoading({ ...base, isPreviewSelected: false })
    ).toBe(false);
  });
});

describe('fetchPreviewPosters', () => {
  it('rejects on a non-ok response', async () => {
    const f = (async () => ({
      ok: false,
      status: 404,
    })) as unknown as typeof fetch;
    await expect(fetchPreviewPosters('/x', f)).rejects.toThrow('HTTP 404');
  });

  it('rejects on a network error', async () => {
    const f = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    await expect(fetchPreviewPosters('/x', f)).rejects.toThrow('offline');
  });

  it('returns urls and total on success', async () => {
    const f = (async () => ({
      ok: true,
      json: async () => ({ posterUrls: ['a'], totalItems: 5 }),
    })) as unknown as typeof fetch;
    await expect(fetchPreviewPosters('/x', f)).resolves.toEqual({
      posterUrls: ['a'],
      totalItems: 5,
    });
  });
});
