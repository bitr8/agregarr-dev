import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import { SetRequestError } from '@server/lib/overlays/overlaySets/errors';
import {
  buildExport,
  buildPrefill,
  memberKeyFor,
} from '@server/lib/overlays/overlaySets/export';
import { hashTemplateRow } from '@server/lib/overlays/overlaySets/format';
import {
  importArchive,
  inspectArchive,
  readArchive,
  type ImportResult,
  type InspectResult,
  type ParsedArchive,
} from '@server/lib/overlays/overlaySets/import';
import { listSets } from '@server/lib/overlays/overlaySets/list';
import {
  addTemplate,
  makeDataSource,
  newUuid,
  setFile,
  svgBytes,
  svgElement,
  tileData,
  writeLegacyIcon,
  zipOf,
} from '@server/lib/overlays/overlaySets/testSupport';
import fs from 'fs';
import path from 'path';
import type { DataSource } from 'typeorm';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const { root } = vi.hoisted(() => {
  const dir = `/tmp/sets-test-${process.pid}-${Date.now()}`;
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  return { root: dir };
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const iconsDir = path.join(root, 'config', 'icons');
const iconFiles = () =>
  fs.existsSync(iconsDir)
    ? fs.readdirSync(iconsDir).filter((f) => f.startsWith('set-'))
    : [];

type SetArchive = Extract<ParsedArchive, { kind: 'set' }>;

const open = async (zip: Buffer): Promise<SetArchive> => {
  const archive = await readArchive(zip);
  if (archive.kind !== 'set') throw new Error('expected a set');
  return archive;
};

const choicesFor = (
  archive: SetArchive,
  extra: Record<string, unknown> = {}
) => ({
  skip: [],
  replace: [],
  copy: [],
  expectManifestHash: archive.manifestHash,
  ...extra,
});

describe('overlay set export and import', () => {
  let ds: DataSource;

  beforeEach(async () => {
    ds = await makeDataSource();
  });

  afterEach(async () => {
    await ds.destroy();
  });

  const inspect = async (zip: Buffer): Promise<InspectResult> =>
    inspectArchive(ds, await open(zip));

  const importZip = async (
    zip: Buffer,
    extra: Record<string, unknown> = {}
  ): Promise<ImportResult> => {
    const archive = await open(zip);
    return importArchive(ds, archive, choicesFor(archive, extra));
  };

  const installFirst = async (uuid = newUuid()) => {
    const v1 = await setFile({
      uuid,
      revision: 1,
      templates: [
        { key: 'a', name: 'Alpha', fill: '#111111' },
        { key: 'b', name: 'Bravo', fill: '#222222' },
        { key: 'c', name: 'Charlie', fill: '#333333' },
      ],
    });
    await importZip(v1);
    return { uuid, v1 };
  };

  const rowOf = (result: { rows: { key: string }[] }, key: string) =>
    result.rows.find((r) => r.key === key) as never as Record<string, unknown>;

  const memberOf = async (uuid: string, key: string) => {
    const set = await ds.getRepository(OverlaySet).findOneByOrFail({ uuid });
    return ds
      .getRepository(OverlaySetMember)
      .findOneByOrFail({ setId: set.id, memberKey: key });
  };

  const templateCount = () => ds.getRepository(OverlayTemplate).count();

  describe('round trip', () => {
    it('export, import into a clean database, then inspect the same file: all unchanged, same revision', async () => {
      const iconPath = writeLegacyIcon(
        iconsDir,
        'legacy-a.svg',
        svgBytes('#f00')
      );
      await addTemplate(
        ds,
        'Lounge · Badge',
        tileData('#123456', [svgElement(iconPath)])
      );
      await addTemplate(ds, 'Plain', tileData('#654321'));

      const out = await buildExport(ds, {
        name: 'Lounge',
        members: [
          { templateId: 1, mediaTypes: ['movie'], defaultEnabled: true },
          { templateId: 2, mediaTypes: ['show'], defaultEnabled: false },
        ],
      });
      await out.commit();
      expect(out.filename).toBe('lounge.overlayset.zip');

      const other = await makeDataSource();
      try {
        const archive = await open(out.zip);
        await importArchive(other, archive, choicesFor(archive));
        const again = await inspectArchive(other, archive);
        expect(again.direction).toBe('same');
        expect(again.rows.map((r) => r.status)).toEqual([
          'unchanged',
          'unchanged',
        ]);
        expect(again.installedRevision).toBe(1);
      } finally {
        await other.destroy();
      }
    });

    it('records base hashes equal to the live row after export and after import', async () => {
      const iconPath = writeLegacyIcon(
        iconsDir,
        'legacy-b.svg',
        svgBytes('#0f0')
      );
      const t = await addTemplate(
        ds,
        'One',
        tileData('#010101', [svgElement(iconPath)])
      );
      const out = await buildExport(ds, {
        name: 'Hashing',
        members: [
          { templateId: t.id, mediaTypes: ['movie'], defaultEnabled: true },
        ],
      });
      await out.commit();
      const exported = await ds
        .getRepository(OverlaySetMember)
        .findOneByOrFail({ templateId: t.id });
      const live = await ds
        .getRepository(OverlayTemplate)
        .findOneByOrFail({ id: t.id });
      expect(exported.basePayloadHash).toBe(hashTemplateRow(live));

      const other = await makeDataSource();
      try {
        const archive = await open(out.zip);
        await importArchive(other, archive, choicesFor(archive));
        const members = await other.getRepository(OverlaySetMember).find();
        expect(members).toHaveLength(1);
        const row = await other
          .getRepository(OverlayTemplate)
          .findOneByOrFail({ id: members[0].templateId as number });
        expect(members[0].basePayloadHash).toBe(hashTemplateRow(row));
        const path0 = JSON.stringify(row.getTemplateData());
        expect(path0).toMatch(/icons\/user\/set-[0-9a-f]{16}\.svg/);
      } finally {
        await other.destroy();
      }
    });

    it("does not rewrite the exporting user's template rows", async () => {
      const iconPath = writeLegacyIcon(
        iconsDir,
        'legacy-c.svg',
        svgBytes('#00f')
      );
      const t = await addTemplate(
        ds,
        'Keep',
        tileData('#abcdef', [svgElement(iconPath)])
      );
      const before = t.templateData;
      const out = await buildExport(ds, {
        name: 'Keepers',
        members: [
          { templateId: t.id, mediaTypes: ['movie'], defaultEnabled: true },
        ],
      });
      await out.commit();
      const after = await ds
        .getRepository(OverlayTemplate)
        .findOneByOrFail({ id: t.id });
      expect(after.templateData).toBe(before);
      expect(after.templateData).toContain('legacy-c.svg');
    });
  });

  describe('export', () => {
    const member = (templateId: number) => ({
      templateId,
      mediaTypes: ['movie' as const],
      defaultEnabled: true,
    });

    it('records nothing until commit runs', async () => {
      const t = await addTemplate(ds, 'Solo', tileData('#999999'));
      const out = await buildExport(ds, {
        name: 'Pending',
        members: [member(t.id)],
      });
      expect(await ds.getRepository(OverlaySet).count()).toBe(0);
      expect(await ds.getRepository(OverlaySetMember).count()).toBe(0);
      await out.commit();
      expect(await ds.getRepository(OverlaySet).count()).toBe(1);
    });

    it('refuses built-in templates', async () => {
      const t = await addTemplate(ds, 'Preset', tileData('#999999'), {
        isDefault: true,
      });
      await expect(
        buildExport(ds, { name: 'X', members: [member(t.id)] })
      ).rejects.toMatchObject({
        status: 400,
        message: 'Built-in template. Duplicate it first.',
      });
    });

    it('refuses templates that belong to another set', async () => {
      const { uuid } = await installFirst();
      const owned = await memberOf(uuid, 'a');
      await expect(
        buildExport(ds, {
          name: 'Mine',
          members: [member(owned.templateId as number)],
        })
      ).rejects.toMatchObject({
        status: 400,
        message: 'Already in Test Set. Duplicate it first.',
      });
    });

    it('allows a template whose membership in another set is retired, and takes it over', async () => {
      const { uuid } = await installFirst();
      const newer = await setFile({
        uuid,
        revision: 2,
        templates: [{ key: 'a', name: 'Alpha', fill: '#111111' }],
      });
      await importZip(newer);
      const retired = await memberOf(uuid, 'b');
      expect(retired.retired).toBe(true);
      const out = await buildExport(ds, {
        name: 'Fresh',
        members: [member(retired.templateId as number)],
      });
      await out.commit();
      const sets = await listSets(ds);
      expect(sets.find((s) => s.name === 'Fresh')?.memberCount).toBe(1);
      expect(
        sets.find((s) => s.uuid === uuid)?.members.map((m) => m.key)
      ).toEqual(['a', 'c']);
    });

    it('enforces the archive entry cap with a clear message', async () => {
      const mappings = Array.from({ length: 100 }, (_, i) => ({
        value: String(i),
        iconPath: writeLegacyIcon(
          iconsDir,
          `cap-${i}.svg`,
          svgBytes(`#${(i + 4096).toString(16).padStart(6, '0')}`)
        ),
      }));
      const t = await addTemplate(
        ds,
        'Heavy',
        tileData('#000000', [
          {
            id: 'm',
            layerOrder: 1,
            type: 'mapped-icon',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            properties: { field: 'x', mappings },
          },
        ])
      );
      await expect(
        buildExport(ds, { name: 'Big', members: [member(t.id)] })
      ).rejects.toThrow(/too many icons/);
    });

    it('names the template and path when an icon file is missing', async () => {
      const t = await addTemplate(
        ds,
        'Ghost',
        tileData('#000000', [
          svgElement('/api/v1/posters/icons/user/does-not-exist.svg'),
        ])
      );
      await expect(
        buildExport(ds, { name: 'Gone', members: [member(t.id)] })
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringMatching(/Ghost.*does-not-exist\.svg/),
      });
    });

    it('re-exports an existing set: same uuid, existing keys, revision + 1, dropped members retire', async () => {
      const { uuid } = await installFirst();
      const a = await memberOf(uuid, 'a');
      const b = await memberOf(uuid, 'b');
      const extra = await addTemplate(
        ds,
        'Test Set · Delta Force',
        tileData('#444444')
      );
      const out = await buildExport(ds, {
        setUuid: uuid,
        name: 'Test Set',
        members: [
          member(extra.id),
          member(a.templateId as number),
          member(b.templateId as number),
        ],
      });
      await out.commit();
      const archive = await open(out.zip);
      expect(archive.manifest.set).toMatchObject({ uuid, revision: 2 });
      expect(archive.manifest.templates.map((t) => t.key)).toEqual([
        'delta-force',
        'a',
        'b',
      ]);
      expect(
        archive.manifest.templates.map((t) => t.placement.stackOrder)
      ).toEqual([0, 1, 2]);
      const set = await ds.getRepository(OverlaySet).findOneByOrFail({ uuid });
      expect(set.revision).toBe(2);
      expect(set.origin).toBe('imported');
      expect((await memberOf(uuid, 'c')).retired).toBe(true);
      expect((await memberOf(uuid, 'delta-force')).retired).toBe(false);
    });

    it('exports as new: fresh uuid, revision 1, source set untouched', async () => {
      const { uuid } = await installFirst();
      const extra = await addTemplate(ds, 'Standalone', tileData('#777777'));
      const out = await buildExport(ds, {
        setUuid: uuid,
        asNew: true,
        name: 'Fork',
        members: [member(extra.id)],
      });
      await out.commit();
      const archive = await open(out.zip);
      expect(archive.manifest.set.uuid).not.toBe(uuid);
      expect(archive.manifest.set.revision).toBe(1);
      const source = await ds
        .getRepository(OverlaySet)
        .findOneByOrFail({ uuid });
      expect(source.revision).toBe(1);
      const forked = await ds
        .getRepository(OverlaySet)
        .findOneByOrFail({ uuid: archive.manifest.set.uuid });
      expect(forked.origin).toBe('authored');
    });

    it('as new may reuse templates from the source set without stealing their membership', async () => {
      const { uuid } = await installFirst();
      const a = await memberOf(uuid, 'a');
      const out = await buildExport(ds, {
        setUuid: uuid,
        asNew: true,
        name: 'Derived',
        members: [member(a.templateId as number)],
      });
      await out.commit();
      expect((await memberOf(uuid, 'a')).templateId).toBe(a.templateId);
      expect(await ds.getRepository(OverlaySet).count()).toBe(1);
    });

    it('as new is all or nothing: one template held by another set means the file is new and nothing is recorded', async () => {
      const { uuid } = await installFirst();
      const a = await memberOf(uuid, 'a');
      const free = await addTemplate(ds, 'Free', tileData('#777777'));
      const out = await buildExport(ds, {
        setUuid: uuid,
        asNew: true,
        name: 'Mixed',
        members: [member(a.templateId as number), member(free.id)],
      });
      await out.commit();
      const archive = await open(out.zip);
      expect(archive.manifest.set.uuid).not.toBe(uuid);
      expect(archive.manifest.set.revision).toBe(1);
      expect(archive.manifest.templates).toHaveLength(2);
      expect(await ds.getRepository(OverlaySet).count()).toBe(1);
      expect(await ds.getRepository(OverlaySetMember).count()).toBe(3);
      expect((await memberOf(uuid, 'a')).templateId).toBe(a.templateId);
    });

    it('baselines members from the content that went into the file, not a reload at commit', async () => {
      const t = await addTemplate(ds, 'Solo', tileData('#999999'));
      const out = await buildExport(ds, {
        name: 'Pending',
        members: [member(t.id)],
      });
      const row = await ds
        .getRepository(OverlayTemplate)
        .findOneByOrFail({ id: t.id });
      row.templateData = JSON.stringify(tileData('#abcdef'));
      await ds.getRepository(OverlayTemplate).save(row);
      await out.commit();
      const [set] = await listSets(ds);
      expect(set.members[0].edited).toBe(true);
      const archive = await open(out.zip);
      expect(
        (await memberOf(archive.manifest.set.uuid, 'solo')).basePayloadHash
      ).toBe(hashTemplateRow(t));
    });

    it('stores the manifest hash of the exported file on the set', async () => {
      const t = await addTemplate(ds, 'Solo', tileData('#999999'));
      const out = await buildExport(ds, {
        name: 'Hashed',
        members: [member(t.id)],
      });
      await out.commit();
      const archive = await open(out.zip);
      const set = await ds
        .getRepository(OverlaySet)
        .findOneByOrFail({ uuid: archive.manifest.set.uuid });
      expect(set.manifestHash).toBe(archive.manifestHash);
    });

    it('refuses a file bigger than the upload limit or beyond the import ratio, and records nothing', async () => {
      const t = await addTemplate(ds, 'Solo', tileData('#999999'));
      const body = { name: 'Big', members: [member(t.id)] };
      await expect(
        buildExport(ds, body, { limits: { maxZipBytes: 10 } })
      ).rejects.toMatchObject({ status: 400, message: /too large/ });
      await expect(
        buildExport(ds, body, { limits: { maxRatio: 1 } })
      ).rejects.toMatchObject({ status: 400, message: /import checks/ });
      expect(await ds.getRepository(OverlaySet).count()).toBe(0);
      await expect(buildExport(ds, body)).resolves.toBeDefined();
    });

    it('builds member keys: strips the set prefix, slugs, de-duplicates', () => {
      const taken = new Set<string>(['badge']);
      expect(memberKeyFor('Lounge · Badge', 'Lounge', taken)).toBe('badge-2');
      expect(memberKeyFor('  Ünï Çode!! ', 'Lounge', new Set())).toBe('n-ode');
      expect(memberKeyFor('!!!', 'Lounge', new Set())).toBe('template');
      expect(memberKeyFor('x'.repeat(100), 'S', new Set())).toHaveLength(64);
      const long = 'y'.repeat(64);
      expect(memberKeyFor(long, 'S', new Set([long]))).toHaveLength(64);
    });
  });

  describe('prefill', () => {
    it('derives placement from library configs and falls back to target tags', async () => {
      const onLib = await addTemplate(
        ds,
        'On lib',
        tileData('#111111', [
          {
            id: 'txt',
            layerOrder: 2,
            type: 'text',
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            properties: { fontFamily: 'Nope Sans' },
          },
        ])
      );
      const other = await addTemplate(ds, 'Other', tileData('#222222'));
      const loose = await addTemplate(ds, 'Loose', tileData('#333333'), {}, [
        'target:season',
      ]);
      const looseMain = await addTemplate(ds, 'Main', tileData('#444444'));
      const libs = ds.getRepository(OverlayLibraryConfig);
      await libs.save(
        new OverlayLibraryConfig({
          libraryId: '1',
          libraryName: 'Movies',
          mediaType: 'movie',
          enabledOverlays: [
            { templateId: other.id, enabled: false, layerOrder: 1 },
            { templateId: onLib.id, enabled: true, layerOrder: 5 },
          ],
        })
      );
      await libs.save(
        new OverlayLibraryConfig({
          libraryId: '2',
          libraryName: 'TV',
          mediaType: 'show',
          enabledOverlays: [
            { templateId: onLib.id, enabled: false, layerOrder: 0 },
            { templateId: other.id, enabled: false, layerOrder: 3 },
            { templateId: 999, enabled: true, layerOrder: 9 },
          ],
        })
      );
      const result = await buildPrefill(ds, [
        onLib.id,
        other.id,
        loose.id,
        looseMain.id,
      ]);
      expect(result.templates).toEqual([
        {
          templateId: onLib.id,
          mediaTypes: ['movie', 'show'],
          stackOrder: 0,
          defaultEnabled: true,
        },
        {
          templateId: other.id,
          mediaTypes: ['movie', 'show'],
          stackOrder: 1,
          defaultEnabled: false,
        },
        {
          templateId: loose.id,
          mediaTypes: ['show'],
          stackOrder: 2,
          defaultEnabled: true,
        },
        {
          templateId: looseMain.id,
          mediaTypes: ['movie', 'show'],
          stackOrder: 3,
          defaultEnabled: true,
        },
      ]);
      expect(result.fonts).toEqual(['Nope Sans']);
      expect(result.set).toBeUndefined();
    });

    it('returns name and next revision for an existing set', async () => {
      const { uuid } = await installFirst();
      const a = await memberOf(uuid, 'a');
      const result = await buildPrefill(ds, [a.templateId as number], uuid);
      expect(result.set).toEqual({ name: 'Test Set', nextRevision: 2 });
    });
  });

  describe('list', () => {
    it('reports members, shortId, counts and edited state', async () => {
      const { uuid } = await installFirst();
      const a = await memberOf(uuid, 'a');
      const row = await ds
        .getRepository(OverlayTemplate)
        .findOneByOrFail({ id: a.templateId as number });
      row.templateData = JSON.stringify(tileData('#fedcba'));
      await ds.getRepository(OverlayTemplate).save(row);
      const [set] = await listSets(ds);
      expect(set.shortId).toBe(uuid.slice(0, 6));
      expect(set.memberCount).toBe(3);
      expect(set.editedCount).toBe(1);
      expect(set.members.find((m) => m.key === 'a')?.edited).toBe(true);
      expect(set.members.find((m) => m.key === 'b')?.edited).toBe(false);
      expect(set.origin).toBe('imported');
    });
  });

  describe('import', () => {
    it('re-importing the same file changes nothing: no rows, no updatedAt, no icon files', async () => {
      const svg = svgBytes('#abc123');
      const uuid = newUuid();
      const sha = (await import('crypto'))
        .createHash('sha256')
        .update(svg)
        .digest('hex')
        .slice(0, 16);
      const token = `set-asset:${sha}.svg`;
      const zip = await setFile({
        uuid,
        revision: 1,
        assets: [svg],
        templates: [
          {
            key: 'a',
            name: 'Alpha',
            templateData: tileData('#101010', [svgElement(token)]),
          },
          { key: 'b', name: 'Bravo', fill: '#202020' },
        ],
      });
      await importZip(zip);
      const before = await ds
        .getRepository(OverlayTemplate)
        .find({ order: { id: 'ASC' } });
      const filesBefore = iconFiles();
      const mtimes = filesBefore.map(
        (f) => fs.statSync(path.join(iconsDir, f)).mtimeMs
      );
      await new Promise((r) => setTimeout(r, 15));

      const second = await importZip(zip);
      expect(second.rows.map((r) => r.outcome)).toEqual([
        'unchanged',
        'unchanged',
      ]);
      expect(second.newOnReimport).toBe(false);
      const after = await ds
        .getRepository(OverlayTemplate)
        .find({ order: { id: 'ASC' } });
      expect(after.map((t) => t.updatedAt.getTime())).toEqual(
        before.map((t) => t.updatedAt.getTime())
      );
      expect(after.map((t) => t.templateData)).toEqual(
        before.map((t) => t.templateData)
      );
      expect(iconFiles()).toEqual(filesBefore);
      expect(
        filesBefore.map((f) => fs.statSync(path.join(iconsDir, f)).mtimeMs)
      ).toEqual(mtimes);
      expect(await templateCount()).toBe(2);
    });

    describe('same revision, same file', () => {
      const exportWithLegacyIcon = async () => {
        const iconPath = writeLegacyIcon(
          iconsDir,
          'own-a.svg',
          svgBytes('#0a0a0a')
        );
        const a = await addTemplate(
          ds,
          'Own · A',
          tileData('#123456', [svgElement(iconPath)])
        );
        const b = await addTemplate(ds, 'Own · B', tileData('#654321'));
        const out = await buildExport(ds, {
          name: 'Own',
          members: [a, b].map((t) => ({
            templateId: t.id,
            mediaTypes: ['movie' as const],
            defaultEnabled: true,
          })),
        });
        await out.commit();
        return out.zip;
      };

      it('importing your own exported file changes nothing', async () => {
        const zip = await exportWithLegacyIcon();
        const before = await ds
          .getRepository(OverlayTemplate)
          .find({ order: { id: 'ASC' } });
        const members = await ds.getRepository(OverlaySetMember).find();
        const seen = await inspect(zip);
        expect(seen.direction).toBe('same');
        expect(seen.rows.map((r) => r.status)).toEqual([
          'unchanged',
          'unchanged',
        ]);
        const result = await importZip(zip);
        expect(result.rows.map((r) => r.outcome)).toEqual([
          'unchanged',
          'unchanged',
        ]);
        expect(
          await ds.getRepository(OverlayTemplate).find({ order: { id: 'ASC' } })
        ).toEqual(before);
        expect(await ds.getRepository(OverlaySetMember).find()).toEqual(
          members
        );
      });

      it('leaves an edited template edited and untouched', async () => {
        const zip = await exportWithLegacyIcon();
        const a = await ds
          .getRepository(OverlayTemplate)
          .findOneByOrFail({ name: 'Own · A' });
        a.templateData = JSON.stringify(tileData('#fedcba'));
        await ds.getRepository(OverlayTemplate).save(a);
        const before = await ds
          .getRepository(OverlayTemplate)
          .find({ order: { id: 'ASC' } });
        const members = await ds.getRepository(OverlaySetMember).find();
        expect((await inspect(zip)).rows.map((r) => r.status)).toEqual([
          'edited',
          'unchanged',
        ]);
        const result = await importZip(zip);
        expect(result.rows.map((r) => r.outcome)).toEqual([
          'kept',
          'unchanged',
        ]);
        expect(
          await ds.getRepository(OverlayTemplate).find({ order: { id: 'ASC' } })
        ).toEqual(before);
        expect(await ds.getRepository(OverlaySetMember).find()).toEqual(
          members
        );
      });

      it('still brings back a template you deleted, without touching the others', async () => {
        const zip = await exportWithLegacyIcon();
        const b = await ds
          .getRepository(OverlayTemplate)
          .findOneByOrFail({ name: 'Own · B' });
        await ds.getRepository(OverlayTemplate).delete({ id: b.id });
        const a = await ds
          .getRepository(OverlayTemplate)
          .findOneByOrFail({ name: 'Own · A' });
        const seen = await inspect(zip);
        expect(seen.rows.map((r) => r.status)).toEqual(['unchanged', 'new']);
        const result = await importZip(zip);
        expect(result.rows.map((r) => r.outcome)).toEqual([
          'unchanged',
          'created',
        ]);
        expect(
          await ds.getRepository(OverlayTemplate).findOneByOrFail({ id: a.id })
        ).toEqual(a);
      });
    });

    it('a newer file with one changed member updates only that one, in place', async () => {
      const { uuid } = await installFirst();
      const idsBefore = (
        await ds.getRepository(OverlayTemplate).find({ order: { id: 'ASC' } })
      ).map((t) => t.id);
      const v2 = await setFile({
        uuid,
        revision: 2,
        templates: [
          { key: 'a', name: 'Alpha', fill: '#111111' },
          { key: 'b', name: 'Bravo', fill: '#bbbbbb' },
          { key: 'c', name: 'Charlie', fill: '#333333' },
        ],
      });
      const seen = await inspect(v2);
      expect(seen.direction).toBe('newer');
      expect(seen.installedRevision).toBe(1);
      expect(seen.rows.map((r) => [r.key, r.status])).toEqual([
        ['a', 'unchanged'],
        ['b', 'update'],
        ['c', 'unchanged'],
      ]);
      const result = await importZip(v2);
      expect(result.rows.map((r) => r.outcome)).toEqual([
        'unchanged',
        'updated',
        'unchanged',
      ]);
      const rows = await ds
        .getRepository(OverlayTemplate)
        .find({ order: { id: 'ASC' } });
      expect(rows.map((t) => t.id)).toEqual(idsBefore);
      expect(rows[1].templateData).toContain('#bbbbbb');
      const members = await ds.getRepository(OverlaySetMember).find();
      for (const m of members) {
        const live = rows.find((r) => r.id === m.templateId) as OverlayTemplate;
        expect(m.basePayloadHash).toBe(hashTemplateRow(live));
      }
      const set = await ds.getRepository(OverlaySet).findOneByOrFail({ uuid });
      expect(set.revision).toBe(2);
    });

    it('a placement-only change leaves every row unchanged but still updates the members', async () => {
      const { uuid } = await installFirst();
      const v2 = await setFile({
        uuid,
        revision: 2,
        templates: [
          {
            key: 'a',
            name: 'Alpha',
            fill: '#111111',
            stackOrder: 7,
            mediaTypes: ['show'],
            defaultEnabled: false,
          },
          { key: 'b', name: 'Bravo', fill: '#222222', stackOrder: 1 },
          { key: 'c', name: 'Charlie', fill: '#333333', stackOrder: 2 },
        ],
      });
      const seen = await inspect(v2);
      expect(seen.rows.every((r) => r.status === 'unchanged')).toBe(true);
      await importZip(v2);
      const a = await memberOf(uuid, 'a');
      expect(a.stackOrder).toBe(7);
      expect(a.getMediaTypes()).toEqual(['show']);
      expect(a.defaultEnabled).toBe(false);
    });

    it('renaming a template never makes it edited, and a name survives an update', async () => {
      const { uuid } = await installFirst();
      const b = await memberOf(uuid, 'b');
      const repo = ds.getRepository(OverlayTemplate);
      const row = await repo.findOneByOrFail({ id: b.templateId as number });
      row.name = 'My Bravo';
      row.description = 'mine';
      await repo.save(row);
      const unchangedFile = await setFile({
        uuid,
        revision: 2,
        templates: [
          { key: 'a', name: 'Alpha', fill: '#111111' },
          { key: 'b', name: 'Bravo', fill: '#222222' },
          { key: 'c', name: 'Charlie', fill: '#333333' },
        ],
      });
      expect((await inspect(unchangedFile)).rows.map((r) => r.status)).toEqual([
        'unchanged',
        'unchanged',
        'unchanged',
      ]);
      const updating = await setFile({
        uuid,
        revision: 2,
        templates: [
          { key: 'a', name: 'Alpha', fill: '#111111' },
          { key: 'b', name: 'Bravo v2', fill: '#999999' },
          { key: 'c', name: 'Charlie', fill: '#333333' },
        ],
      });
      expect((await inspect(updating)).rows[1].status).toBe('update');
      await importZip(updating);
      const after = await repo.findOneByOrFail({ id: b.templateId as number });
      expect(after.name).toBe('My Bravo');
      expect(after.description).toBe('mine');
      expect(after.templateData).toContain('#999999');
    });

    describe('edited members', () => {
      const edit = async (uuid: string) => {
        const b = await memberOf(uuid, 'b');
        const repo = ds.getRepository(OverlayTemplate);
        const row = await repo.findOneByOrFail({ id: b.templateId as number });
        row.setTemplateData(tileData('#eeeeee') as never);
        row.setTags(['mine']);
        row.name = 'My Bravo';
        await repo.save(row);
        return {
          id: b.templateId as number,
          bytes: (await repo.findOneByOrFail({ id: row.id })).templateData,
        };
      };
      const v2 = (uuid: string) =>
        setFile({
          uuid,
          revision: 2,
          templates: [
            { key: 'a', name: 'Alpha', fill: '#111111' },
            { key: 'b', name: 'Bravo', fill: '#999999' },
            { key: 'c', name: 'Charlie', fill: '#333333' },
          ],
        });

      it('is reported edited and kept by default', async () => {
        const { uuid } = await installFirst();
        const edited = await edit(uuid);
        const file = await v2(uuid);
        expect((await inspect(file)).rows[1].status).toBe('edited');
        const result = await importZip(file);
        expect(rowOf(result, 'b').outcome).toBe('kept');
        const live = await ds
          .getRepository(OverlayTemplate)
          .findOneByOrFail({ id: edited.id });
        expect(live.templateData).toBe(edited.bytes);
        const member = await memberOf(uuid, 'b');
        expect(member.basePayloadHash).not.toBe(hashTemplateRow(live));
      });

      it('replace updates in place and keeps the name', async () => {
        const { uuid } = await installFirst();
        const edited = await edit(uuid);
        const result = await importZip(await v2(uuid), { replace: ['b'] });
        expect(rowOf(result, 'b').outcome).toBe('replaced');
        const live = await ds
          .getRepository(OverlayTemplate)
          .findOneByOrFail({ id: edited.id });
        expect(live.templateData).toContain('#999999');
        expect(live.name).toBe('My Bravo');
        expect(live.getTags()).toEqual([]);
        expect((await memberOf(uuid, 'b')).basePayloadHash).toBe(
          hashTemplateRow(live)
        );
      });

      it('copy adds a "(set rN)" template that is not a member and leaves the original alone', async () => {
        const { uuid } = await installFirst();
        const edited = await edit(uuid);
        const result = await importZip(await v2(uuid), { copy: ['b'] });
        expect(rowOf(result, 'b').outcome).toBe('copied');
        const copy = await ds
          .getRepository(OverlayTemplate)
          .findOneByOrFail({ name: 'Bravo (set r2)' });
        expect(copy.templateData).toContain('#999999');
        expect(
          await ds
            .getRepository(OverlaySetMember)
            .countBy({ templateId: copy.id })
        ).toBe(0);
        const live = await ds
          .getRepository(OverlayTemplate)
          .findOneByOrFail({ id: edited.id });
        expect(live.templateData).toBe(edited.bytes);
      });

      it.each([
        ['replace', 'replaced'],
        ['copy', 'copied'],
      ] as const)(
        'the summary %s button works by re-sending the same file',
        async (choice, outcome) => {
          const { uuid } = await installFirst();
          await edit(uuid);
          const file = await v2(uuid);
          expect(rowOf(await importZip(file), 'b').outcome).toBe('kept');
          expect((await inspect(file)).rows[1].status).toBe('edited');
          const again = await importZip(file, { [choice]: ['b'] });
          expect(rowOf(again, 'b').outcome).toBe(outcome);
        }
      );

      it('an edit the newer file does not touch stays unchanged and unflagged', async () => {
        const { uuid } = await installFirst();
        const edited = await edit(uuid);
        const sameAsV1 = await setFile({
          uuid,
          revision: 2,
          templates: [
            { key: 'a', name: 'Alpha', fill: '#111111' },
            { key: 'b', name: 'Bravo', fill: '#222222' },
            { key: 'c', name: 'Charlie', fill: '#333333' },
          ],
        });
        expect((await inspect(sameAsV1)).rows[1].status).toBe('unchanged');
        const result = await importZip(sameAsV1);
        expect(rowOf(result, 'b').outcome).toBe('unchanged');
        const live = await ds
          .getRepository(OverlayTemplate)
          .findOneByOrFail({ id: edited.id });
        expect(live.templateData).toBe(edited.bytes);
        const member = await memberOf(uuid, 'b');
        expect(member.basePayloadHash).not.toBe(hashTemplateRow(live));
      });

      it('an edit that lands on the newer file content stops counting as edited', async () => {
        const { uuid } = await installFirst();
        const b = await memberOf(uuid, 'b');
        const repo = ds.getRepository(OverlayTemplate);
        const row = await repo.findOneByOrFail({ id: b.templateId as number });
        row.setTemplateData(tileData('#999999') as never);
        await repo.save(row);
        expect((await listSets(ds))[0].editedCount).toBe(1);
        const result = await importZip(await v2(uuid));
        expect(rowOf(result, 'b').outcome).toBe('unchanged');
        expect((await listSets(ds))[0].editedCount).toBe(0);
      });

      it('rejects copy on a member that was not edited', async () => {
        const { uuid } = await installFirst();
        const before = await templateCount();
        await expect(
          importZip(await v2(uuid), { copy: ['b'] })
        ).rejects.toMatchObject({ status: 400 });
        expect(await templateCount()).toBe(before);
      });
    });

    it('reports an older revision and needs allowOlder', async () => {
      const { uuid } = await installFirst();
      await importZip(
        await setFile({
          uuid,
          revision: 3,
          templates: [{ key: 'a', name: 'Alpha', fill: '#111111' }],
        })
      );
      const old = await setFile({
        uuid,
        revision: 2,
        templates: [{ key: 'a', name: 'Alpha', fill: '#555555' }],
      });
      expect((await inspect(old)).direction).toBe('older');
      await expect(importZip(old)).rejects.toMatchObject({
        status: 409,
        code: 'OLDER_REVISION',
        message: 'This is revision 2 of Test Set. You have revision 3.',
      });
      const ok = await importZip(old, { allowOlder: true });
      expect(rowOf(ok, 'a').outcome).toBe('updated');
      const set = await ds.getRepository(OverlaySet).findOneByOrFail({ uuid });
      expect(set.revision).toBe(2);
    });

    it('offers a deleted member template as new again, and the member row is reused', async () => {
      const { uuid, v1 } = await installFirst();
      const b = await memberOf(uuid, 'b');
      await ds
        .getRepository(OverlayTemplate)
        .delete({ id: b.templateId as number });
      const seen = await inspect(v1);
      expect(seen.rows.map((r) => r.status)).toEqual([
        'unchanged',
        'new',
        'unchanged',
      ]);
      const result = await importZip(v1);
      expect(rowOf(result, 'b').outcome).toBe('created');
      expect(result.newOnReimport).toBe(true);
      const members = await ds.getRepository(OverlaySetMember).find();
      expect(members).toHaveLength(3);
      const again = await memberOf(uuid, 'b');
      expect(again.templateId).not.toBeNull();
      const live = await ds
        .getRepository(OverlayTemplate)
        .findOneByOrFail({ id: again.templateId as number });
      expect(again.basePayloadHash).toBe(hashTemplateRow(live));
    });

    it('retires members missing from a newer file without touching their templates', async () => {
      const { uuid } = await installFirst();
      const c = await memberOf(uuid, 'c');
      const result = await importZip(
        await setFile({
          uuid,
          revision: 2,
          templates: [
            { key: 'a', name: 'Alpha', fill: '#111111' },
            { key: 'b', name: 'Bravo', fill: '#222222' },
          ],
        })
      );
      expect(rowOf(result, 'c').outcome).toBe('retired');
      expect((await listSets(ds))[0].memberCount).toBe(2);
      expect((await memberOf(uuid, 'c')).retired).toBe(true);
      expect(
        await ds
          .getRepository(OverlayTemplate)
          .countBy({ id: c.templateId as number })
      ).toBe(1);
    });

    it('a new key in a newer file is created and flagged newOnReimport', async () => {
      const { uuid } = await installFirst();
      const result = await importZip(
        await setFile({
          uuid,
          revision: 2,
          templates: [
            { key: 'a', name: 'Alpha', fill: '#111111' },
            { key: 'b', name: 'Bravo', fill: '#222222' },
            { key: 'c', name: 'Charlie', fill: '#333333' },
            { key: 'd', name: 'Alpha', fill: '#444444' },
          ],
        })
      );
      expect(rowOf(result, 'd').outcome).toBe('created');
      expect(result.newOnReimport).toBe(true);
      expect(rowOf(result, 'd').name).toBe('Alpha (1)');
      expect((await memberOf(uuid, 'd')).revisionAdded).toBe(2);
    });

    it('skipping every new template on a first import writes nothing', async () => {
      const zip = await setFile({
        uuid: newUuid(),
        revision: 1,
        templates: [{ key: 'a', fill: '#111111' }],
      });
      await expect(importZip(zip, { skip: ['a'] })).rejects.toMatchObject({
        status: 400,
      });
      expect(await templateCount()).toBe(0);
      expect(await ds.getRepository(OverlaySet).count()).toBe(0);
    });

    it('copying an edited template twice at the same revision makes one copy', async () => {
      const { uuid } = await installFirst();
      const a = await memberOf(uuid, 'a');
      const row = await ds
        .getRepository(OverlayTemplate)
        .findOneByOrFail({ id: a.templateId as number });
      row.templateData = JSON.stringify(tileData('#fedcba'));
      await ds.getRepository(OverlayTemplate).save(row);
      const templates = [
        { key: 'a', name: 'Alpha', fill: '#aaaaaa' },
        { key: 'b', name: 'Bravo', fill: '#222222' },
        { key: 'c', name: 'Charlie', fill: '#333333' },
      ];
      const first = await importZip(
        await setFile({ uuid, revision: 2, templates }),
        { copy: ['a'] }
      );
      expect(rowOf(first, 'a').outcome).toBe('copied');
      const second = await importZip(
        await setFile({
          uuid,
          revision: 2,
          templates: [
            ...templates,
            { key: 'd', name: 'Delta', fill: '#444444' },
          ],
        }),
        { copy: ['a'] }
      );
      expect(rowOf(second, 'a').outcome).toBe('unchanged');
      expect(rowOf(second, 'a').name).toBe('Alpha (set r2)');
      const copies = await ds
        .getRepository(OverlayTemplate)
        .find({ where: { isActive: true } });
      expect(
        copies.filter((t) => t.name.startsWith('Alpha (set'))
      ).toHaveLength(1);
    });

    it('rechecks direction inside the transaction', async () => {
      const { uuid } = await installFirst();
      const before = await ds
        .getRepository(OverlayTemplate)
        .find({ order: { id: 'ASC' } });
      const archive = await open(
        await setFile({
          uuid,
          revision: 2,
          templates: [{ key: 'a', name: 'Alpha', fill: '#abcabc' }],
        })
      );
      await expect(
        importArchive(ds, archive, choicesFor(archive), {
          beforeTransaction: async () => {
            await ds
              .getRepository(OverlaySet)
              .update({ uuid }, { revision: 5 });
          },
        })
      ).rejects.toMatchObject({ status: 409, code: 'OLDER_REVISION' });
      expect(
        await ds.getRepository(OverlayTemplate).find({ order: { id: 'ASC' } })
      ).toEqual(before);
      expect(
        (await ds.getRepository(OverlaySet).findOneByOrFail({ uuid })).revision
      ).toBe(5);
    });

    it('rechecks choices inside the transaction', async () => {
      const { uuid } = await installFirst();
      const a = await memberOf(uuid, 'a');
      const live = await ds
        .getRepository(OverlayTemplate)
        .findOneByOrFail({ id: a.templateId as number });
      const original = live.templateData;
      live.templateData = JSON.stringify(tileData('#fedcba'));
      await ds.getRepository(OverlayTemplate).save(live);
      const archive = await open(
        await setFile({
          uuid,
          revision: 2,
          templates: [{ key: 'a', name: 'Alpha', fill: '#abcabc' }],
        })
      );
      const count = await templateCount();
      await expect(
        importArchive(ds, archive, choicesFor(archive, { copy: ['a'] }), {
          beforeTransaction: async () => {
            await ds
              .getRepository(OverlayTemplate)
              .update({ id: live.id }, { templateData: original });
          },
        })
      ).rejects.toMatchObject({ status: 400, message: /hasn't been edited/ });
      expect(await templateCount()).toBe(count);
      expect(
        (await ds.getRepository(OverlaySet).findOneByOrFail({ uuid })).revision
      ).toBe(1);
    });

    it('rejects a stale manifest hash with 409', async () => {
      const zip = await setFile({
        uuid: newUuid(),
        revision: 1,
        templates: [{ key: 'a', fill: '#111111' }],
      });
      const archive = await open(zip);
      await expect(
        importArchive(
          ds,
          archive,
          choicesFor(archive, { expectManifestHash: 'sha256:00' })
        )
      ).rejects.toMatchObject({ status: 409 });
      expect(await templateCount()).toBe(0);
    });

    it('rejects choices that name unknown keys or conflict', async () => {
      const zip = await setFile({
        uuid: newUuid(),
        revision: 1,
        templates: [{ key: 'a', fill: '#111111' }],
      });
      await expect(importZip(zip, { skip: ['nope'] })).rejects.toMatchObject({
        status: 400,
      });
      await expect(
        importZip(zip, { skip: ['a'], replace: ['a'] })
      ).rejects.toMatchObject({ status: 400 });
      await expect(importZip(zip, { replace: ['a'] })).rejects.toMatchObject({
        status: 400,
      });
    });

    it('a skipped new template is not created while the rest are', async () => {
      const zip = await setFile({
        uuid: newUuid(),
        revision: 1,
        templates: [
          { key: 'a', fill: '#111111' },
          { key: 'b', fill: '#222222' },
        ],
      });
      const result = await importZip(zip, { skip: ['b'] });
      expect(result.rows.map((r) => r.outcome)).toEqual(['created', 'skipped']);
      expect(await templateCount()).toBe(1);
      expect(await ds.getRepository(OverlaySetMember).count()).toBe(1);
    });

    it('never touches library configs', async () => {
      const libs = ds.getRepository(OverlayLibraryConfig);
      await libs.save(
        new OverlayLibraryConfig({
          libraryId: '1',
          libraryName: 'Movies',
          mediaType: 'movie',
          enabledOverlays: [],
        })
      );
      await installFirst();
      const lib = await libs.findOneByOrFail({ libraryId: '1' });
      expect(lib.enabledOverlays).toEqual([]);
    });

    it('reports a wrong set and missing fonts at inspect', async () => {
      const { uuid } = await installFirst();
      const other = await setFile({
        uuid: newUuid(),
        name: 'Other Set',
        revision: 1,
        templates: [{ key: 'a', fill: '#111111' }],
        mutate: (m) => {
          m.requires = {
            fonts: ['Nope Sans', 'Arial, sans-serif'],
            collections: [{ ref: 'c1', name: 'Top' }],
          };
        },
      });
      await expect(
        inspectArchive(ds, await open(other), { expectSetUuid: uuid })
      ).rejects.toMatchObject({
        status: 409,
        code: 'WRONG_SET',
        message:
          'This file is Other Set, not Test Set. Use Import on the toolbar instead.',
      });
      const seen = await inspectArchive(
        ds,
        await open(other),
        {},
        { installedFonts: async () => new Set(['arial']) }
      );
      expect(seen.missingFonts).toEqual(['Nope Sans']);
      expect(seen.collections).toEqual([{ ref: 'c1', name: 'Top' }]);
      expect(seen.direction).toBe('new');
      expect(seen.installedRevision).toBeNull();
    });

    it('stores set assets once, content-addressed, and points templates at them', async () => {
      const svg = svgBytes('#13579b');
      const sha = (await import('crypto'))
        .createHash('sha256')
        .update(svg)
        .digest('hex')
        .slice(0, 16);
      const zip = await setFile({
        uuid: newUuid(),
        revision: 1,
        assets: [svg],
        templates: [
          {
            key: 'a',
            templateData: tileData('#111111', [
              svgElement(`set-asset:${sha}.svg`),
            ]),
          },
        ],
      });
      await importZip(zip);
      expect(fs.existsSync(path.join(iconsDir, `set-${sha}.svg`))).toBe(true);
      const row = await ds
        .getRepository(OverlayTemplate)
        .findOneByOrFail({ id: 1 });
      expect(row.templateData).toContain(
        `/api/v1/posters/icons/user/set-${sha}.svg`
      );
    });
  });

  describe('hostile files', () => {
    const snapshot = async () => ({
      templates: await templateCount(),
      sets: await ds.getRepository(OverlaySet).count(),
      icons: iconFiles(),
    });

    const expectRejected = async (
      zip: Buffer,
      code: string,
      run: 'inspect' | 'import' = 'inspect'
    ) => {
      const before = await snapshot();
      const attempt = async () => {
        const archive = await readArchive(zip);
        if (archive.kind !== 'set') throw new Error('unexpected kind');
        if (run === 'import') {
          await importArchive(ds, archive, choicesFor(archive));
        }
      };
      await expect(attempt()).rejects.toMatchObject({ code });
      expect(await snapshot()).toEqual(before);
    };

    const good = () => ({
      uuid: newUuid(),
      revision: 1,
      templates: [{ key: 'a', fill: '#111111' }],
    });

    const corrupt = (zip: Buffer, name: string) => {
      const out = Buffer.from(zip);
      const header = out.indexOf(Buffer.from(name)) - 30;
      const start = header + 30 + name.length + out.readUInt16LE(header + 28);
      out[start] = 0xff;
      out[start + 1] = 0xff;
      return out;
    };

    it('maps an unreadable set.json to NOT_OVERLAY_FILE and an unreadable asset to INVALID_SET', async () => {
      const svg = svgBytes('#aabbcc');
      const sha = (await import('crypto'))
        .createHash('sha256')
        .update(svg)
        .digest('hex')
        .slice(0, 16);
      const zip = await setFile({
        uuid: newUuid(),
        revision: 1,
        assets: [svg],
        templates: [
          {
            key: 'a',
            templateData: tileData('#111111', [
              svgElement(`set-asset:${sha}.svg`),
            ]),
          },
        ],
      });
      await expectRejected(corrupt(zip, 'set.json'), 'NOT_OVERLAY_FILE');
      await expectRejected(
        corrupt(zip, `assets/${sha}.svg`),
        'INVALID_SET',
        'import'
      );
    });

    it('rejects a traversal entry', async () => {
      await expectRejected(
        await setFile({ ...good(), extra: { 'assets/../evil.txt': 'x' } }),
        'INVALID_SET',
        'import'
      );
    });

    it('rejects an asset whose bytes do not match the listed sha', async () => {
      const svg = svgBytes('#aabbcc');
      const sha = (await import('crypto'))
        .createHash('sha256')
        .update(svg)
        .digest('hex')
        .slice(0, 16);
      await expectRejected(
        await setFile({
          uuid: newUuid(),
          revision: 1,
          assets: [svg],
          templates: [
            {
              key: 'a',
              templateData: tileData('#111111', [
                svgElement(`set-asset:${sha}.svg`),
              ]),
            },
          ],
          assetOverrides: { [`assets/${sha}.svg`]: svgBytes('#ffffff') },
        }),
        'INVALID_SET',
        'import'
      );
    });

    it('rejects an SVG with a script even when the checksum is right', async () => {
      const evil = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>'
      );
      const sha = (await import('crypto'))
        .createHash('sha256')
        .update(evil)
        .digest('hex')
        .slice(0, 16);
      await expectRejected(
        await setFile({
          uuid: newUuid(),
          revision: 1,
          assets: [evil],
          templates: [
            {
              key: 'a',
              templateData: tileData('#111111', [
                svgElement(`set-asset:${sha}.svg`),
              ]),
            },
          ],
        }),
        'INVALID_SET',
        'import'
      );
    });

    it('rejects an unknown format version', async () => {
      await expectRejected(
        await setFile({
          ...good(),
          mutate: (m) => {
            m.formatVersion = 2;
          },
        }),
        'NEWER_FORMAT',
        'import'
      );
    });

    it('rejects a tampered content hash', async () => {
      await expectRejected(
        await setFile({
          ...good(),
          mutate: (m) => {
            (m.templates as { contentHash: string }[])[0].contentHash =
              'sha256:' + '0'.repeat(64);
          },
        }),
        'INVALID_SET',
        'import'
      );
    });

    it('treats an unrelated zip, garbage and unparseable set.json as not an overlay file', async () => {
      await expectRejected(
        await zipOf({ 'readme.txt': 'hi' }),
        'NOT_OVERLAY_FILE'
      );
      await expectRejected(
        Buffer.from('this is not a zip'),
        'NOT_OVERLAY_FILE'
      );
      await expectRejected(
        await zipOf({ 'set.json': '{nope' }),
        'NOT_OVERLAY_FILE'
      );
    });

    it('hands a single-template zip back as kind template', async () => {
      const archive = await readArchive(await zipOf({ 'template.json': '{}' }));
      expect(archive.kind).toBe('template');
    });
  });
});

describe('error type', () => {
  it('carries status and code', () => {
    const e = new SetRequestError(409, 'x', 'WRONG_SET');
    expect([e.status, e.code]).toEqual([409, 'WRONG_SET']);
  });
});
