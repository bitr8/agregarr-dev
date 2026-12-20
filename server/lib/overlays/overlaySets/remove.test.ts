import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applySet } from './apply';
import { removeSetFromLibraries, uninstallSet } from './remove';
import {
  closeDb,
  db,
  makeConfig,
  makeMember,
  makeSet,
  makeTemplate,
  openDb,
  readConfig,
} from './testDb';

vi.mock('@server/datasource', async () => {
  const { db: handle } = await import('./testDb');
  return {
    getRepository: (target: never) => handle.ds.getRepository(target),
  };
});
vi.mock('@server/lib/settings', async () => {
  const { libraries: libs } = await import('./testDb');
  return { getSettings: () => ({ plex: { libraries: libs } }) };
});

const both = { disableOthers: false, addTargets: false };

describe('overlay set removal', () => {
  beforeEach(openDb);
  afterEach(closeDb);

  const seed = async () => {
    const set = await makeSet();
    const a = await makeTemplate('a');
    const b = await makeTemplate('b');
    const retired = await makeTemplate('retired');
    await makeMember(set, a, 0);
    await makeMember(set, b, 1);
    await makeMember(set, retired, 2, { retired: true });
    const x = await makeTemplate('x');
    const y = await makeTemplate('y');
    await makeConfig('2', {
      enabledOverlays: [
        { templateId: y.id, enabled: true, layerOrder: 9 },
        { templateId: a.id, enabled: true, layerOrder: 3 },
        { templateId: x.id, enabled: false, layerOrder: 4 },
        { templateId: retired.id, enabled: true, layerOrder: 1 },
        { templateId: b.id, enabled: true, layerOrder: 6 },
      ],
    });
    await makeConfig('1', {
      enabledOverlays: [{ templateId: a.id, enabled: true, layerOrder: 0 }],
    });
    return { set, a, b, retired, x, y };
  };

  it('removing from libraries drops only set entries, retired included, and keeps the rest in order', async () => {
    const { x, y, a } = await seed();
    const result = await removeSetFromLibraries('set-1', ['2', 'nope']);

    expect(result).toEqual({
      removedFrom: [{ libraryId: '2', count: 3 }],
      deletedTemplates: 0,
    });
    expect((await readConfig('2'))!.enabledOverlays).toEqual([
      { templateId: y.id, enabled: true, layerOrder: 1 },
      { templateId: x.id, enabled: false, layerOrder: 0 },
    ]);
    expect((await readConfig('1'))!.enabledOverlays).toEqual([
      { templateId: a.id, enabled: true, layerOrder: 0 },
    ]);
    expect(await db.ds.getRepository(OverlaySet).count()).toBe(1);
  });

  it('leaves a library with no set entries untouched', async () => {
    const set = await makeSet();
    await makeMember(set, await makeTemplate('a'), 0);
    const other = await makeTemplate('other');
    await makeConfig('2', {
      enabledOverlays: [{ templateId: other.id, enabled: true, layerOrder: 7 }],
    });

    const result = await removeSetFromLibraries('set-1', ['2']);
    expect(result.removedFrom).toEqual([{ libraryId: '2', count: 0 }]);
    expect((await readConfig('2'))!.enabledOverlays[0].layerOrder).toBe(7);
  });

  it('uninstall keep removes the set and members but not templates or library entries', async () => {
    const { a } = await seed();
    const before = (await readConfig('2'))!.enabledOverlays;

    const result = await uninstallSet('set-1', 'keep');
    expect(result.deletedTemplates).toBe(0);
    expect(await db.ds.getRepository(OverlaySet).count()).toBe(0);
    expect(await db.ds.getRepository(OverlaySetMember).count()).toBe(0);
    expect(await db.ds.getRepository(OverlayTemplate).count()).toBe(5);
    expect((await readConfig('2'))!.enabledOverlays).toEqual(before);
    expect((await readConfig('1'))!.enabledOverlays[0].templateId).toBe(a.id);
  });

  it('uninstall delete removes member templates everywhere and leaves other templates', async () => {
    const { x, y } = await seed();
    await applySet('set-1', '2', both);

    const result = await uninstallSet('set-1', 'delete');
    expect(result.deletedTemplates).toBe(3);
    expect(await db.ds.getRepository(OverlaySet).count()).toBe(0);
    const left = await db.ds.getRepository(OverlayTemplate).find();
    expect(left.map((t) => t.id).sort()).toEqual([x.id, y.id].sort());
    expect(
      (await readConfig('2'))!.enabledOverlays.map((o) => o.templateId).sort()
    ).toEqual([x.id, y.id].sort());
    expect((await readConfig('1'))!.enabledOverlays).toEqual([]);
  });

  it('unknown sets are a 404', async () => {
    const err = await uninstallSet('missing', 'keep').catch((e) => e);
    expect(err).toMatchObject({ code: 'SET_NOT_FOUND', status: 404 });
    const err2 = await removeSetFromLibraries('missing', ['1']).catch((e) => e);
    expect(err2).toMatchObject({ code: 'SET_NOT_FOUND' });
  });

  it('keeps tied entries tied when renumbering after a removal', async () => {
    const set = await makeSet();
    const a = await makeTemplate('a');
    await makeMember(set, a, 0);
    const p = await makeTemplate('p');
    const q = await makeTemplate('q');
    const r = await makeTemplate('r');
    await makeConfig('2', {
      enabledOverlays: [
        { templateId: p.id, enabled: true, layerOrder: 20 },
        { templateId: a.id, enabled: true, layerOrder: 25 },
        { templateId: q.id, enabled: true, layerOrder: 20 },
        { templateId: r.id, enabled: true, layerOrder: 40 },
      ],
    });
    await removeSetFromLibraries('set-1', ['2']);
    expect(
      (await readConfig('2'))!.enabledOverlays.map((o) => o.layerOrder)
    ).toEqual([0, 0, 1]);
  });

  it('uninstall delete takes inactive members too', async () => {
    const { b } = await seed();
    await db.ds
      .getRepository(OverlayTemplate)
      .update({ id: b.id }, { isActive: false });
    const result = await uninstallSet('set-1', 'delete');
    expect(result.deletedTemplates).toBe(3);
    expect(
      await db.ds.getRepository(OverlayTemplate).findOneBy({ id: b.id })
    ).toBeNull();
    expect(
      (await readConfig('2'))!.enabledOverlays.some(
        (o) => o.templateId === b.id
      )
    ).toBe(false);
  });

  it('a preset member aborts the whole uninstall and changes nothing', async () => {
    const { a } = await seed();
    const preset = await makeTemplate('preset', [], true);
    await makeMember(
      (await db.ds.getRepository(OverlaySet).findOneBy({}))!,
      preset,
      5
    );
    const before = (await readConfig('2'))!.enabledOverlays;

    const err = await uninstallSet('set-1', 'delete').catch((e) => e);
    expect(err).toMatchObject({ code: 'PRESET_MEMBER', status: 409 });
    expect(await db.ds.getRepository(OverlaySet).count()).toBe(1);
    expect(await db.ds.getRepository(OverlaySetMember).count()).toBe(4);
    expect(
      await db.ds.getRepository(OverlayTemplate).findOneBy({ id: a.id })
    ).not.toBeNull();
    expect((await readConfig('2'))!.enabledOverlays).toEqual(before);
  });
});
