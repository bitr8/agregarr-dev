import { CollectionMetadata } from '@server/entity/CollectionMetadata';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ ds: undefined as unknown }));

vi.mock('@server/datasource', () => ({
  getRepository: (entity: typeof CollectionMetadata) =>
    (db.ds as DataSource).getRepository(entity),
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn() },
}));

import metadataTrackingService from './MetadataTrackingService';

describe('recorded poster file', () => {
  let ds: DataSource;

  beforeAll(async () => {
    ds = new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [CollectionMetadata],
    });
    await ds.initialize();
    db.ds = ds;
  });

  afterAll(() => ds.destroy());

  const storedFile = async (ratingKey: string) =>
    (
      await ds
        .getRepository(CollectionMetadata)
        .findOneByOrFail({ plexCollectionRatingKey: ratingKey })
    ).posterLocalPath;

  it('stores the filename of a custom poster', async () => {
    await metadataTrackingService.recordPosterApplication(
      'custom',
      'custom.jpg',
      '/upload/1',
      { posterLocalPath: 'custom.jpg' }
    );

    expect(await storedFile('custom')).toBe('custom.jpg');
  });

  it('clears the filename when a generated poster replaces it', async () => {
    await metadataTrackingService.recordPosterApplication(
      'replaced',
      'custom.jpg',
      '/upload/1',
      { posterLocalPath: 'custom.jpg' }
    );
    await metadataTrackingService.recordPosterApplication(
      'replaced',
      'generated-hash',
      '/upload/2'
    );

    expect(await storedFile('replaced')).toBeNull();
  });

  it('clears the filename when asked to', async () => {
    await metadataTrackingService.updatePosterLocalPath('asked', 'custom.jpg');
    await metadataTrackingService.updatePosterLocalPath('asked', null);

    expect(await storedFile('asked')).toBeNull();
  });
});
