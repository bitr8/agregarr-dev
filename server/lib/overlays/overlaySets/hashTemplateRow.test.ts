import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashTemplateRow, payloadHash } from './format';

describe('hashTemplateRow', () => {
  let ds: DataSource;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [OverlayTemplate],
    });
    await ds.initialize();
  });

  afterEach(async () => {
    await ds.destroy();
  });

  const build = () => ({
    tags: [' Atelier', 'target:season', 'Atelier'],
    templateData: {
      width: 1000,
      height: 1500,
      elements: [
        {
          id: 'a',
          layerOrder: 0,
          type: 'svg',
          x: 1,
          y: 2,
          width: 3,
          height: 4,
          properties: {
            iconType: 'custom-icon',
            iconPath: '/api/v1/posters/icons/user/set-0123456789abcdef.svg',
          },
        },
      ],
    },
    applicationCondition: {
      sections: [{ rules: [{ field: 'a', operator: 'eq', value: 1 }] }],
    },
  });

  it('a saved and reloaded row hashes like the payload it was built from', async () => {
    const payload = build();
    const repo = ds.getRepository(OverlayTemplate);
    const row = new OverlayTemplate({
      name: 'T',
      type: 'rating',
      isDefault: false,
      isActive: true,
    });
    row.setTemplateData(payload.templateData as never);
    row.setApplicationCondition(payload.applicationCondition as never);
    row.setTags(payload.tags);
    const saved = await repo.save(row);
    const reloaded = await repo.findOneByOrFail({ id: saved.id });
    expect(hashTemplateRow(reloaded)).toBe(payloadHash(payload));
  });

  it('a row with no condition and no tags hashes like null and empty', async () => {
    const repo = ds.getRepository(OverlayTemplate);
    const row = new OverlayTemplate({
      name: 'T',
      type: 'generic',
      isDefault: false,
      isActive: true,
    });
    row.setTemplateData({ width: 1, height: 1, elements: [] });
    row.setApplicationCondition(undefined);
    row.setTags([]);
    const reloaded = await repo.findOneByOrFail({
      id: (await repo.save(row)).id,
    });
    expect(hashTemplateRow(reloaded)).toBe(
      payloadHash({
        tags: [],
        templateData: { width: 1, height: 1, elements: [] },
        applicationCondition: null,
      })
    );
  });
});
