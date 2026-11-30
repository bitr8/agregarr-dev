import { getRepository } from '@server/datasource';
import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import { deleteOverlayTemplate } from '@server/lib/overlays/deleteOverlayTemplate';
import { OverlaySetApplyError } from './apply';

export interface RemoveResult {
  removedFrom: { libraryId: string; count: number }[];
  deletedTemplates: number;
}

async function loadSet(uuid: string): Promise<{
  set: OverlaySet;
  templateIds: number[];
}> {
  const set = await getRepository(OverlaySet).findOne({ where: { uuid } });
  if (!set) {
    throw new OverlaySetApplyError('SET_NOT_FOUND', 'Overlay set not found');
  }
  const members = await getRepository(OverlaySetMember).find({
    where: { setId: set.id },
  });
  return {
    set,
    templateIds: members
      .map((m) => m.templateId)
      .filter((id): id is number => id !== null),
  };
}

export async function removeSetFromLibraries(
  uuid: string,
  libraryIds: string[]
): Promise<RemoveResult> {
  const { templateIds } = await loadSet(uuid);
  const memberIds = new Set(templateIds);
  const repo = getRepository(OverlayLibraryConfig);
  const removedFrom: RemoveResult['removedFrom'] = [];

  for (const libraryId of new Set(libraryIds)) {
    const config = await repo.findOne({ where: { libraryId } });
    if (!config) continue;

    const kept = config.enabledOverlays.filter(
      (o) => !memberIds.has(o.templateId)
    );
    const count = config.enabledOverlays.length - kept.length;
    removedFrom.push({ libraryId, count });
    if (count === 0) continue;

    const rank = new Map(
      [...kept]
        .sort((a, b) => a.layerOrder - b.layerOrder)
        .map((o, i) => [o, i])
    );
    config.enabledOverlays = kept.map((o) => ({
      ...o,
      layerOrder: rank.get(o) as number,
    }));
    await repo.save(config);
  }

  return { removedFrom, deletedTemplates: 0 };
}

export async function uninstallSet(
  uuid: string,
  templates: 'keep' | 'delete'
): Promise<RemoveResult> {
  const { set, templateIds } = await loadSet(uuid);

  let deletedTemplates = 0;
  if (templates === 'delete') {
    for (const id of templateIds) {
      const result = await deleteOverlayTemplate(id);
      if (result.status === 'deleted') deletedTemplates++;
    }
  }

  await getRepository(OverlaySet).remove(set);
  return { removedFrom: [], deletedTemplates };
}
