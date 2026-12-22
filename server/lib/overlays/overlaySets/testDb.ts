import { MediaItemMetadata } from '@server/entity/MediaItemMetadata';
import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import { DataSource } from 'typeorm';

export const db = { ds: undefined as unknown as DataSource };

export const libraries = [
  { key: '1', name: 'Movies', type: 'movie' as const },
  { key: '2', name: 'Shows', type: 'show' as const },
];

export async function openDb(): Promise<void> {
  db.ds = new DataSource({
    type: 'sqlite',
    database: ':memory:',
    synchronize: true,
    entities: [
      OverlayTemplate,
      OverlayLibraryConfig,
      OverlaySet,
      OverlaySetMember,
      MediaItemMetadata,
    ],
  });
  await db.ds.initialize();
}

export const closeDb = (): Promise<void> => db.ds.destroy();

export async function makeTemplate(
  name: string,
  tags: string[] = [],
  isDefault = false
): Promise<OverlayTemplate> {
  const row = new OverlayTemplate({
    name,
    type: 'generic',
    isDefault,
    isActive: true,
  });
  row.setTemplateData({ width: 1000, height: 1500, elements: [] });
  row.setTags(tags);
  return db.ds.getRepository(OverlayTemplate).save(row);
}

export const makeSet = (uuid = 'set-1'): Promise<OverlaySet> =>
  db.ds
    .getRepository(OverlaySet)
    .save(new OverlaySet({ uuid, name: 'Set', origin: 'authored' }));

export async function makeMember(
  set: OverlaySet,
  template: OverlayTemplate,
  stackOrder: number,
  extra: Partial<{
    defaultEnabled: boolean;
    retired: boolean;
    mediaTypes: ('movie' | 'show')[];
  }> = {}
): Promise<OverlaySetMember> {
  const member = new OverlaySetMember({
    setId: set.id,
    memberKey: `m-${template.id}`,
    templateId: template.id,
    basePayloadHash: 'h',
    stackOrder,
    defaultEnabled: extra.defaultEnabled ?? true,
    retired: extra.retired ?? false,
    revisionAdded: 1,
  });
  member.setMediaTypes(extra.mediaTypes ?? ['movie', 'show']);
  return db.ds.getRepository(OverlaySetMember).save(member);
}

export const makeConfig = (
  libraryId: string,
  init: Partial<OverlayLibraryConfig>
): Promise<OverlayLibraryConfig> => {
  const lib = libraries.find((l) => l.key === libraryId)!;
  return db.ds.getRepository(OverlayLibraryConfig).save(
    new OverlayLibraryConfig({
      libraryId,
      libraryName: lib.name,
      mediaType: lib.type,
      enabledOverlays: [],
      fullSyncTargets: ['main'],
      quickSyncTargets: ['main'],
      ...init,
    })
  );
};

export const readConfig = (
  libraryId: string
): Promise<OverlayLibraryConfig | null> =>
  db.ds.getRepository(OverlayLibraryConfig).findOne({ where: { libraryId } });
