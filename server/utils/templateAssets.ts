import type { PosterTemplateData } from '@server/entity/PosterTemplate';
import { uploadIcon } from '@server/lib/iconManager';
import path from 'path';

export const userIconUrl = (filename: string): string =>
  `/api/v1/posters/icons/user/${filename}`;

const ICON_URL = /\/api\/v1\/posters\/icons\/\w+\/(.+)/;

const MIME_BY_EXT: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

// Mirrors the export side: icon URLs are archived under assets/icons, other paths under assets/images.
const archiveKeyFor = (assetPath: string): string =>
  `${
    ICON_URL.test(assetPath) ? 'assets/icons' : 'assets/images'
  }/${path.basename(assetPath)}`;

export async function importTemplateAssets(
  zip: { entryData(name: string): Promise<Buffer> },
  entryNames: string[],
  maxEntryBytes: number
): Promise<Map<string, string>> {
  const mapping = new Map<string, string>();
  for (const entryName of entryNames) {
    const isIcon = entryName.startsWith('assets/icons/');
    if (!isIcon && !entryName.startsWith('assets/images/')) continue;

    const data = await zip.entryData(entryName);
    if (data.length > maxEntryBytes) {
      throw new Error(`Entry too large after extraction: ${entryName}`);
    }
    const filename = path.basename(entryName);
    const mimeType =
      MIME_BY_EXT[path.extname(filename).toLowerCase()] || 'image/png';
    const meta = await uploadIcon(data, mimeType, filename, {
      name: path.parse(filename).name,
      category: 'imported',
      tags: ['imported'],
      description: 'Imported with template',
    });
    mapping.set(entryName, userIconUrl(meta.filename));
  }
  return mapping;
}

export function remapTemplateAssets(
  templateData: PosterTemplateData,
  assetMapping: Map<string, string>
): void {
  templateData.elements?.forEach((element) => {
    if (element.type !== 'svg' && element.type !== 'raster') return;
    const props = element.properties as {
      iconPath?: string;
      imagePath?: string;
    };
    const key = element.type === 'svg' ? 'iconPath' : 'imagePath';
    const current = props[key];
    if (!current) return;
    const mapped = assetMapping.get(archiveKeyFor(current));
    if (mapped) props[key] = mapped;
  });
}
