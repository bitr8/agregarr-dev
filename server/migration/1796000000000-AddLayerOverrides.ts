import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddLayerOverrides1796000000000 implements MigrationInterface {
  name = 'AddLayerOverrides1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const hasColumn = await queryRunner.hasColumn(
      'overlay_library_config',
      'layerOverrides'
    );
    if (!hasColumn) {
      await queryRunner.query(
        `ALTER TABLE "overlay_library_config" ADD COLUMN "layerOverrides" text NOT NULL DEFAULT '[]'`
      );
    }
  }

  public async down(): Promise<void> {
    // SQLite can't cleanly drop the column; older code ignores it.
  }
}
