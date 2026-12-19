import type { CollectionFormConfig } from '@app/types/collections';
import { describe, expect, it } from 'vitest';
import { collectionSortTitleResetBody } from './resetSortTitleBody';

describe('collectionSortTitleResetBody', () => {
  const config = {
    id: 'c1',
    name: 'Test',
    libraryId: '1',
    libraryIds: ['1', '2'],
    libraryNames: ['Movies', 'Films'],
    sortTitleOverride: 'abc',
    groupSortTitleOptIn: true,
  } as unknown as CollectionFormConfig;

  it('drops the stored library selection', () => {
    const body = collectionSortTitleResetBody(config);
    expect(body.libraryIds).toBeUndefined();
    expect(body.libraryNames).toBeUndefined();
  });

  it('keeps identity and clears the sort title', () => {
    const body = collectionSortTitleResetBody(config);
    expect(body.id).toBe('c1');
    expect(body.name).toBe('Test');
    expect(body.libraryId).toBe('1');
    expect(body.sortTitleOverride).toBe('');
    expect(body.groupSortTitleOptIn).toBe(false);
  });
});
