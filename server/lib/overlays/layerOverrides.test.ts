import { describe, expect, it } from 'vitest';
import {
  layerDrawsOn,
  normalizeLayerOverrides,
  type LayerOverride,
} from './layerOverrides';

const layer = (id: number, ...tags: string[]) => ({ id, getTags: () => tags });

describe('layerDrawsOn', () => {
  const season = layer(1, 'target:season');

  it("follows the template's targets without an override", () => {
    for (const overrides of [undefined, [], [{ templateId: 2, targets: {} }]]) {
      expect(layerDrawsOn(season, 'season', overrides)).toBe(true);
      expect(layerDrawsOn(season, 'main', overrides)).toBe(false);
    }
    expect(layerDrawsOn(layer(1), 'main', [])).toBe(true);
  });

  it("follows the template's targets when a stored row has none", () => {
    const overrides = [{ templateId: 1 }] as LayerOverride[];
    expect(layerDrawsOn(season, 'season', overrides)).toBe(true);
  });

  it('lets On add a target and Off remove one, leaving the rest', () => {
    const overrides = [
      { templateId: 1, targets: { season: 'off', episode: 'on' } as const },
    ];
    expect(layerDrawsOn(season, 'season', overrides)).toBe(false);
    expect(layerDrawsOn(season, 'episode', overrides)).toBe(true);
    expect(layerDrawsOn(season, 'main', overrides)).toBe(false);
    // Another layer keeps its own targets
    expect(layerDrawsOn(layer(2, 'target:season'), 'season', overrides)).toBe(
      true
    );
  });
});

describe('normalizeLayerOverrides', () => {
  it('keeps only on/off choices for known targets, one entry per layer', () => {
    expect(
      normalizeLayerOverrides(
        [
          { templateId: 1, targets: { season: 'on' } },
          { templateId: 1, targets: { season: 'off', main: 'default' } },
          { templateId: 2, targets: { poster: 'on' } },
          { templateId: 'x', targets: { main: 'on' } },
          { templateId: 3 },
          null,
        ],
        'show'
      )
    ).toEqual([{ templateId: 1, targets: { season: 'off' } }]);
    expect(normalizeLayerOverrides(undefined, 'show')).toEqual([]);
  });

  it('gives a movie library main only', () => {
    expect(
      normalizeLayerOverrides(
        [{ templateId: 1, targets: { main: 'off', season: 'off' } }],
        'movie'
      )
    ).toEqual([{ templateId: 1, targets: { main: 'off' } }]);
  });
});
