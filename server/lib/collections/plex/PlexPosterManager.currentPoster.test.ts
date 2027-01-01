import type PlexAPI from '@server/api/plexapi';
import PlexPosterManager from '@server/lib/collections/plex/PlexPosterManager';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({ plex: { useSsl: false, ip: 'plex', port: 32400 } }),
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const manager = (posters: unknown[], item?: Record<string, unknown>) => {
  const query = vi.fn(async (path: string) => ({
    MediaContainer: {
      Metadata: path.endsWith('/posters') ? posters : item ? [item] : [],
    },
  }));
  const posterManager = new PlexPosterManager({
    plexClient: { query },
    plexToken: 'tok',
  } as unknown as PlexAPI);
  return { posterManager, query };
};

describe('PlexPosterManager.getCurrentPosterUrl', () => {
  it('returns the selected poster without consulting the item thumb', async () => {
    const { posterManager, query } = manager(
      [
        { thumb: '/library/metadata/7/file?url=metadata%3A%2F%2Fposters%2Fa' },
        {
          thumb: '/library/metadata/7/file?url=upload%3A%2F%2Fposters%2Fb',
          selected: true,
        },
      ],
      { thumb: '/library/metadata/7/thumb/111' }
    );

    await expect(posterManager.getCurrentPosterUrl('7')).resolves.toBe(
      'http://plex:32400/library/metadata/7/file?url=upload%3A%2F%2Fposters%2Fb&X-Plex-Token=tok'
    );
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("falls back to the item's own thumb when nothing is selected", async () => {
    const { posterManager } = manager(
      [{ thumb: '/library/metadata/7/file?url=metadata%3A%2F%2Fposters%2Fa' }],
      {
        thumb: '/library/metadata/7/thumb/111',
        parentThumb: '/library/metadata/3/thumb/222',
      }
    );

    await expect(posterManager.getCurrentPosterUrl('7')).resolves.toBe(
      'http://plex:32400/library/metadata/7/thumb/111?X-Plex-Token=tok'
    );
  });

  it('returns null when nothing is selected and the item has no thumb', async () => {
    const { posterManager } = manager([], {
      parentThumb: '/library/metadata/3/thumb/222',
    });

    await expect(posterManager.getCurrentPosterUrl('7')).resolves.toBeNull();
  });

  it('returns null when the item metadata query throws', async () => {
    const { posterManager, query } = manager([]);
    query.mockImplementation(async (path: string) => {
      if (path.endsWith('/posters')) {
        return { MediaContainer: { Metadata: [] } };
      }
      throw new Error('plex down');
    });

    await expect(posterManager.getCurrentPosterUrl('7')).resolves.toBeNull();
  });

  it('throws a failed lookup when asked to', async () => {
    const { posterManager, query } = manager([]);
    query.mockRejectedValue(new Error('ETIMEDOUT'));

    await expect(
      posterManager.getCurrentPosterUrl('7', { throwOnError: true })
    ).rejects.toThrow('ETIMEDOUT');
  });

  it('returns null without querying the item when the fallback is disabled', async () => {
    const { posterManager, query } = manager([], {
      thumb: '/library/metadata/7/thumb/111',
    });

    await expect(
      posterManager.getCurrentPosterUrl('7', { allowThumbFallback: false })
    ).resolves.toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a sibling rating key thumb', '/library/metadata/70/thumb/123'],
    ['a parent show thumb', '/library/metadata/3/thumb/222'],
    ['a collection composite', '/library/collections/7/composite/333'],
  ])('does not fall back to %s', async (_label, thumb) => {
    const { posterManager } = manager([], { thumb });

    await expect(posterManager.getCurrentPosterUrl('7')).resolves.toBeNull();
  });
});
