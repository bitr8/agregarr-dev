import { getRepository } from '@server/datasource';
import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';

export type DeleteOverlayTemplateResult =
  | { status: 'deleted'; name: string; cleanedLibraryConfigs: number }
  | { status: 'not_found' }
  | { status: 'forbidden' };

export async function deleteOverlayTemplate(
  templateId: number
): Promise<DeleteOverlayTemplateResult> {
  const templateRepository = getRepository(OverlayTemplate);

  const template = await templateRepository.findOne({
    where: { id: templateId, isActive: true },
  });

  if (!template) return { status: 'not_found' };
  if (template.isDefault) return { status: 'forbidden' };

  const { name } = template;
  await templateRepository.remove(template);

  const libraryConfigRepository = getRepository(OverlayLibraryConfig);
  const allLibraryConfigs = await libraryConfigRepository.find();

  let cleanedLibraryConfigs = 0;
  for (const config of allLibraryConfigs) {
    const originalLength = config.enabledOverlays.length;
    config.enabledOverlays = config.enabledOverlays.filter(
      (overlay) => overlay.templateId !== templateId
    );

    if (config.enabledOverlays.length < originalLength) {
      await libraryConfigRepository.save(config);
      cleanedLibraryConfigs++;
    }
  }

  return { status: 'deleted', name, cleanedLibraryConfigs };
}
