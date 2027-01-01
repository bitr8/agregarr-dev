import { getRepository } from '@server/datasource';
import { MediaItemMetadata } from '@server/entity/MediaItemMetadata';
import {
  OverlayLibraryConfig,
  type EnabledOverlay,
} from '@server/entity/OverlayLibraryConfig';
import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import { layerDrawsOn } from '@server/lib/overlays/layerOverrides';
import {
  isOverlayCompatibleWithLibrary,
  normalizeOverlaySyncTargets,
  type OverlayArtworkTarget,
} from '@server/lib/overlays/overlayTargets';
import { getSettings } from '@server/lib/settings';
import { In, IsNull, type EntityManager } from 'typeorm';

export interface ApplyOptions {
  disableOthers: boolean;
  addTargets: boolean;
}

export interface ApplyLibrary {
  key: string;
  name: string;
  type: 'movie' | 'show';
}

export interface ApplyPlan {
  enabled: number;
  optInOff: number;
  othersTurnedOff: number;
  changed: boolean;
  before: EnabledOverlay[];
  after: EnabledOverlay[];
  fullSyncTargetsBefore: OverlayArtworkTarget[];
  fullSyncTargetsAfter: OverlayArtworkTarget[];
  needsTargets: ('season' | 'episode')[];
  estimateItemTypes: string[];
}

export interface ApplyResult extends Omit<ApplyPlan, 'estimateItemTypes'> {
  estimate: number;
}

export type OverlaySetApplyErrorCode =
  | 'SET_NOT_FOUND'
  | 'LIBRARY_NOT_FOUND'
  | 'NO_MATCHING_TEMPLATES'
  | 'PRESET_MEMBER';

export class OverlaySetApplyError extends Error {
  constructor(public readonly code: OverlaySetApplyErrorCode, message: string) {
    super(message);
    this.name = 'OverlaySetApplyError';
  }

  get status(): number {
    return this.code === 'SET_NOT_FOUND' || this.code === 'LIBRARY_NOT_FOUND'
      ? 404
      : 409;
  }
}

export const NO_MATCHING_TEMPLATES_MESSAGE =
  "No libraries match this set's templates.";

const CHILD_TARGETS: ('season' | 'episode')[] = ['season', 'episode'];

export function dedupeOverlays(entries: EnabledOverlay[]): EnabledOverlay[] {
  const byId = new Map<number, EnabledOverlay>();
  for (const o of entries) {
    const seen = byId.get(o.templateId);
    if (!seen) byId.set(o.templateId, { ...o });
    else if (o.enabled) seen.enabled = true;
  }
  return [...byId.values()];
}

export function denseRank(values: number[]): Map<number, number> {
  const distinct = [...new Set(values)].sort((a, b) => a - b);
  return new Map(distinct.map((v, i) => [v, i]));
}

export function planApply(
  config: Pick<
    OverlayLibraryConfig,
    'enabledOverlays' | 'layerOverrides' | 'fullSyncTargets'
  >,
  members: OverlaySetMember[],
  templates: OverlayTemplate[],
  library: ApplyLibrary,
  opts: ApplyOptions
): ApplyPlan {
  const templatesById = new Map(
    templates.filter((t) => t.isActive).map((t) => [t.id, t])
  );

  const eligible = members
    .filter((m) => !m.retired && m.templateId !== null)
    .map((member) => ({
      member,
      tags: templatesById.get(member.templateId as number)?.getTags(),
    }))
    .filter(
      (e): e is { member: OverlaySetMember; tags: string[] } =>
        e.tags !== undefined &&
        e.member.getMediaTypes().includes(library.type) &&
        isOverlayCompatibleWithLibrary(e.tags, library.type)
    )
    .sort((a, b) => a.member.stackOrder - b.member.stackOrder);

  if (eligible.length === 0) {
    throw new OverlaySetApplyError(
      'NO_MATCHING_TEMPLATES',
      NO_MATCHING_TEMPLATES_MESSAGE
    );
  }

  const rawBefore = config.enabledOverlays.map((o) => ({ ...o }));
  const before = dedupeOverlays(rawBefore);
  const memberIds = new Set(eligible.map((e) => e.member.templateId as number));

  const others = before.filter((o) => !memberIds.has(o.templateId));
  const otherRank = denseRank(others.map((o) => o.layerOrder));
  const blockBase = otherRank.size;
  const memberOrder = new Map(
    eligible.map((e, i) => [
      e.member.templateId as number,
      blockBase + eligible.length - 1 - i,
    ])
  );

  const after: EnabledOverlay[] = before.map((o) => {
    const order = memberOrder.get(o.templateId);
    if (order !== undefined) return { ...o, layerOrder: order };
    return {
      ...o,
      layerOrder: otherRank.get(o.layerOrder) as number,
      enabled: opts.disableOthers ? false : o.enabled,
    };
  });
  const present = new Set(before.map((o) => o.templateId));
  for (const e of [...eligible].reverse()) {
    const id = e.member.templateId as number;
    if (present.has(id)) continue;
    present.add(id);
    after.push({
      templateId: id,
      enabled: e.member.defaultEnabled,
      layerOrder: memberOrder.get(id) as number,
    });
  }

  const afterById = new Map(after.map((o) => [o.templateId, o]));
  const memberAfter = eligible.map((e) => ({
    ...e,
    entry: afterById.get(e.member.templateId as number) as EnabledOverlay,
  }));

  const drawsOn = (
    { member, tags }: (typeof eligible)[number],
    target: OverlayArtworkTarget
  ) =>
    layerDrawsOn(
      { id: member.templateId as number, getTags: () => tags },
      target,
      config.layerOverrides
    );
  const fullSyncTargetsBefore = [...config.fullSyncTargets];
  const needsTargets =
    library.type === 'show'
      ? CHILD_TARGETS.filter(
          (target) =>
            !fullSyncTargetsBefore.includes(target) &&
            memberAfter.some(
              (m) => m.member.defaultEnabled && drawsOn(m, target)
            )
        )
      : [];
  const fullSyncTargetsAfter =
    opts.addTargets && needsTargets.length > 0
      ? normalizeOverlaySyncTargets(
          [...fullSyncTargetsBefore, ...needsTargets],
          library.type
        )
      : fullSyncTargetsBefore;

  const changed =
    JSON.stringify(rawBefore) !== JSON.stringify(after) ||
    fullSyncTargetsBefore.join() !== fullSyncTargetsAfter.join();

  const itemTypes = new Set<string>();
  const effectiveTargets = normalizeOverlaySyncTargets(
    fullSyncTargetsAfter,
    library.type
  );
  if (changed) {
    for (const m of memberAfter) {
      if (!m.entry.enabled) continue;
      for (const target of effectiveTargets) {
        if (!drawsOn(m, target)) continue;
        itemTypes.add(target === 'main' ? library.type : target);
      }
    }
  }

  const beforeById = new Map(before.map((o) => [o.templateId, o]));
  return {
    enabled: memberAfter.filter((m) => m.entry.enabled).length,
    optInOff: memberAfter.filter((m) => !m.entry.enabled).length,
    othersTurnedOff: after.filter(
      (o) =>
        !memberIds.has(o.templateId) &&
        !o.enabled &&
        beforeById.get(o.templateId)?.enabled
    ).length,
    changed,
    before: rawBefore,
    after,
    fullSyncTargetsBefore,
    fullSyncTargetsAfter,
    needsTargets,
    estimateItemTypes: [...itemTypes],
  };
}

