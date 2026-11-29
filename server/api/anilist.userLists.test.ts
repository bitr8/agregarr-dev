import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const chunkResponse = (names: string[], count: number, hasNext: boolean) => ({
  ok: true,
  status: 200,
  json: async () => ({
    data: {
      MediaListCollection: {
        hasNextChunk: hasNext,
        lists: names.map((name) => ({
          name,
          entries: Array.from({ length: count }, (_, i) => ({
            media: { id: i },
          })),
        })),
      },
    },
  }),
});

describe('getUserCustomLists', () => {
  it('follows chunks and merges entries of the same list', async () => {
    mockFetch
      .mockResolvedValueOnce(chunkResponse(['Favs'], 500, true))
      .mockResolvedValueOnce(chunkResponse(['Favs'], 120, false));

    const { getUserCustomLists } = await import('./anilist');
    const lists = await getUserCustomLists('someone');

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(lists).toHaveLength(1);
    expect(lists[0].entries).toHaveLength(620);
    const second = JSON.parse(mockFetch.mock.calls[1][1].body);
    expect(second.variables.chunk).toBe(2);
  });
});
