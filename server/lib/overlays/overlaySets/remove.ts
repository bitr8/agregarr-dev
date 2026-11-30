import { getRepository } from '@server/datasource';
import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import { deleteOverlayTemplate } from '@server/lib/overlays/deleteOverlayTemplate';
import type { EntityManager } from 'typeorm';
import { denseRank, OverlaySetApplyError } from './apply';

export interface RemoveResult {
  removedFrom: { libraryId: string; count: number }[];
  deletedTemplates: number;
}

async function loadSet(
  manager: EntityManager,
  uuid: string
): Promise<{ set: OverlaySet; templateIds: number[] }> {
  const set = await manager.findOne(OverlaySet, { where: { uuid } });
  if (!set) {
    throw new OverlaySetApplyError('SET_NOT_FOUND', 'Overlay set not found');
  }
  const members = await manager.find(OverlaySetMember, {
    where: { setId: set.id },
  });
  return {
    set,
    templateIds: members
      .map((m) => m.templateId)
      .filter((id): id is number => id !== null),
  };
}

export function removeSetFromLibraries(
  uuid: string,
  libraryIds: string[]
): Promise<RemoveResult> {
  return getRepository(OverlaySet).manager.transaction(async (manager) => {
    const { templateIds } = await loadSet(manager, uuid);
    const memberIds = new Set(templateIds);
    const removedFrom: RemoveResult['removedFrom'] = [];

    for (const libraryId of new Set(libraryIds)) {
      const config = await manager.findOne(OverlayLibraryConfig, {
        where: { libraryId },
      });
      if (!config) continue;

      const kept = config.enabledOverlays.filter(
        (o) => !memberIds.has(o.templateId)
      );
      const count = config.enabledOverlays.length - kept.length;
      removedFrom.push({ libraryId, count });
      if (count === 0) continue;

      const rank = denseRank(kept.map((o) => o.layerOrder));
      await manager.update(
        OverlayLibraryConfig,
        { libraryId },
        {
          enabledOverlays: kept.map((o) => ({
            ...o,
            layerOrder: rank.get(o.layerOrder) as number,
          })),
        }
      );
    }

    return { removedFrom, deletedTemplates: 0 };
  });
}

export function uninstallSet(
  uuid: string,
  templates: 'keep' | 'delete'
): Promise<RemoveResult> {
  return getRepository(OverlaySet).manager.transaction(async (manager) => {
    const { set, templateIds } = await loadSet(manager, uuid);

    let deletedTemplates = 0;
    if (templates === 'delete') {
      for (const id of templateIds) {
        const result = await deleteOverlayTemplate(id, {
          manager,
          includeInactive: true,
        });
        if (result.status === 'forbidden') {
          throw new OverlaySetApplyError(
            'PRESET_MEMBER',
            'A template in this set is a built-in preset and cannot be deleted.'
          );
        }
        if (result.status === 'deleted') deletedTemplates++;
      }
    }

    await manager.remove(set);
    return { removedFrom: [], deletedTemplates };
  });
}
