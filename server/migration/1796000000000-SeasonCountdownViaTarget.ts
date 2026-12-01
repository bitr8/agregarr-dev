import type { MigrationInterface, QueryRunner } from 'typeorm';

const TABLE = 'overlay_library_config';
const COLUMN = 'enableMaintainerrSeasonOverlays';
const TARGET_ORDER = ['main', 'season', 'episode'];

const parseArray = (json: unknown): unknown[] | undefined => {
  try {
    const value = JSON.parse(String(json));
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/** The retired toggle's column stays so older builds can still read the table. */
export class SeasonCountdownViaTarget1796000000000
  implements MigrationInterface
{
  name = 'SeasonCountdownViaTarget1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // No column, no toggle to carry over.
    if (!(await queryRunner.hasColumn(TABLE, COLUMN))) {
      return;
    }

    const libraries: {
      id: number;
      enabledOverlays: string;
      fullSyncTargets: string;
    }[] = await queryRunner.query(
      `SELECT "id", "enabledOverlays", "fullSyncTargets" FROM "${TABLE}" WHERE "${COLUMN}" = 1 AND "mediaType" = 'show'`
    );

    const templateIds = new Set<number>();
    for (const library of libraries) {
      const targets = parseArray(library.fullSyncTargets);
      if (!targets || targets.length === 0) {
        continue;
      }

      if (!targets.includes('season')) {
        const next = TARGET_ORDER.filter(
          (target) => target === 'season' || targets.includes(target)
        );
        await queryRunner.query(
          `UPDATE "${TABLE}" SET "fullSyncTargets" = ? WHERE "id" = ?`,
          [JSON.stringify(next), library.id]
        );
      }

      for (const overlay of parseArray(library.enabledOverlays) ?? []) {
        const { enabled, templateId } = (overlay ?? {}) as {
          enabled?: boolean;
          templateId?: unknown;
        };
        if (enabled && Number.isInteger(templateId)) {
          templateIds.add(templateId as number);
        }
      }
    }

    if (templateIds.size > 0) {
      const templates: {
        id: number;
        templateData: string | null;
        applicationCondition: string | null;
        tags: string | null;
      }[] = await queryRunner.query(
        `SELECT "id", "templateData", "applicationCondition", "tags" FROM "overlay_template" WHERE "id" IN (${[
          ...templateIds,
        ].join(',')})`
      );

      for (const template of templates) {
        if (
          !`${template.templateData}${template.applicationCondition}`.includes(
            'daysUntilAction'
          )
        ) {
          continue;
        }

        const tags = (parseArray(template.tags) ?? []).filter(
          (tag): tag is string => typeof tag === 'string'
        );
        const targetTags = tags
          .map((tag) => tag.trim().toLowerCase())
          .filter((tag) => /^target:(main|season|episode)$/.test(tag));
        if (targetTags.includes('target:season')) {
          continue;
        }

        // No target tag means main-only; adding just Season would drop it from show posters.
        const next = [
          ...tags,
          ...(targetTags.length === 0 ? ['target:main'] : []),
          'target:season',
        ];
        await queryRunner.query(
          `UPDATE "overlay_template" SET "tags" = ? WHERE "id" = ?`,
          [JSON.stringify(next), template.id]
        );
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Targets and tags stay: they are indistinguishable from choices the user made.
    if (!(await queryRunner.hasColumn(TABLE, COLUMN))) {
      await queryRunner.query(
        `ALTER TABLE "${TABLE}" ADD COLUMN "${COLUMN}" boolean NOT NULL DEFAULT 0`
      );
    }
  }
}
