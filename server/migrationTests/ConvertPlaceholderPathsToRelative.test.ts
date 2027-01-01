import { PlaceholderItem } from '@server/entity/PlaceholderItem';
import { ConvertPlaceholderPathsToRelative1765135349247 } from '@server/migration/1765135349247-ConvertPlaceholderPathsToRelative';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let dataSource: DataSource;
vi.mock('@server/datasource', () => ({
  getRepository: (entity: never) => dataSource.getRepository(entity),
}));

describe('ConvertPlaceholderPathsToRelative migration', () => {
  beforeEach(async () => {
    dataSource = new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [PlaceholderItem],
    });
    await dataSource.initialize();
    await dataSource.query(
      `CREATE TABLE "coming_soon_item" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "configId" varchar NOT NULL, "mediaType" varchar NOT NULL, "tmdbId" integer NOT NULL, "tvdbId" integer, "title" varchar NOT NULL, "year" integer, "source" varchar NOT NULL, "placeholderPath" varchar NOT NULL, "plexRatingKey" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')))`
    );
    await dataSource.query(
      `INSERT INTO "coming_soon_item" ("configId", "mediaType", "tmdbId", "title", "source", "placeholderPath") VALUES
       ('c', 'movie', 1, 'Movie', 's', '/mnt/e/data/media/movies/Movie (2025)/file.mp4'),
       ('c', 'tv', 2, 'Show', 's', '/mnt/e/data/media/tv/Show (2025)/Season 00/file.mp4'),
       ('c', 'movie', 3, 'Done', 's', 'Done (2025)/file.mp4')`
    );
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  it('converts absolute paths on a pre-edition-columns schema', async () => {
    const runner = dataSource.createQueryRunner();
    await new ConvertPlaceholderPathsToRelative1765135349247().up(runner);
    await runner.release();

    const rows = await dataSource.query(
      `SELECT "placeholderPath" FROM "coming_soon_item" ORDER BY "id"`
    );
    expect(
      rows.map((r: { placeholderPath: string }) => r.placeholderPath)
    ).toEqual([
      'Movie (2025)/file.mp4',
      'Show (2025)/Season 00/file.mp4',
      'Done (2025)/file.mp4',
    ]);
  });
});
