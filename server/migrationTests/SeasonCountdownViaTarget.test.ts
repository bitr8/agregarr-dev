import { SeasonCountdownViaTarget1796000000000 } from '@server/migration/1796000000000-SeasonCountdownViaTarget';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('SeasonCountdownViaTarget migration', () => {
  let dataSource: DataSource;

  const countdown = JSON.stringify({
    sections: [{ rules: [{ field: 'daysUntilAction', operator: 'gte' }] }],
  });
  const overlays = (...ids: number[]) =>
    JSON.stringify(
      ids.map((templateId) => ({ templateId, enabled: true, layerOrder: 0 }))
    );

  const library = (
    id: number,
    toggle: 0 | 1,
    fullSyncTargets: string,
    enabledOverlays: string,
    mediaType = 'show'
  ) =>
    dataSource.query(
      `INSERT INTO "overlay_library_config" ("id","mediaType","enabledOverlays","fullSyncTargets","quickSyncTargets","enableMaintainerrSeasonOverlays") VALUES (?,?,?,?,'["main"]',?)`,
      [id, mediaType, enabledOverlays, fullSyncTargets, toggle]
    );
  const template = (
    id: number,
    condition: string | null,
    tags: string | null
  ) =>
    dataSource.query(
      `INSERT INTO "overlay_template" ("id","templateData","applicationCondition","tags") VALUES (?,'{}',?,?)`,
      [id, condition, tags]
    );
  const run = async (direction: 'up' | 'down' = 'up') => {
    const runner = dataSource.createQueryRunner();
    await new SeasonCountdownViaTarget1796000000000()[direction](runner);
    await runner.release();
  };
  const targets = async (id: number) =>
    (
      await dataSource.query(
        `SELECT "fullSyncTargets","quickSyncTargets" FROM "overlay_library_config" WHERE "id" = ?`,
        [id]
      )
    )[0];
  const tags = async (id: number) =>
    (
      await dataSource.query(
        `SELECT "tags" FROM "overlay_template" WHERE "id" = ?`,
        [id]
      )
    )[0].tags;
  const toggles = () =>
    dataSource.query(
      `SELECT "id", "enableMaintainerrSeasonOverlays" AS "toggle" FROM "overlay_library_config" ORDER BY "id"`
    );

  beforeEach(async () => {
    dataSource = new DataSource({ type: 'sqlite', database: ':memory:' });
    await dataSource.initialize();
    await dataSource.query(
      `CREATE TABLE "overlay_library_config" ("id" integer PRIMARY KEY, "mediaType" varchar NOT NULL, "enabledOverlays" text NOT NULL, "fullSyncTargets" text NOT NULL, "quickSyncTargets" text NOT NULL, "enableMaintainerrSeasonOverlays" boolean NOT NULL DEFAULT 0)`
    );
    await dataSource.query(
      `CREATE TABLE "overlay_template" ("id" integer PRIMARY KEY, "templateData" text NOT NULL, "applicationCondition" text, "tags" text)`
    );
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  it('carries a toggled-on library over to the season target', async () => {
    await template(1, countdown, null);
    await template(2, countdown, '["Status","target:main"]');
    await template(3, null, '["Ratings"]');
    await library(1, 1, '["main","episode"]', overlays(1, 2, 3));

    await run();

    expect(await targets(1)).toEqual({
      fullSyncTargets: '["main","season","episode"]',
      quickSyncTargets: '["main"]',
    });
    // An untagged template is a main template; it must stay one.
    expect(await tags(1)).toBe('["target:main","target:season"]');
    expect(await tags(2)).toBe('["Status","target:main","target:season"]');
    expect(await tags(3)).toBe('["Ratings"]');
    // The column and its value stay, so an older build can still read the table.
    expect(await toggles()).toEqual([{ id: 1, toggle: 1 }]);
  });

  it('leaves existing season targets and season-tagged templates as they are', async () => {
    await template(1, countdown, '["target:season"]');
    await library(1, 1, '["season"]', overlays(1));

    await run();

    expect((await targets(1)).fullSyncTargets).toBe('["season"]');
    expect(await tags(1)).toBe('["target:season"]');
  });

  it('touches nothing for a library with the toggle off, a disabled full sync, or a disabled template', async () => {
    await template(1, countdown, null);
    await template(2, countdown, null);
    await library(1, 0, '["main"]', overlays(1));
    await library(2, 1, '[]', overlays(1));
    await library(
      3,
      1,
      '["main"]',
      JSON.stringify([{ templateId: 2, enabled: false, layerOrder: 0 }])
    );

    await run();

    expect((await targets(1)).fullSyncTargets).toBe('["main"]');
    expect((await targets(2)).fullSyncTargets).toBe('[]');
    expect((await targets(3)).fullSyncTargets).toBe('["main","season"]');
    expect(await tags(1)).toBeNull();
    expect(await tags(2)).toBeNull();
    expect(await toggles()).toEqual([
      { id: 1, toggle: 0 },
      { id: 2, toggle: 1 },
      { id: 3, toggle: 1 },
    ]);
  });

  it('down leaves the kept column alone, and restores it switched off if it is gone', async () => {
    await library(1, 1, '["main"]', overlays());
    await run();

    await run('down');
    expect(await toggles()).toEqual([{ id: 1, toggle: 1 }]);
    expect((await targets(1)).fullSyncTargets).toBe('["main","season"]');

    await dataSource.query(
      `ALTER TABLE "overlay_library_config" DROP COLUMN "enableMaintainerrSeasonOverlays"`
    );
    await run();
    await run('down');
    expect(await toggles()).toEqual([{ id: 1, toggle: 0 }]);
  });
});
