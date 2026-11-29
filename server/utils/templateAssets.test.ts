import type { PosterTemplateData } from '@server/entity/PosterTemplate';
import { describe, expect, it } from 'vitest';
import { remapTemplateAssets, userIconUrl } from './templateAssets';

const RENDERER_PATTERN = /\/api\/v1\/posters\/icons\/(\w+)\/(.+)/;

describe('remapTemplateAssets', () => {
  it('maps imported icon and raster paths to URLs the renderer accepts', () => {
    const data = {
      elements: [
        {
          type: 'svg',
          properties: { iconPath: '/api/v1/posters/icons/user/old-a.svg' },
        },
        {
          type: 'raster',
          properties: { imagePath: '/api/v1/posters/icons/user/old-b.png' },
        },
        { type: 'text', properties: { text: 'x' } },
      ],
    } as unknown as PosterTemplateData;
    const mapping = new Map([
      ['old-a.svg', userIconUrl('new-a.svg')],
      ['old-b.png', userIconUrl('new-b.png')],
    ]);

    remapTemplateAssets(data, mapping);

    const [svg, raster] = data.elements as unknown as {
      properties: Record<string, string>;
    }[];
    expect(svg.properties.iconPath).toMatch(RENDERER_PATTERN);
    expect(svg.properties.iconPath.endsWith('/new-a.svg')).toBe(true);
    expect(raster.properties.imagePath).toMatch(RENDERER_PATTERN);
    expect(raster.properties.imagePath.endsWith('/new-b.png')).toBe(true);
  });

  it('leaves unmatched paths alone', () => {
    const data = {
      elements: [{ type: 'svg', properties: { iconPath: '/x/other.svg' } }],
    } as unknown as PosterTemplateData;
    remapTemplateAssets(data, new Map([['a.svg', 'z']]));
    expect((data.elements[0].properties as { iconPath: string }).iconPath).toBe(
      '/x/other.svg'
    );
  });
});
