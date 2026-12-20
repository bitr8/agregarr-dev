import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddOverlaySets1795000000000 implements MigrationInterface {
  name = 'AddOverlaySets1795000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('overlay_set'))) {
      await queryRunner.query(
        `CREATE TABLE "overlay_set" (
          "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
          "uuid" varchar NOT NULL,
          "name" varchar NOT NULL,
          "revision" integer NOT NULL DEFAULT (1),
          "origin" varchar NOT NULL,
          "manifestHash" varchar,
          "createdAt" datetime NOT NULL DEFAULT (datetime('now')),
          "updatedAt" datetime NOT NULL DEFAULT (datetime('now')),
          CONSTRAINT "UQ_overlay_set_uuid" UNIQUE ("uuid")
        )`
      );
    }
    if (!(await queryRunner.hasTable('overlay_set_member'))) {
      await queryRunner.query(
        `CREATE TABLE "overlay_set_member" (
          "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
          "setId" integer NOT NULL,
          "memberKey" varchar NOT NULL,
          "templateId" integer,
          "basePayloadHash" varchar NOT NULL,
          "stackOrder" integer NOT NULL,
          "mediaTypes" text NOT NULL,
          "defaultEnabled" boolean NOT NULL DEFAULT (1),
          "retired" boolean NOT NULL DEFAULT (0),
          "revisionAdded" integer NOT NULL,
          CONSTRAINT "FK_overlay_set_member_set" FOREIGN KEY ("setId") REFERENCES "overlay_set" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
          CONSTRAINT "FK_overlay_set_member_template" FOREIGN KEY ("templateId") REFERENCES "overlay_template" ("id") ON DELETE SET NULL ON UPDATE NO ACTION
        )`
      );
      await queryRunner.query(
        `CREATE UNIQUE INDEX "IDX_overlay_set_member_set_key" ON "overlay_set_member" ("setId", "memberKey")`
      );
      await queryRunner.query(
        `CREATE UNIQUE INDEX "IDX_overlay_set_member_template" ON "overlay_set_member" ("templateId")`
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "overlay_set_member"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "overlay_set"`);
  }
}
