import type { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import type { OverlayTemplate } from '@server/entity/OverlayTemplate';
import {
  normalizeOverlaySyncTargets,
  targetsArtwork,
  type OverlayArtworkTarget,
} from './overlayTargets';

export type LayerOverrideState = 'on' | 'off';

/** One library's own targets for a layer; a target without an entry follows the template. */
export interface LayerOverride {
  templateId: number;
  targets: Partial<Record<OverlayArtworkTarget, LayerOverrideState>>;
}

/** The library's own choice for a layer on a target; undefined follows the template. */
export function layerOverrideState(
  templateId: number,
  target: OverlayArtworkTarget,
  overrides: readonly LayerOverride[] | undefined
): LayerOverrideState | undefined {
  return overrides?.find((o) => o.templateId === templateId)?.targets?.[target];
}

/** Whether a layer draws on a target in one library. */
export function layerDrawsOn(
  template: Pick<OverlayTemplate, 'id' | 'getTags'>,
  target: OverlayArtworkTarget,
  overrides: readonly LayerOverride[] | undefined
): boolean {
  const state = layerOverrideState(template.id, target, overrides);
  return state ? state === 'on' : targetsArtwork(template.getTags(), target);
}

/** Keep only valid on/off choices, one entry per layer (the last wins); a movie library only has main. */
export function normalizeLayerOverrides(
  overrides: readonly unknown[] | undefined,
  libraryType: 'movie' | 'show'
): LayerOverride[] {
  const byTemplate = new Map<number, LayerOverride>();
  for (const entry of overrides ?? []) {
    const { templateId, targets } = (entry ?? {}) as Partial<LayerOverride>;
    if (typeof templateId !== 'number' || !targets) continue;
    const kept = normalizeOverlaySyncTargets(
      Object.keys(targets),
      libraryType
    ).filter((t) => targets[t] === 'on' || targets[t] === 'off');
    byTemplate.set(templateId, {
      templateId,
      targets: Object.fromEntries(kept.map((t) => [t, targets[t]])),
    });
  }
  return Array.from(byTemplate.values()).filter(
    (o) => Object.keys(o.targets).length > 0
  );
}

/** Forget layers that no longer exist; returns how many entries went. */
export function dropMissingLayers(
  config: Pick<OverlayLibraryConfig, 'enabledOverlays' | 'layerOverrides'>,
  exists: (templateId: number) => boolean
): number {
  const overrides = config.layerOverrides ?? [];
  const before = config.enabledOverlays.length + overrides.length;
  config.enabledOverlays = config.enabledOverlays.filter((o) =>
    exists(o.templateId)
  );
  config.layerOverrides = overrides.filter((o) => exists(o.templateId));
  return before - config.enabledOverlays.length - config.layerOverrides.length;
}