interface Loaded {
  config: OverlayLibraryConfig;
  isNew: boolean;
  members: OverlaySetMember[];
  templates: OverlayTemplate[];
  library: ApplyLibrary;
}

async function load(
  manager: EntityManager,
  uuid: string,
  libraryId: string
): Promise<Loaded> {
  const set = await manager.findOne(OverlaySet, { where: { uuid } });
  if (!set) {
    throw new OverlaySetApplyError('SET_NOT_FOUND', 'Overlay set not found');
  }

  const found = getSettings().plex.libraries.find((l) => l.key === libraryId);
  if (!found) {
    throw new OverlaySetApplyError('LIBRARY_NOT_FOUND', 'Library not found');
  }
  const library: ApplyLibrary = {
    key: found.key,
    name: found.name,
    type: found.type,
  };

  const members = await manager.find(OverlaySetMember, {
    where: { setId: set.id },
    order: { stackOrder: 'ASC', id: 'ASC' },
  });
  const templateIds = members
    .map((m) => m.templateId)
    .filter((id): id is number => id !== null);
  const templates =
    templateIds.length > 0
      ? await manager.find(OverlayTemplate, {
          where: { id: In(templateIds), isActive: true },
        })
      : [];

  const existing = await manager.findOne(OverlayLibraryConfig, {
    where: { libraryId },
  });
  const config =
    existing ??
    new OverlayLibraryConfig({
      libraryId,
      libraryName: library.name,
      mediaType: library.type,
      enabledOverlays: [],
      layerOverrides: [],
      fullSyncTargets: ['main'],
      quickSyncTargets: ['main'],
      enableEpisodeScanning: false,
      qualityMonitoredSeasonsOnly: false,
      enableMaintainerrSeasonOverlays: false,
      requireAllSeasonsLeaving: false,
      useLatestSeasonDate: true,
    });

  return { config, isNew: !existing, members, templates, library };
}

async function estimateItems(
  manager: EntityManager,
  libraryId: string,
  itemTypes: string[]
): Promise<number> {
  if (itemTypes.length === 0) return 0;
  const typed = await manager.count(MediaItemMetadata, {
    where: { libraryKey: libraryId, itemType: In(itemTypes) },
  });
  const untyped = itemTypes.some((t) => t === 'movie' || t === 'show')
    ? await manager.count(MediaItemMetadata, {
        where: { libraryKey: libraryId, itemType: IsNull() },
      })
    : 0;
  return typed + untyped;
}

function run(
  uuid: string,
  libraryId: string,
  opts: ApplyOptions,
  save: boolean
): Promise<ApplyResult> {
  return getRepository(OverlaySet).manager.transaction(async (manager) => {
    const { config, isNew, members, templates, library } = await load(
      manager,
      uuid,
      libraryId
    );
    const { estimateItemTypes, ...plan } = planApply(
      config,
      members,
      templates,
      library,
      opts
    );
    const estimate = await estimateItems(manager, libraryId, estimateItemTypes);

    if (save && plan.changed) {
      if (isNew) {
        config.enabledOverlays = plan.after;
        config.fullSyncTargets = plan.fullSyncTargetsAfter;
        await manager.save(config);
      } else {
        await manager.update(
          OverlayLibraryConfig,
          { libraryId },
          {
            enabledOverlays: plan.after,
            fullSyncTargets: plan.fullSyncTargetsAfter,
          }
        );
      }
    }

    return { ...plan, estimate };
  });
}

export const previewApply = (
  uuid: string,
  libraryId: string,
  opts: ApplyOptions
): Promise<ApplyResult> => run(uuid, libraryId, opts, false);

export const applySet = (
  uuid: string,
  libraryId: string,
  opts: ApplyOptions
): Promise<ApplyResult> => run(uuid, libraryId, opts, true);
