import { describe, expect, it, vi } from 'vitest';
import type { PlexLibraryItem } from './plexapi';
import PlexAPI from './plexapi';

type Page = { totalSize?: number; Metadata?: PlexLibraryItem[] };

const item = (ratingKey: string) => ({ ratingKey } as PlexLibraryItem);

const call = (
  pages: Page[],
  options?: { pageSize?: number; onTruncated?: () => void }
) => {
  const query = vi.fn();
  for (const page of pages) {
    query.mockResolvedValueOnce({ MediaContainer: page });
  }
  return (
    PlexAPI.prototype.getLibraryItemsByType as (
      this: { plexClient: { query: typeof query } },
      libraryId: string,
      type: number,
      options?: { pageSize?: number; onTruncated?: () => void }
    ) => Promise<PlexLibraryItem[]>
  ).call({ plexClient: { query } }, '1', 4, options);
};

describe('getLibraryItemsByType truncation callback', () => {
  it('fires when an empty page arrives before totalSize is reached', async () => {
    const onTruncated = vi.fn();
    const items = await call(
      [{ totalSize: 5, Metadata: [item('a'), item('b')] }, { totalSize: 5 }],
      { onTruncated }
    );
    expect(items).toHaveLength(2);
    expect(onTruncated).toHaveBeenCalledTimes(1);
  });

  it('does not fire for a complete listing', async () => {
    const onTruncated = vi.fn();
    await call(
      [
        { totalSize: 3, Metadata: [item('a'), item('b')] },
        { totalSize: 3, Metadata: [item('c')] },
      ],
      { onTruncated }
    );
    expect(onTruncated).not.toHaveBeenCalled();
  });

  it('does not fire for an empty library', async () => {
    const onTruncated = vi.fn();
    const items = await call([{ totalSize: 0 }], { onTruncated });
    expect(items).toEqual([]);
    expect(onTruncated).not.toHaveBeenCalled();
  });

  it('fires when totalSize changes between pages', async () => {
    const onTruncated = vi.fn();
    await call(
      [
        { totalSize: 4, Metadata: [item('a'), item('b')] },
        { totalSize: 3, Metadata: [item('d')] },
      ],
      { pageSize: 2, onTruncated }
    );
    expect(onTruncated).toHaveBeenCalled();
  });

  it('fires when a full page arrives without totalSize', async () => {
    const onTruncated = vi.fn();
    await call([{ Metadata: [item('a'), item('b')] }], {
      pageSize: 2,
      onTruncated,
    });
    expect(onTruncated).toHaveBeenCalled();
  });
});
