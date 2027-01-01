import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteOverlayTemplate } from './deleteOverlayTemplate';
import {
  closeDb,
  db,
  makeConfig,
  makeTemplate,
  openDb,
  readConfig,
} from './overlaySets/testDb';

vi.mock('@server/datasource', async () => {
  const { db: handle } = await import('./overlaySets/testDb');
  return {
    getRepository: (target: never) => handle.ds.getRepository(target),
  };
});

describe('deleteOverlayTemplate', () => {
  beforeEach(openDb);
  afterEach(closeDb);

  it('hard-deletes the template and strips it from every library config', async () => {
    const gone = await makeTemplate('gone');
    const kept = await makeTemplate('kept');
    await makeConfig('1', {
      enabledOverlays: [
        { templateId: gone.id, enabled: true, layerOrder: 0 },
        { templateId: kept.id, enabled: true, layerOrder: 1 },
      ],
    });
    await makeConfig('2', {
      enabledOverlays: [{ templateId: kept.id, enabled: true, layerOrder: 0 }],
    });

    const result = await deleteOverlayTemplate(gone.id);
    expect(result).toEqual({
      status: 'deleted',
      name: 'gone',
      cleanedLibraryConfigs: 1,
    });
    expect(
      await db.ds.getRepository(OverlayTemplate).findOneBy({ id: gone.id })
    ).toBeNull();
    expect((await readConfig('1'))!.enabledOverlays).toEqual([
      { templateId: kept.id, enabled: true, layerOrder: 1 },
    ]);
    expect((await readConfig('2'))!.enabledOverlays).toHaveLength(1);
  });

  it('clears its overrides from a library that never enabled it', async () => {
    const gone = await makeTemplate('gone');
    const kept = await makeTemplate('kept');
    await makeConfig('2', {
      layerOverrides: [gone, kept].map(({ id }) => ({
        templateId: id,
        targets: { season: 'off' },
      })),
    });

    const result = await deleteOverlayTemplate(gone.id);

    expect(result).toMatchObject({ cleanedLibraryConfigs: 1 });
    expect((await readConfig('2'))?.layerOverrides).toEqual([
      { templateId: kept.id, targets: { season: 'off' } },
    ]);
  });

  it('refuses system defaults and leaves them in place', async () => {
    const preset = await makeTemplate('preset', [], true);
    expect(await deleteOverlayTemplate(preset.id)).toEqual({
      status: 'forbidden',
    });
    expect(
      await db.ds.getRepository(OverlayTemplate).findOneBy({ id: preset.id })
    ).not.toBeNull();
  });

  it('reports missing and inactive templates as not found', async () => {
    const inactive = await makeTemplate('inactive');
    await db.ds
      .getRepository(OverlayTemplate)
      .update({ id: inactive.id }, { isActive: false });
    expect(await deleteOverlayTemplate(inactive.id)).toEqual({
      status: 'not_found',
    });
    expect(await deleteOverlayTemplate(9999)).toEqual({ status: 'not_found' });
  });
});
