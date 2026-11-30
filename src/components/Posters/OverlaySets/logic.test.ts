import { describe, expect, it } from 'vitest';
import type { InspectRow, OverlaySetSummary, SetMember } from './api';
import {
  buildImportChoices,
  buildResolveChoices,
  canExport,
  canImport,
  chipLabels,
  defaultTicked,
  exportDisabledReason,
  exportFileName,
  librariesForSet,
  librariesWithMembers,
  needsTargetsKind,
  orderedSetMembers,
  outcomeLabelKey,
  slugify,
  statusHasCheckbox,
  templateSetInfo,
  toggleMediaType,
} from './logic';

const member = (over: Partial<SetMember>): SetMember => ({
  key: 'k',
  templateId: 1,
  name: 'T',
  stackOrder: 0,
  mediaTypes: ['movie', 'show'],
  defaultEnabled: true,
  retired: false,
  edited: false,
  ...over,
});

const set = (over: Partial<OverlaySetSummary>): OverlaySetSummary => ({
  uuid: 'u1',
  name: 'Atelier',
  revision: 3,
  origin: 'imported',
  shortId: 'abc123',
  members: [],
  memberCount: 0,
  editedCount: 0,
  ...over,
});

const rows: InspectRow[] = [
  { key: 'a', name: 'A', status: 'new', templateId: null, currentName: null },
  {
    key: 'b',
    name: 'B',
    status: 'update',
    templateId: null,
    currentName: null,
  },
  {
    key: 'c',
    name: 'C',
    status: 'unchanged',
    templateId: null,
    currentName: null,
  },
  {
    key: 'd',
    name: 'D',
    status: 'edited',
    templateId: null,
    currentName: null,
  },
  {
    key: 'e',
    name: 'E',
    status: 'retired',
    templateId: null,
    currentName: null,
  },
];

describe('import rows', () => {
  it('only New and Update get a checkbox, ticked by default', () => {
    expect(rows.filter((r) => statusHasCheckbox(r.status)).length).toBe(2);
    expect(Array.from(defaultTicked(rows)).sort()).toEqual(['a', 'b']);
  });

  it('skip lists only unticked rows that have a checkbox', () => {
    const choices = buildImportChoices({
      rows,
      ticked: new Set(['a']),
      manifestHash: 'h',
      direction: 'newer',
    });
    expect(choices.skip).toEqual(['b']);
    expect(choices.allowOlder).toBeUndefined();
    expect(choices.expectManifestHash).toBe('h');
  });

  it('older direction sends allowOlder', () => {
    const choices = buildImportChoices({
      rows,
      ticked: new Set(),
      manifestHash: 'h',
      direction: 'older',
    });
    expect(choices.allowOlder).toBe(true);
  });

  it('replace and copy skip every other row', () => {
    const replace = buildResolveChoices({
      rows,
      key: 'd',
      mode: 'replace',
      manifestHash: 'h',
      direction: 'newer',
    });
    expect(replace.replace).toEqual(['d']);
    expect(replace.copy).toEqual([]);
    expect(replace.skip).toEqual(['a', 'b', 'c', 'e']);
    const copy = buildResolveChoices({
      rows,
      key: 'd',
      mode: 'copy',
      manifestHash: 'h',
      direction: 'newer',
    });
    expect(copy.copy).toEqual(['d']);
    expect(copy.replace).toEqual([]);
  });

  it('Import is disabled with nothing ticked unless a newer file changes placement', () => {
    expect(
      canImport({ tickedCount: 0, installedRevision: null, direction: 'new' })
    ).toBe(false);
    expect(
      canImport({ tickedCount: 0, installedRevision: 3, direction: 'same' })
    ).toBe(false);
    expect(
      canImport({ tickedCount: 0, installedRevision: 3, direction: 'newer' })
    ).toBe(true);
    expect(
      canImport({ tickedCount: 1, installedRevision: null, direction: 'new' })
    ).toBe(true);
  });

  it('maps server outcomes to appendix status labels', () => {
    expect(outcomeLabelKey('created')).toBe('new');
    expect(outcomeLabelKey('replaced')).toBe('update');
    expect(outcomeLabelKey('kept')).toBe('edited');
    expect(outcomeLabelKey('skipped')).toBeNull();
  });
});

