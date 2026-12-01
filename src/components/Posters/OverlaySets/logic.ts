import type {
  ExportPrefillTemplate,
  ImportChoices,
  ImportDirection,
  ImportResultRow,
  ImportRowStatus,
  InspectRow,
  OverlaySetSummary,
  SetArtworkTarget,
  SetMediaType,
  SetMember,
} from './api';

export type StatusKey = ImportRowStatus;

export const statusHasCheckbox = (status: ImportRowStatus): boolean =>
  status === 'new' || status === 'update';

export const defaultTicked = (rows: InspectRow[]): Set<string> =>
  new Set(rows.filter((r) => statusHasCheckbox(r.status)).map((r) => r.key));

export const chipLabels = (
  sets: OverlaySetSummary[]
): { uuid: string; label: string }[] => {
  const counts = new Map<string, number>();
  sets.forEach((s) => counts.set(s.name, (counts.get(s.name) ?? 0) + 1));
  return sets.map((s) => ({
    uuid: s.uuid,
    label: (counts.get(s.name) ?? 0) > 1 ? `${s.name} (${s.shortId})` : s.name,
  }));
};

export const setTemplateIds = (set: OverlaySetSummary): Set<number> =>
  new Set(
    set.members.flatMap((m) => (m.templateId === null ? [] : [m.templateId]))
  );

export interface TemplateSetInfo {
  setUuid: string;
  setName: string;
  edited: boolean;
  retired: boolean;
}

export const templateSetInfo = (
  sets: OverlaySetSummary[]
): Record<number, TemplateSetInfo> => {
  const info: Record<number, TemplateSetInfo> = {};
  sets.forEach((set) =>
    set.members.forEach((m) => {
      if (m.templateId === null) return;
      info[m.templateId] = {
        setUuid: set.uuid,
        setName: set.name,
        edited: m.edited,
        retired: m.retired,
      };
    })
  );
  return info;
};

export const buildImportChoices = (args: {
  rows: InspectRow[];
  ticked: Set<string>;
  manifestHash: string;
  direction: ImportDirection;
}): ImportChoices => ({
  skip: args.rows
    .filter((r) => statusHasCheckbox(r.status) && !args.ticked.has(r.key))
    .map((r) => r.key),
  replace: [],
  copy: [],
  ...(args.direction === 'older' ? { allowOlder: true } : {}),
  expectManifestHash: args.manifestHash,
});

export const buildResolveChoices = (args: {
  rows: InspectRow[];
  key: string;
  mode: 'replace' | 'copy';
  manifestHash: string;
  direction: ImportDirection;
}): ImportChoices => ({
  skip: args.rows
    .filter((r) => r.status !== 'retired' && r.key !== args.key)
    .map((r) => r.key),
  replace: args.mode === 'replace' ? [args.key] : [],
  copy: args.mode === 'copy' ? [args.key] : [],
  ...(args.direction === 'older' ? { allowOlder: true } : {}),
  expectManifestHash: args.manifestHash,
});

export const canImport = (args: {
  tickedCount: number;
  installedRevision: number | null;
  direction: ImportDirection;
}): boolean => {
  if (args.tickedCount > 0) return true;
  if (args.installedRevision === null) return false;
  return args.direction === 'newer' || args.direction === 'older';
};

export const librariesForSet = <L extends { key: string; type: SetMediaType }>(
  libraries: L[],
  members: SetMember[]
): L[] => {
  const types = new Set(
    members
      .filter((m) => !m.retired && m.templateId !== null)
      .flatMap((m) => m.mediaTypes)
  );
  return libraries.filter((l) => types.has(l.type));
};

export type NeedsTargetsKind = 'none' | 'season' | 'episode' | 'both';

export const needsTargetsKind = (
  needs: SetArtworkTarget[]
): NeedsTargetsKind => {
  const season = needs.includes('season');
  const episode = needs.includes('episode');
  if (season && episode) return 'both';
  if (season) return 'season';
  if (episode) return 'episode';
  return 'none';
};

export const librariesWithMembers = (
  configs: { libraryId: string; enabledOverlays: { templateId: number }[] }[],
  memberTemplateIds: Set<number>
): string[] =>
  configs
    .filter((c) =>
      c.enabledOverlays.some((o) => memberTemplateIds.has(o.templateId))
    )
    .map((c) => c.libraryId);

export type ExportDisabledReason =
  | { kind: 'builtIn' }
  | { kind: 'inSet'; setName: string }
  | null;

export const exportDisabledReason = (args: {
  template: { id: number; isDefault: boolean };
  sets: OverlaySetSummary[];
  currentSetUuid?: string;
}): ExportDisabledReason => {
  if (args.template.isDefault) return { kind: 'builtIn' };
  const owner = args.sets.find(
    (s) =>
      s.uuid !== args.currentSetUuid &&
      s.members.some((m) => m.templateId === args.template.id && !m.retired)
  );
  return owner ? { kind: 'inSet', setName: owner.name } : null;
};

export const orderedSetMembers = (set: OverlaySetSummary): SetMember[] =>
  set.members
    .filter((m) => !m.retired && m.templateId !== null)
    .sort((a, b) => a.stackOrder - b.stackOrder);

export const slugify = (name: string): string => {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'overlay-set';
};

export const exportFileName = (name: string): string =>
  `${slugify(name)}.overlayset.zip`;

export interface ExportItem {
  templateId: number;
  mediaTypes: SetMediaType[];
  defaultEnabled: boolean;
}

export const canExport = (name: string, items: ExportItem[]): boolean =>
  name.trim().length > 0 &&
  items.length > 0 &&
  items.every((i) => i.mediaTypes.length > 0);

export const toggleMediaType = (
  current: SetMediaType[],
  type: SetMediaType
): SetMediaType[] => {
  const next = current.includes(type)
    ? current.filter((t) => t !== type)
    : [...current, type];
  return (['movie', 'show'] as const).filter((t) => next.includes(t));
};

export type OutcomeLabelKey = ImportRowStatus | null;

export const outcomeLabelKey = (outcome: string): OutcomeLabelKey => {
  switch (outcome) {
    case 'created':
      return 'new';
    case 'updated':
    case 'replaced':
      return 'update';
    case 'unchanged':
      return 'unchanged';
    case 'kept':
    case 'edited':
      return 'edited';
    case 'retired':
      return 'retired';
    default:
      return null;
  }
};

export const mergeResolvedRow = (
  rows: ImportResultRow[],
  response: ImportResultRow[],
  key: string
): ImportResultRow[] => {
  const next = response.find((r) => r.key === key);
  return next ? rows.map((r) => (r.key === key ? next : r)) : rows;
};

export const orderByPrefill = <T extends { templateId: number }>(
  items: T[],
  suggestions: ExportPrefillTemplate[]
): T[] => {
  const rank = (item: T) =>
    suggestions.find((s) => s.templateId === item.templateId)?.stackOrder ??
    Number.POSITIVE_INFINITY;
  return items
    .map((item, index) => ({ item, index, rank: rank(item) }))
    .sort((a, b) =>
      a.rank === b.rank ? a.index - b.index : a.rank < b.rank ? -1 : 1
    )
    .map((x) => x.item);
};

export type ApplyPart = 'enabled' | 'optIn' | 'others';

export const applyResultParts = (result: {
  enabled: number;
  optInOff: number;
  othersTurnedOff: number;
}): { part: ApplyPart; count: number }[] =>
  [
    { part: 'enabled' as const, count: result.enabled },
    { part: 'optIn' as const, count: result.optInOff },
    { part: 'others' as const, count: result.othersTurnedOff },
  ].filter((p) => p.count > 0);
