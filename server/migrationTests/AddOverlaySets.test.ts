import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import { AddOverlaySets1795000000000 } from '@server/migration/1795000000000-AddOverlaySets';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('AddOverlaySets migration', () => {
  let ds: DataSource;

  const tables = async (): Promise<string[]> =>
    (
      await ds.query(
        `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'overlay_set%' ORDER BY name`
      )
    ).map((r: { name: string }) => r.name);

  const up = async () => {
    const runner = ds.createQueryRunner();
    await new AddOverlaySets1795000000000().up(runner);
    await runner.release();
  };

  const seed = async () => {
    await ds.query(`INSERT INTO "overlay_template" ("id") VALUES (1), (2)`);
    await ds.query(
      `INSERT INTO "overlay_set" ("uuid","name","origin") VALUES ('u1','S','authored')`
    );
  };

  const member = (key: string, templateId: number | null) =>
    ds.query(
      `INSERT INTO "overlay_set_member" ("setId","memberKey","templateId","basePayloadHash","stackOrder","mediaTypes","revisionAdded") VALUES (1, ?, ?, 'sha256:x', 0, '["movie"]', 1)`,
      [key, templateId]
    );

  beforeEach(async () => {
    ds = new DataSource({ type: 'sqlite', database: ':memory:' });
    await ds.initialize();
    await ds.query(
      `CREATE TABLE "overlay_template" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL)`
    );
  });

  afterEach(async () => {
    await ds.destroy();
  });

  it('creates both tables with defaults', async () => {
    await up();
    expect(await tables()).toEqual(['overlay_set', 'overlay_set_member']);
    await seed();
    await member('a', 1);
    const [set] = await ds.query(`SELECT * FROM "overlay_set"`);
    expect(set.revision).toBe(1);
    expect(set.manifestHash).toBeNull();
    const [m] = await ds.query(`SELECT * FROM "overlay_set_member"`);
    expect(m.defaultEnabled).toBe(1);
    expect(m.retired).toBe(0);
  });

  it('is a no-op when run twice and keeps data', async () => {
    await up();
    await seed();
    await member('a', 1);
    await up();
    expect(await ds.query(`SELECT * FROM "overlay_set_member"`)).toHaveLength(
      1
    );
  });

  it('down removes both tables', async () => {
    await up();
    const runner = ds.createQueryRunner();
    await new AddOverlaySets1795000000000().down(runner);
    await runner.release();
    expect(await tables()).toEqual([]);
  });

  it('enforces unique (setId, memberKey) and unique templateId when set', async () => {
    await up();
    await seed();
    await member('a', 1);
    await expect(member('a', 2)).rejects.toThrow(/UNIQUE/);
    await expect(member('b', 1)).rejects.toThrow(/UNIQUE/);
    await member('c', null);
    await member('d', null);
    expect(await ds.query(`SELECT * FROM "overlay_set_member"`)).toHaveLength(
      3
    );
  });

  it('sqlite foreign keys are on: template delete nulls templateId, set delete cascades', async () => {
    await up();
    await seed();
    await member('a', 1);
    await member('b', 2);
    await ds.query(`DELETE FROM "overlay_template" WHERE id = 1`);
    const rows = await ds.query(
      `SELECT "memberKey","templateId" FROM "overlay_set_member" ORDER BY "memberKey"`
    );
    expect(rows).toEqual([
      { memberKey: 'a', templateId: null },
      { memberKey: 'b', templateId: 2 },
    ]);
    await ds.query(`DELETE FROM "overlay_set" WHERE id = 1`);
    expect(await ds.query(`SELECT * FROM "overlay_set_member"`)).toHaveLength(
      0
    );
  });
});

describe('overlay set entities match the migration', () => {
  it('declare the same columns, FK actions and uniques', async () => {
    const entityDs = new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [OverlayTemplate, OverlaySet, OverlaySetMember],
    });
    await entityDs.initialize();
    const migDs = new DataSource({ type: 'sqlite', database: ':memory:' });
    await migDs.initialize();
    await migDs.query(
      `CREATE TABLE "overlay_template" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL)`
    );
    const runner = migDs.createQueryRunner();
    await new AddOverlaySets1795000000000().up(runner);
    await runner.release();

    const shape = async (d: DataSource, table: string) => ({
      cols: (await d.query(`PRAGMA table_info("${table}")`))
        .map((c: any) => `${c.name}:${c.type.toLowerCase()}:${c.notnull}`)
        .sort(),
      fks: (await d.query(`PRAGMA foreign_key_list("${table}")`))
        .map((f: any) => `${f.from}->${f.table}:${f.on_delete}`)
        .sort(),
      uniques: (await d.query(`PRAGMA index_list("${table}")`))
        .filter((i: any) => i.unique)
        .map(() => 'u').length,
    });
    for (const table of ['overlay_set', 'overlay_set_member']) {
      expect(await shape(migDs, table)).toEqual(await shape(entityDs, table));
    }
    await entityDs.destroy();
    await migDs.destroy();
  });
});
