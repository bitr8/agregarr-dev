import { MediaItemMetadata } from '@server/entity/MediaItemMetadata';
import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import { EntityManager } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applySet,
  NO_MATCHING_TEMPLATES_MESSAGE,
  OverlaySetApplyError,
  previewApply,
} from './apply';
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

const SHOW = '2';
const MOVIE = '1';
const both = { disableOthers: false, addTargets: false };

describe('overlay set apply', () => {
  beforeEach(openDb);
  afterEach(closeDb);

  const seedSet = async () => {
    const set = await makeSet();
    const a = await makeTemplate('a');
    const b = await makeTemplate('b');
    const c = await makeTemplate('c');
    await makeMember(set, a, 0);
    await makeMember(set, b, 1);
    await makeMember(set, c, 2, { defaultEnabled: false });
    return { set, a, b, c };
  };

  it('applies to an empty library as a block, top of the set highest', async () => {
    const { a, b, c } = await seedSet();
    const result = await applySet('set-1', SHOW, both);

    const saved = (await readConfig(SHOW))!;
    expect(saved.enabledOverlays).toEqual([
      { templateId: c.id, enabled: false, layerOrder: 0 },
      { templateId: b.id, enabled: true, layerOrder: 1 },
      { templateId: a.id, enabled: true, layerOrder: 2 },
    ]);
    expect(saved.libraryName).toBe('Shows');
    expect(saved.mediaType).toBe('show');
    expect(result).toMatchObject({
      enabled: 2,
      optInOff: 1,
      othersTurnedOff: 0,
      changed: true,
    });
  });

  it('keeps other overlays below the block in their relative order and leaves unrelated fields alone', async () => {
    const { a } = await seedSet();
    const x = await makeTemplate('x');
    const y = await makeTemplate('y');
    await makeConfig(SHOW, {
      tmdbLanguage: 'fr',
      quickSyncTargets: ['main', 'season'],
      fullSyncTargets: ['main', 'episode'],
      enableEpisodeScanning: true,
      enabledOverlays: [
        { templateId: x.id, enabled: true, layerOrder: 5 },
        { templateId: y.id, enabled: false, layerOrder: 2 },
      ],
    });

    await applySet('set-1', SHOW, both);
    const saved = (await readConfig(SHOW))!;

    const byId = new Map(saved.enabledOverlays.map((o) => [o.templateId, o]));
    expect(byId.get(y.id)).toEqual({
      templateId: y.id,
      enabled: false,
      layerOrder: 0,
    });
    expect(byId.get(x.id)).toEqual({
      templateId: x.id,
      enabled: true,
      layerOrder: 1,
    });
    expect(byId.get(a.id)!.layerOrder).toBe(4);
    expect(saved.enabledOverlays[0].templateId).toBe(x.id);
    expect(saved.tmdbLanguage).toBe('fr');
    expect(saved.quickSyncTargets).toEqual(['main', 'season']);
    expect(saved.fullSyncTargets).toEqual(['main', 'episode']);
    expect(saved.enableEpisodeScanning).toBe(true);
  });

  it('re-apply keeps a member the user turned off, resets order, adds no duplicates, and settles', async () => {
    const { a, b, c } = await seedSet();
    await applySet('set-1', SHOW, both);

    const cfg = (await readConfig(SHOW))!;
    cfg.enabledOverlays = cfg.enabledOverlays.map((o) =>
      o.templateId === b.id
        ? { ...o, enabled: false, layerOrder: 9 }
        : o.templateId === c.id
        ? { ...o, enabled: true, layerOrder: 7 }
        : o
    );
    await db.ds.getRepository(OverlayLibraryConfig).save(cfg);

    const second = await applySet('set-1', SHOW, both);
    expect(second.changed).toBe(true);
    const saved = (await readConfig(SHOW))!;
    expect(saved.enabledOverlays).toHaveLength(3);
    const byId = new Map(saved.enabledOverlays.map((o) => [o.templateId, o]));
    expect(byId.get(b.id)).toMatchObject({ enabled: false, layerOrder: 1 });
    expect(byId.get(c.id)).toMatchObject({ enabled: true, layerOrder: 0 });
    expect(byId.get(a.id)).toMatchObject({ enabled: true, layerOrder: 2 });

    const third = await applySet('set-1', SHOW, both);
    expect(third.changed).toBe(false);
    expect(third.estimate).toBe(0);
    expect((await readConfig(SHOW))!.enabledOverlays).toEqual(
      saved.enabledOverlays
    );
  });

  it('disableOthers turns other overlays off and never removes them', async () => {
    await seedSet();
    const x = await makeTemplate('x');
    const y = await makeTemplate('y');
    await makeConfig(SHOW, {
      enabledOverlays: [
        { templateId: x.id, enabled: true, layerOrder: 0 },
        { templateId: y.id, enabled: false, layerOrder: 1 },
      ],
    });

    const kept = await previewApply('set-1', SHOW, both);
    expect(kept.othersTurnedOff).toBe(0);

    const result = await applySet('set-1', SHOW, {
      disableOthers: true,
      addTargets: false,
    });
    expect(result.othersTurnedOff).toBe(1);
    const saved = (await readConfig(SHOW))!;
    const byId = new Map(saved.enabledOverlays.map((o) => [o.templateId, o]));
    expect(byId.get(x.id)!.enabled).toBe(false);
    expect(byId.get(y.id)!.enabled).toBe(false);
    expect(saved.enabledOverlays).toHaveLength(5);
  });

  it('addTargets only adds targets for default-on season/episode members', async () => {
    const set = await makeSet();
    const main = await makeTemplate('main', ['target:main']);
    const season = await makeTemplate('season', ['target:season']);
    const episode = await makeTemplate('episode', ['target:episode']);
    await makeMember(set, main, 0);
    await makeMember(set, season, 1, { defaultEnabled: false });
    await makeMember(set, episode, 2, { defaultEnabled: false });

    const optIn = await previewApply('set-1', SHOW, {
      disableOthers: false,
      addTargets: true,
    });
    expect(optIn.needsTargets).toEqual([]);
    expect(optIn.fullSyncTargetsAfter).toEqual(['main']);

    const set2 = await makeSet('set-2');
    const seasonOn = await makeTemplate('season-on', ['target:season']);
    await makeMember(set2, seasonOn, 0);

    const noAdd = await previewApply('set-2', SHOW, both);
    expect(noAdd.needsTargets).toEqual(['season']);
    expect(noAdd.fullSyncTargetsAfter).toEqual(['main']);

    await applySet('set-2', SHOW, { disableOthers: false, addTargets: true });
    expect((await readConfig(SHOW))!.fullSyncTargets).toEqual([
      'main',
      'season',
    ]);
  });

  it('a movie library excludes show-only and non-main members, and an empty match is a 409', async () => {
    const set = await makeSet();
    const showOnly = await makeTemplate('show-only');
    const seasonOnly = await makeTemplate('season-only', ['target:season']);
    await makeMember(set, showOnly, 0, { mediaTypes: ['show'] });
    await makeMember(set, seasonOnly, 1);

    const err = await applySet('set-1', MOVIE, both).catch((e) => e);
    expect(err).toBeInstanceOf(OverlaySetApplyError);
    expect(err.status).toBe(409);
    expect(err.message).toBe(NO_MATCHING_TEMPLATES_MESSAGE);
    expect(await readConfig(MOVIE)).toBeNull();

    const movie = await makeTemplate('movie');
    await makeMember(set, movie, 2, { mediaTypes: ['movie'] });
    await applySet('set-1', MOVIE, both);
    expect(
      (await readConfig(MOVIE))!.enabledOverlays.map((o) => o.templateId)
    ).toEqual([movie.id]);
  });

  it('skips retired members and inactive templates', async () => {
    const set = await makeSet();
    const live = await makeTemplate('live');
    const retired = await makeTemplate('retired');
    const dead = await makeTemplate('dead');
    await makeMember(set, live, 0);
    await makeMember(set, retired, 1, { retired: true });
    await makeMember(set, dead, 2);
    await db.ds
      .getRepository(OverlayTemplate)
      .update({ id: dead.id }, { isActive: false });

    await applySet('set-1', SHOW, both);
    expect(
      (await readConfig(SHOW))!.enabledOverlays.map((o) => o.templateId)
    ).toEqual([live.id]);
  });

  it('follows the library’s layer overrides when adding targets', async () => {
    const set = await makeSet();
    const season = await makeTemplate('season', ['target:season']);
    const main = await makeTemplate('main', ['target:main']);
    await makeMember(set, season, 0);
    await makeMember(set, main, 1);
    await makeConfig(SHOW, {
      layerOverrides: [
        { templateId: season.id, targets: { season: 'off' } },
        { templateId: main.id, targets: { episode: 'on' } },
      ],
    });

    const plan = await previewApply('set-1', SHOW, {
      disableOthers: false,
      addTargets: true,
    });

    expect(plan.needsTargets).toEqual(['episode']);

    await db.ds.getRepository(MediaItemMetadata).save(
      ['season', 'episode', 'episode'].map(
        (itemType, i) =>
          new MediaItemMetadata({
            plexItemRatingKey: `${i}`,
            libraryKey: SHOW,
            itemType,
          })
      )
    );
    await db.ds
      .getRepository(OverlayLibraryConfig)
      .update({ libraryId: SHOW }, { fullSyncTargets: ['season', 'episode'] });
    expect((await previewApply('set-1', SHOW, both)).estimate).toBe(2);
  });

  it('estimates only item types the enabled members draw on within the sync targets', async () => {
    const set = await makeSet();
    const main = await makeTemplate('main', ['target:main']);
    const season = await makeTemplate('season', ['target:season']);
    await makeMember(set, main, 0);
    await makeMember(set, season, 1);

    const meta = db.ds.getRepository(MediaItemMetadata);
    const row = (key: string, itemType: string | undefined, lib = SHOW) =>
      meta.save(
        new MediaItemMetadata({
          plexItemRatingKey: key,
          libraryKey: lib,
          itemType,
        })
      );
    await row('s1', 'show');
    await row('s2', 'show');
    await row('s3', undefined);
    await row('se1', 'season');
    await row('se2', 'season');
    await row('se3', 'season');
    await row('e1', 'episode');
    await row('other', 'show', '99');

    const mainOnly = await previewApply('set-1', SHOW, both);
    expect(mainOnly.estimate).toBe(3);

    const withSeasons = await previewApply('set-1', SHOW, {
      disableOthers: false,
      addTargets: true,
    });
    expect(withSeasons.estimate).toBe(6);

    await applySet('set-1', SHOW, both);
    const again = await previewApply('set-1', SHOW, both);
    expect(again.changed).toBe(false);
    expect(again.estimate).toBe(0);
  });

  it('preview never writes', async () => {
    await seedSet();
    const result = await previewApply('set-1', SHOW, both);
    expect(result.changed).toBe(true);
    expect(await readConfig(SHOW)).toBeNull();
  });

  it('reports unknown sets and libraries as 404', async () => {
    await seedSet();
    const noLib = await applySet('set-1', 'nope', both).catch((e) => e);
    expect(noLib).toMatchObject({ code: 'LIBRARY_NOT_FOUND', status: 404 });
    const noSet = await applySet('missing', SHOW, both).catch((e) => e);
    expect(noSet).toMatchObject({ code: 'SET_NOT_FOUND', status: 404 });
  });

  it('keeps tied non-members tied and below the block', async () => {
    const { a } = await seedSet();
    const p = await makeTemplate('p');
    const q = await makeTemplate('q');
    const r = await makeTemplate('r');
    await makeConfig(SHOW, {
      enabledOverlays: [
        { templateId: p.id, enabled: true, layerOrder: 5 },
        { templateId: r.id, enabled: true, layerOrder: 9 },
        { templateId: q.id, enabled: true, layerOrder: 5 },
      ],
    });
    await applySet('set-1', SHOW, both);
    const byId = new Map(
      (await readConfig(SHOW))!.enabledOverlays.map((o) => [o.templateId, o])
    );
    expect(byId.get(p.id)!.layerOrder).toBe(0);
    expect(byId.get(q.id)!.layerOrder).toBe(0);
    expect(byId.get(r.id)!.layerOrder).toBe(1);
    expect(byId.get(a.id)!.layerOrder).toBe(4);
  });

  it('collapses duplicate entries to one at the first position, enabled if any was', async () => {
    const { a, b } = await seedSet();
    const p = await makeTemplate('p');
    const q = await makeTemplate('q');
    await makeConfig(SHOW, {
      enabledOverlays: [
        { templateId: p.id, enabled: false, layerOrder: 3 },
        { templateId: a.id, enabled: false, layerOrder: 8 },
        { templateId: q.id, enabled: true, layerOrder: 4 },
        { templateId: p.id, enabled: true, layerOrder: 1 },
        { templateId: a.id, enabled: true, layerOrder: 2 },
      ],
    });
    const result = await applySet('set-1', SHOW, {
      disableOthers: true,
      addTargets: false,
    });
    const saved = (await readConfig(SHOW))!.enabledOverlays;
    expect(saved.map((o) => o.templateId)).toEqual([
      p.id,
      a.id,
      q.id,
      ...saved.slice(3).map((o) => o.templateId),
    ]);
    expect(saved.filter((o) => o.templateId === p.id)).toEqual([
      { templateId: p.id, enabled: false, layerOrder: 0 },
    ]);
    expect(saved.find((o) => o.templateId === a.id)!.enabled).toBe(true);
    expect(saved.some((o) => o.templateId === b.id)).toBe(true);
    expect(saved).toHaveLength(5);
    expect(result.enabled).toBe(2);
    expect(result.othersTurnedOff).toBe(2);
  });

  it('a failing estimate fails the apply and writes nothing', async () => {
    await seedSet();
    const x = await makeTemplate('x');
    await makeConfig(SHOW, {
      enabledOverlays: [{ templateId: x.id, enabled: true, layerOrder: 0 }],
    });
    const spy = vi
      .spyOn(EntityManager.prototype, 'count')
      .mockRejectedValue(new Error('boom'));
    await expect(applySet('set-1', SHOW, both)).rejects.toThrow('boom');
    spy.mockRestore();
    expect((await readConfig(SHOW))!.enabledOverlays).toHaveLength(1);
  });

  it('estimates from the effective targets of the real library type', async () => {
    const set = await makeSet();
    const t = await makeTemplate('t', ['target:main', 'target:season']);
    await makeMember(set, t, 0);
    await makeConfig(MOVIE, { fullSyncTargets: ['main', 'season'] });
    const meta = db.ds.getRepository(MediaItemMetadata);
    const row = (key: string, itemType: string) =>
      meta.save(
        new MediaItemMetadata({
          plexItemRatingKey: key,
          libraryKey: MOVIE,
          itemType,
        })
      );
    await row('m1', 'movie');
    await row('m2', 'movie');
    await row('s1', 'season');
    await row('s2', 'season');
    await row('s3', 'season');
    expect((await previewApply('set-1', MOVIE, both)).estimate).toBe(2);
  });
});