describe('chips', () => {
  it('adds the short id only when two sets share a name', () => {
    const labels = chipLabels([
      set({ uuid: 'u1', name: 'Atelier', shortId: 'aaa111' }),
      set({ uuid: 'u2', name: 'Atelier', shortId: 'bbb222' }),
      set({ uuid: 'u3', name: 'Selvedge', shortId: 'ccc333' }),
    ]);
    expect(labels.map((l) => l.label)).toEqual([
      'Atelier (aaa111)',
      'Atelier (bbb222)',
      'Selvedge',
    ]);
  });

  it('keys template badges by template id, retired included, deleted skipped', () => {
    const info = templateSetInfo([
      set({
        members: [
          member({ templateId: 5, edited: true }),
          member({ key: 'r', templateId: 6, retired: true }),
          member({ key: 'x', templateId: null }),
        ],
      }),
    ]);
    expect(Object.keys(info)).toEqual(['5', '6']);
    expect(info[5].edited).toBe(true);
    expect(info[6].retired).toBe(true);
  });
});

describe('apply', () => {
  const libs = [
    { key: '1', type: 'movie' as const },
    { key: '2', type: 'show' as const },
  ];

  it('lists only libraries a live member supports', () => {
    expect(
      librariesForSet(libs, [member({ mediaTypes: ['movie'] })]).map(
        (l) => l.key
      )
    ).toEqual(['1']);
    expect(
      librariesForSet(libs, [member({ mediaTypes: ['show'], retired: true })])
    ).toEqual([]);
  });

  it('picks the artwork note wording', () => {
    expect(needsTargetsKind([])).toBe('none');
    expect(needsTargetsKind(['season'])).toBe('season');
    expect(needsTargetsKind(['episode'])).toBe('episode');
    expect(needsTargetsKind(['season', 'episode'])).toBe('both');
  });
});

describe('remove', () => {
  it('lists libraries whose config holds any member', () => {
    expect(
      librariesWithMembers(
        [
          { libraryId: '1', enabledOverlays: [{ templateId: 9 }] },
          { libraryId: '2', enabledOverlays: [{ templateId: 5 }] },
        ],
        new Set([5, 6])
      )
    ).toEqual(['2']);
  });
});

describe('export', () => {
  const sets = [
    set({
      uuid: 'u1',
      name: 'Atelier',
      members: [member({ templateId: 5 })],
    }),
  ];

  it('refuses presets and templates in another set', () => {
    expect(
      exportDisabledReason({
        template: { id: 1, isDefault: true },
        sets,
      })
    ).toEqual({ kind: 'builtIn' });
    expect(
      exportDisabledReason({
        template: { id: 5, isDefault: false },
        sets,
      })
    ).toEqual({ kind: 'inSet', setName: 'Atelier' });
    expect(
      exportDisabledReason({
        template: { id: 5, isDefault: false },
        sets,
        currentSetUuid: 'u1',
      })
    ).toBeNull();
  });

  it('orders set members top first and drops retired ones', () => {
    const ordered = orderedSetMembers(
      set({
        members: [
          member({ key: 'b', stackOrder: 1 }),
          member({ key: 'a', stackOrder: 0 }),
          member({ key: 'r', stackOrder: 2, retired: true }),
        ],
      })
    );
    expect(ordered.map((m) => m.key)).toEqual(['a', 'b']);
  });

  it('builds the file name from the set name', () => {
    expect(slugify('Lounge')).toBe('lounge');
    expect(exportFileName('My  Set!')).toBe('my-set.overlayset.zip');
    expect(slugify('!!!')).toBe('overlay-set');
  });

  it('needs a name, a template and a media type on each', () => {
    const ok = {
      templateId: 1,
      mediaTypes: ['movie' as const],
      defaultEnabled: true,
    };
    expect(canExport('Lounge', [ok])).toBe(true);
    expect(canExport(' ', [ok])).toBe(false);
    expect(canExport('Lounge', [])).toBe(false);
    expect(canExport('Lounge', [{ ...ok, mediaTypes: [] }])).toBe(false);
  });

  it('toggles media types in a stable order', () => {
    expect(toggleMediaType(['show'], 'movie')).toEqual(['movie', 'show']);
    expect(toggleMediaType(['movie', 'show'], 'movie')).toEqual(['show']);
  });
});
