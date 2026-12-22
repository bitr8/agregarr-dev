import type { PosterTemplateData } from '@server/entity/PosterTemplate';
import archiver from 'archiver';
import fs from 'fs';
import StreamZip from 'node-stream-zip';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';

const uploaded: { name: string; data: string }[] = [];
vi.mock('@server/lib/iconManager', () => ({
  uploadIcon: vi.fn(async (buf: Buffer, _mime: string, name: string) => {
    uploaded.push({ name, data: buf.toString() });
    return { id: 'id', filename: `stored-${uploaded.length}.png` };
  }),
}));

import {
  collectTemplateAssetPaths,
  importTemplateAssets,
  remapTemplateAssets,
  sanitizeImportedTags,
} from './templateAssets';

const RENDERER_PATTERN = /\/api\/v1\/posters\/icons\/(\w+)\/(.+)/;

async function buildZip(files: Record<string, string>): Promise<string> {
  const zipPath = path.join(
    os.tmpdir(),
    `tpl-test-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`
  );
  const out = fs.createWriteStream(zipPath);
  const archive = archiver('zip');
  const done = new Promise<void>((resolve) => out.on('close', () => resolve()));
  archive.pipe(out);
  for (const [name, content] of Object.entries(files)) {
    archive.append(content, { name });
  }
  await archive.finalize();
  await done;
  return zipPath;
}

const makeData = (elements: unknown[]) =>
  ({ elements } as unknown as PosterTemplateData);

describe('template asset import', () => {
  it('stores assets/images through icon storage and remaps raster paths', async () => {
    uploaded.length = 0;
    const zipPath = await buildZip({
      'assets/icons/logo.png': 'ICON',
      'assets/images/logo.png': 'IMAGE',
      'assets/images/bg.png': 'BG',
    });
    const zip = new StreamZip.async({ file: zipPath });
    try {
      const entries = Object.keys(await zip.entries());
      const mapping = await importTemplateAssets(zip, entries, 1024);
      expect(uploaded.map((u) => u.data).sort()).toEqual([
        'BG',
        'ICON',
        'IMAGE',
      ]);

      const data = makeData([
        {
          type: 'svg',
          properties: { iconPath: '/api/v1/posters/icons/user/old-icon.png' },
        },
        { type: 'raster', properties: { imagePath: 'abc_bg.png' } },
      ]);
      // the exporter flattens names: rebuild the keys it would have written
      mapping.set(
        'assets/icons/old-icon.png',
        mapping.get('assets/icons/logo.png') as string
      );
      mapping.set(
        'assets/images/abc_bg.png',
        mapping.get('assets/images/bg.png') as string
      );
      remapTemplateAssets(data, mapping);
      const [svg, raster] = data.elements as unknown as {
        properties: Record<string, string>;
      }[];
      expect(svg.properties.iconPath).toMatch(RENDERER_PATTERN);
      expect(raster.properties.imagePath).toMatch(RENDERER_PATTERN);
    } finally {
      await zip.close();
      fs.unlinkSync(zipPath);
    }
  });

  it('keeps an icon and an image with the same file name apart', async () => {
    uploaded.length = 0;
    const zipPath = await buildZip({
      'assets/icons/logo.png': 'ICON',
      'assets/images/logo.png': 'IMAGE',
    });
    const zip = new StreamZip.async({ file: zipPath });
    try {
      const mapping = await importTemplateAssets(
        zip,
        Object.keys(await zip.entries()),
        1024
      );
      const data = makeData([
        {
          type: 'svg',
          properties: { iconPath: '/api/v1/posters/icons/user/logo.png' },
        },
        { type: 'raster', properties: { imagePath: 'logo.png' } },
      ]);
      remapTemplateAssets(data, mapping);
      const [a, b] = data.elements as unknown as {
        properties: Record<string, string>;
      }[];
      expect(a.properties.iconPath).toBe(mapping.get('assets/icons/logo.png'));
      expect(b.properties.imagePath).toBe(
        mapping.get('assets/images/logo.png')
      );
      expect(a.properties.iconPath).not.toBe(b.properties.imagePath);
    } finally {
      await zip.close();
      fs.unlinkSync(zipPath);
    }
  });

  it('remaps user icons inside mapped-icon mappings and leaves system icons alone', () => {
    const mapping = new Map([
      ['assets/icons/flag.svg', '/api/v1/posters/icons/user/new-flag.svg'],
      ['assets/icons/rt.svg', '/api/v1/posters/icons/user/wrong.svg'],
      ['assets/images/fr.svg', '/api/v1/posters/icons/user/wrong.svg'],
    ]);
    const data = makeData([
      {
        type: 'mapped-icon',
        properties: {
          mappings: [
            { value: 'eng', iconPath: '/api/v1/posters/icons/user/flag.svg' },
            { value: 'fr', iconPath: '/assets/flags/fr.svg' },
          ],
        },
      },
      {
        type: 'svg',
        properties: { iconPath: '/api/v1/posters/icons/system/rt.svg' },
      },
    ]);
    remapTemplateAssets(data, mapping);
    const [mapped, svg] = data.elements as unknown as {
      properties: {
        mappings: { iconPath: string }[];
        iconPath: string;
      };
    }[];
    expect(mapped.properties.mappings[0].iconPath).toBe(
      '/api/v1/posters/icons/user/new-flag.svg'
    );
    expect(mapped.properties.mappings[1].iconPath).toBe('/assets/flags/fr.svg');
    expect(svg.properties.iconPath).toBe('/api/v1/posters/icons/system/rt.svg');
  });
});

describe('template asset collection', () => {
  it('collects svg, raster and user mapped-icon paths only', () => {
    const paths = collectTemplateAssetPaths(
      makeData([
        {
          type: 'svg',
          properties: { iconPath: '/api/v1/posters/icons/user/a.svg' },
        },
        {
          type: 'raster',
          properties: { imagePath: '/api/v1/posters/icons/user/b.png' },
        },
        {
          type: 'mapped-icon',
          properties: {
            mappings: [
              { value: 'x', iconPath: '/api/v1/posters/icons/user/c.svg' },
              { value: 'y', iconPath: '/api/v1/posters/icons/system/d.svg' },
              { value: 'z', iconPath: '/assets/e.svg' },
            ],
          },
        },
        { type: 'text', properties: { iconPath: '/ignored' } },
      ])
    );
    expect([...paths].sort()).toEqual([
      '/api/v1/posters/icons/user/a.svg',
      '/api/v1/posters/icons/user/b.png',
      '/api/v1/posters/icons/user/c.svg',
    ]);
  });
});

describe('imported tags', () => {
  it('trims, dedupes, drops junk and caps count and length', () => {
    expect(sanitizeImportedTags(undefined)).toBeUndefined();
    expect(
      sanitizeImportedTags([' season ', 'season', '', 3, 'x'.repeat(101), 'ep'])
    ).toEqual(['season', 'ep']);
    const many = Array.from({ length: 80 }, (_, i) => `t${i}`);
    expect(sanitizeImportedTags(many)).toHaveLength(50);
  });

  it('ignores malformed mapped-icon mappings', () => {
    const data = makeData([
      { type: 'mapped-icon', properties: { mappings: 'nope' } },
      { type: 'mapped-icon', properties: { mappings: [null, 4] } },
    ]);
    expect(() => remapTemplateAssets(data, new Map())).not.toThrow();
    expect(collectTemplateAssetPaths(data).size).toBe(0);
  });
});
