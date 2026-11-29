import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddQualityMonitoredSeasonsOnly1794000000000
  implements MigrationInterface
{
  name = 'AddQualityMonitoredSeasonsOnly1794000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const hasColumn = await queryRunner.hasColumn(
      'overlay_library_config',
      'qualityMonitoredSeasonsOnly'
    );
    if (!hasColumn) {
      await queryRunner.query(
        `ALTER TABLE "overlay_library_config" ADD COLUMN "qualityMonitoredSeasonsOnly" boolean NOT NULL DEFAULT 0`
      );
    }
  }

  public async down(): Promise<void> {
    // SQLite can't cleanly drop the column; older code ignores it.
  }
}
