import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import {
  payloadHash,
  sha256Hex,
  type SetManifest,
  type SetTemplateEntry,
} from '@server/lib/overlays/overlaySets/format';
import archiver from 'archiver';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { PassThrough } from 'stream';
import { DataSource } from 'typeorm';

export async function makeDataSource(): Promise<DataSource> {
  const ds = new DataSource({
    type: 'sqlite',
    database: ':memory:',
    synchronize: true,
    entities: [
      OverlayTemplate,
      OverlayLibraryConfig,
      OverlaySet,
      OverlaySetMember,
    ],
  });
  await ds.initialize();
  return ds;
}

export const tileData = (fill: string, extra: unknown[] = []) => ({
  width: 1000,
  height: 1500,
  elements: [
    {
      id: 'tile',
      layerOrder: 0,
      type: 'tile',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      properties: { fillColor: fill, fillOpacity: 100 },
    },
    ...extra,
  ],
});

export const svgElement = (iconPath: string, id = 'icon') => ({
  id,
  layerOrder: 1,
  type: 'svg',
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  properties: { iconType: 'custom-icon', iconPath },
});

export const svgBytes = (fill: string) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="${fill}"/></svg>`
  );

export async function addTemplate(
  ds: DataSource,
  name: string,
  data: unknown,
  extra: Partial<OverlayTemplate> = {},
  tags: string[] = []
): Promise<OverlayTemplate> {
  const row = new OverlayTemplate({
    name,
    type: 'generic',
    isDefault: false,
    isActive: true,
    ...extra,
  });
  row.templateData = JSON.stringify(data);
  row.setTags(tags);
  return ds.getRepository(OverlayTemplate).save(row);
}

export function writeLegacyIcon(
  iconsDir: string,
  filename: string,
  bytes: Buffer
): string {
  fs.mkdirSync(iconsDir, { recursive: true });
  fs.writeFileSync(path.join(iconsDir, filename), bytes);
  return `/api/v1/posters/icons/user/${filename}`;
}

export async function zipOf(
  entries: Record<string, Buffer | string>
): Promise<Buffer> {
  const archive = archiver('zip');
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve, reject) => {
    sink.on('end', resolve);
    archive.on('error', reject);
  });
  archive.pipe(sink);
  for (const [name, data] of Object.entries(entries)) {
    archive.append(data, { name });
  }
  await archive.finalize();
  await done;
  return Buffer.concat(chunks);
}

export interface FileTemplate {
  key: string;
  name?: string;
  fill?: string;
  stackOrder?: number;
  mediaTypes?: ('movie' | 'show')[];
  defaultEnabled?: boolean;
  templateData?: Record<string, unknown>;
  tags?: string[];
}

export function fileEntry(t: FileTemplate, index: number): SetTemplateEntry {
  const templateData = (t.templateData ??
    tileData(t.fill ?? '#ffffff')) as Record<string, unknown>;
  const tags = t.tags ?? [];
  return {
    key: t.key,
    name: t.name ?? t.key,
    type: 'generic',
    tags,
    templateData,
    applicationCondition: null,
    placement: {
      mediaTypes: t.mediaTypes ?? ['movie', 'show'],
      stackOrder: t.stackOrder ?? index,
      defaultEnabled: t.defaultEnabled ?? true,
    },
    contentHash: payloadHash({
      tags,
      templateData,
      applicationCondition: null,
    }),
  };
}

export interface SetFileOptions {
  uuid: string;
  name?: string;
  revision: number;
  templates: FileTemplate[];
  assets?: Buffer[];
  mutate?: (manifest: Record<string, unknown>) => void;
  extra?: Record<string, Buffer | string>;
  assetOverrides?: Record<string, Buffer>;
}

export async function setFile(opts: SetFileOptions): Promise<Buffer> {
  const assetEntries: Record<string, Buffer> = {};
  const assets = (opts.assets ?? []).map((bytes) => {
    const sha256 = sha256Hex(bytes);
    const file = `assets/${sha256.slice(0, 16)}.svg`;
    assetEntries[file] = opts.assetOverrides?.[file] ?? bytes;
    return { file, sha256 };
  });
  const manifest: SetManifest = {
    format: 'agregarr-overlay-set',
    formatVersion: 1,
    set: {
      uuid: opts.uuid,
      name: opts.name ?? 'Test Set',
      revision: opts.revision,
    },
    templates: opts.templates.map(fileEntry),
    assets,
  };
  const doc = manifest as unknown as Record<string, unknown>;
  opts.mutate?.(doc);
  return zipOf({
    'set.json': JSON.stringify(doc),
    ...assetEntries,
    ...opts.extra,
  });
}

export const newUuid = () => randomUUID();
