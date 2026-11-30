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

interface AssetBearingTemplate {
  elements?: { type: string; properties: unknown }[];
}

const USER_ICON_URL = /\/api\/v1\/posters\/icons\/user\/(.+)/;

const mappingsOf = (properties: unknown): { iconPath?: string }[] => {
  const mappings = (properties as { mappings?: unknown } | null)?.mappings;
  return Array.isArray(mappings)
    ? mappings.filter(
        (m): m is { iconPath?: string } =>
          typeof m === 'object' && m !== null && typeof m.iconPath === 'string'
      )
    : [];
};

const MAX_IMPORTED_TAGS = 50;
const MAX_TAG_LENGTH = 100;

export function sanitizeImportedTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const tags = new Set<string>();
  for (const value of raw) {
    if (typeof value !== 'string') continue;
    const tag = value.trim();
    if (tag && tag.length <= MAX_TAG_LENGTH) tags.add(tag);
    if (tags.size >= MAX_IMPORTED_TAGS) break;
  }
  return [...tags];
}

export function remapTemplateAssets(
  templateData: AssetBearingTemplate,
  assetMapping: Map<string, string>
): void {
  const remap = (current: string | undefined): string | undefined => {
    if (!current) return undefined;
    if (ICON_URL.test(current) && !USER_ICON_URL.test(current))
      return undefined;
    return assetMapping.get(archiveKeyFor(current));
  };

  templateData.elements?.forEach((element) => {
    if (element.type === 'mapped-icon') {
      mappingsOf(element.properties).forEach((mapping) => {
        if (!mapping.iconPath || !USER_ICON_URL.test(mapping.iconPath)) return;
        const mapped = remap(mapping.iconPath);
        if (mapped) mapping.iconPath = mapped;
      });
      return;
    }
    if (element.type !== 'svg' && element.type !== 'raster') return;
    const props = element.properties as {
      iconPath?: string;
      imagePath?: string;
    };
    const key = element.type === 'svg' ? 'iconPath' : 'imagePath';
    const mapped = remap(props[key]);
    if (mapped) props[key] = mapped;
  });
}

export function collectTemplateAssetPaths(
  templateData: AssetBearingTemplate
): Set<string> {
  const paths = new Set<string>();
  templateData.elements?.forEach((element) => {
    const props = element.properties as {
      iconPath?: string;
      imagePath?: string;
    };
    if (element.type === 'svg' && props.iconPath) paths.add(props.iconPath);
    if (element.type === 'raster' && props.imagePath) {
      paths.add(props.imagePath);
    }
    if (element.type === 'mapped-icon') {
      mappingsOf(element.properties).forEach((mapping) => {
        if (mapping.iconPath && USER_ICON_URL.test(mapping.iconPath)) {
          paths.add(mapping.iconPath);
        }
      });
    }
  });
  return paths;
}
