import { AddLayerOverrides1796000000000 } from '@server/migration/1796000000000-AddLayerOverrides';
import { DataSource } from 'typeorm';
import { expect, it } from 'vitest';

it('AddLayerOverrides gives existing libraries none, and keeps saved ones when run again', async () => {
  const dataSource = new DataSource({ type: 'sqlite', database: ':memory:' });
  await dataSource.initialize();
  await dataSource.query(
    `CREATE TABLE "overlay_library_config" ("id" integer PRIMARY KEY)`
  );
  await dataSource.query(`INSERT INTO "overlay_library_config" VALUES (1)`);
  const runner = dataSource.createQueryRunner();
  const migration = new AddLayerOverrides1796000000000();
  const read = async () =>
    (await dataSource.query(`SELECT * FROM "overlay_library_config"`))[0]
      .layerOverrides;

  await migration.up(runner);
  expect(await read()).toBe('[]');

  await dataSource.query(
    `UPDATE "overlay_library_config" SET "layerOverrides" = '[1]'`
  );
  await migration.up(runner);
  expect(await read()).toBe('[1]');

  await runner.release();
  await dataSource.destroy();
});
