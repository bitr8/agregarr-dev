import type { PosterTemplateData } from '@server/entity/PosterTemplate';
import path from 'path';

export const userIconUrl = (filename: string): string =>
  `/api/v1/posters/icons/user/${filename}`;

export function remapTemplateAssets(
  templateData: PosterTemplateData,
  assetMapping: Map<string, string>
): void {
  templateData.elements?.forEach((element) => {
    const props = element.properties as {
      iconPath?: string;
      imagePath?: string;
    };
    const key = element.type === 'svg' ? 'iconPath' : 'imagePath';
    if (element.type !== 'svg' && element.type !== 'raster') return;
    const current = props[key];
    if (!current) return;
    const mapped = assetMapping.get(path.basename(current));
    if (mapped) props[key] = mapped;
  });
}
