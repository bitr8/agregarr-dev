import type {
  CollectionFormConfig,
  PreExistingCollectionConfig,
} from '@app/types/collections';
import { describe, expect, it } from 'vitest';
import {
  collectionSortTitleResetBody,
  preExistingSortTitleResetBody,
} from './resetSortTitleBody';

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

describe('preExistingSortTitleResetBody', () => {
  const row = {
    id: 'p1',
    name: 'Pre',
    libraryId: '1',
    collectionRatingKey: '123',
    excludeFromOrdering: false,
  } as unknown as PreExistingCollectionConfig;

  it('skips a row that became excluded', () => {
    expect(
      preExistingSortTitleResetBody({ ...row, excludeFromOrdering: true })
    ).toBeUndefined();
  });

  it('skips a row without a Plex key', () => {
    expect(
      preExistingSortTitleResetBody({ ...row, collectionRatingKey: '' })
    ).toBeUndefined();
  });

  it('omits the exclusion flag and keeps identity', () => {
    const body = preExistingSortTitleResetBody(row);
    expect(body).toBeDefined();
    expect(body?.resetSortTitle).toBe(true);
    expect(body?.excludeFromOrdering).toBeUndefined();
    expect(body?.id).toBe('p1');
    expect(body?.collectionRatingKey).toBe('123');
    expect(body?.name).toBe('Pre');
    expect(body?.libraryId).toBe('1');
  });
});
