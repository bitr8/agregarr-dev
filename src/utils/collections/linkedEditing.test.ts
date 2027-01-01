import { describe, expect, it } from 'vitest';
import { prepareLinkedConfigForEditing } from './collectionUtils';
import { withoutLibrarySelection } from './linkingHandlers';

const config = (extra: Record<string, unknown> = {}) => ({
  id: 'c1',
  libraryId: '1',
  libraryName: 'Movies',
  ...extra,
});

describe('library selection shown and sent for a collection', () => {
  it('an unlinked collection shows only its own library, not a stale stored selection', () => {
    const stale = config({ libraryIds: ['1', '2'], libraryNames: ['Movies'] });
    const prepared = prepareLinkedConfigForEditing(stale, [stale]);
    expect(prepared.libraryIds).toBeUndefined();
    expect(prepared.libraryNames).toBeUndefined();
    expect(prepared.libraryId).toBe('1');
  });

  it('a linked collection shows every library in its group', () => {
    const a = config({ isLinked: true, linkId: 4, libraryIds: ['1'] });
    const b = {
      ...config({ isLinked: true, linkId: 4 }),
      id: 'c2',
      libraryId: '2',
      libraryName: 'Series',
    };
    expect(prepareLinkedConfigForEditing(a, [a, b]).libraryIds).toEqual([
      '1',
      '2',
    ]);
  });

  it('a link-state save carries no library selection', () => {
    const sent = JSON.parse(
      JSON.stringify(
        withoutLibrarySelection(
          config({ libraryIds: ['1', '2'], isLinked: false })
        )
      )
    );
    expect(sent).not.toHaveProperty('libraryIds');
    expect(sent).not.toHaveProperty('libraryNames');
    expect(sent.isLinked).toBe(false);
  });
});
