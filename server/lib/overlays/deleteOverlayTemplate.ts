import { getRepository } from '@server/datasource';
import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import type { EntityManager } from 'typeorm';
import { dropMissingLayers } from './layerOverrides';

export type DeleteOverlayTemplateResult =
  | { status: 'deleted'; name: string; cleanedLibraryConfigs: number }
  | { status: 'not_found' }
  | { status: 'forbidden' };

export async function deleteOverlayTemplate(
  templateId: number,
  opts: { manager?: EntityManager; includeInactive?: boolean } = {}
): Promise<DeleteOverlayTemplateResult> {
  const templateRepository = opts.manager
    ? opts.manager.getRepository(OverlayTemplate)
    : getRepository(OverlayTemplate);

  const template = await templateRepository.findOne({
    where: opts.includeInactive
      ? { id: templateId }
      : { id: templateId, isActive: true },
  });

  if (!template) return { status: 'not_found' };
  if (template.isDefault) return { status: 'forbidden' };

  const { name } = template;
  await templateRepository.remove(template);

  const libraryConfigRepository = opts.manager
    ? opts.manager.getRepository(OverlayLibraryConfig)
    : getRepository(OverlayLibraryConfig);
  const allLibraryConfigs = await libraryConfigRepository.find();

  let cleanedLibraryConfigs = 0;
  for (const config of allLibraryConfigs) {
    if (dropMissingLayers(config, (id) => id !== templateId) > 0) {
      await libraryConfigRepository.save(config);
      cleanedLibraryConfigs++;
    }
  }

  return { status: 'deleted', name, cleanedLibraryConfigs };
}
