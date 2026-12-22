import { describe, expect, it } from 'vitest';
import {
  canonicalPayload,
  detokeniseAssetPaths,
  MAX_CONDITION_RULES,
  MAX_CONDITION_SECTIONS,
  MAX_ELEMENTS,
  NEWER_FORMAT_MESSAGE,
  NOT_OVERLAY_FILE_MESSAGE,
  payloadHash,
  scanCollectionRefs,
  SetFormatError,
  tokeniseAssetPaths,
  validateManifest,
  verifyAsset,
  type SetPayload,
} from './format';

const SHA16 = '0123456789abcdef';
const USER_URL = `/api/v1/posters/icons/user/set-${SHA16}.svg`;
const TOKEN = `set-asset:${SHA16}.svg`;

const data = (iconPath = USER_URL) => ({
  width: 1000,
  height: 1500,
  elements: [
    {
      id: 'a',
      type: 'svg',
      x: 10,
      y: 20,
      width: 10,
      height: 10,
      properties: { iconType: 'custom-icon', iconPath },
    },
    {
      id: 'b',
      type: 'raster',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      properties: { imagePath: '/assets/frame.png' },
    },
    {
      id: 'c',
      type: 'mapped-icon',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      properties: {
        field: 'resolution',
        mappings: [
          { value: '1080', iconPath: USER_URL },
          {
            value: '4k',
            iconPath: `/api/v1/posters/icons/system/set-${SHA16}.svg`,
          },
        ],
      },
    },
  ],
});

describe('asset path tokens', () => {
  it('round-trips set icons through the token form', () => {
    const tokenised = tokeniseAssetPaths(data());
    const el = tokenised.elements as any[];
    expect(el[0].properties.iconPath).toBe(TOKEN);
    expect(el[2].properties.mappings[0].iconPath).toBe(TOKEN);
    expect(detokeniseAssetPaths(tokenised)).toEqual(data());
  });

  it('leaves system icons, /assets paths and non-set user icons alone', () => {
    const other = '/api/v1/posters/icons/user/my-own.svg';
    const input = data(other);
    const out = tokeniseAssetPaths(input) as any;
    expect(out.elements[0].properties.iconPath).toBe(other);
    expect(out.elements[1].properties.imagePath).toBe('/assets/frame.png');
    expect(out.elements[2].properties.mappings[1].iconPath).toBe(
      `/api/v1/posters/icons/system/set-${SHA16}.svg`
    );
  });

  it('does not mutate its input', () => {
    const input = data();
    tokeniseAssetPaths(input);
    expect((input.elements[0].properties as any).iconPath).toBe(USER_URL);
  });

  it('tolerates malformed mappings and elements', () => {
    const bad = {
      elements: [
        { type: 'mapped-icon', properties: { mappings: 'nope' } },
        { type: 'mapped-icon', properties: { mappings: [null, 3, {}] } },
        { type: 'svg' },
        null,
      ],
    };
    expect(() => tokeniseAssetPaths(bad)).not.toThrow();
    expect(() => detokeniseAssetPaths(bad)).not.toThrow();
    expect(() => tokeniseAssetPaths(null)).not.toThrow();
    expect(() => tokeniseAssetPaths({ elements: 'x' })).not.toThrow();
  });
});

describe('canonical payload hash', () => {
  const base = () => ({
    type: 'generic',
    tags: ['Atelier', 'target:season'],
    templateData: data(),
    applicationCondition: null,
  });

  it('is stable under key order, tag order, whitespace and duplicates', () => {
    const reordered = {
      applicationCondition: undefined,
      templateData: {
        elements: data().elements.map((e) =>
          Object.fromEntries(Object.entries(e).reverse())
        ),
        height: 1500,
        width: 1000,
      },
      tags: [' target:season', 'Atelier ', 'Atelier'],
      type: 'generic',
    };
    expect(payloadHash(reordered)).toBe(payloadHash(base()));
  });

  it('treats undefined and null conditions the same', () => {
    expect(payloadHash({ ...base(), applicationCondition: undefined })).toBe(
      payloadHash({ ...base(), applicationCondition: null })
    );
  });

  it('hashes the tokenised form, so a URL and its token agree', () => {
    const tokenised = { ...base(), templateData: tokeniseAssetPaths(data()) };
    expect(payloadHash(tokenised)).toBe(payloadHash(base()));
  });

  it('ignores name and description but not geometry', () => {
    const withText = { ...base(), name: 'Renamed', description: 'new' };
    expect(payloadHash(withText)).toBe(payloadHash(base()));
    const moved = base();
    moved.templateData.elements[0].x += 1;
    expect(payloadHash(moved)).not.toBe(payloadHash(base()));
  });

  it('ignores the template type, which the editor recomputes on save', () => {
    const withType = (type: string): SetPayload => ({
      ...base(),
      ...{ type },
    });
    expect(payloadHash(withType('rating'))).toBe(
      payloadHash(withType('status'))
    );
  });

  it('has the sha256: prefix and a canonical string with sorted keys', () => {
    expect(payloadHash(base())).toMatch(/^sha256:[0-9a-f]{64}$/);
    const canon = canonicalPayload({
      tags: [],
      templateData: { b: 1, a: 2 },
    });
    expect(canon).toBe(
      '{"applicationCondition":null,"tags":[],"templateData":{"a":2,"b":1}}'
    );
  });
});

describe('scanCollectionRefs', () => {
  const variable = (field: string) => ({
    type: 'variable',
    properties: { segments: [{ type: 'variable', field }] },
  });
  const cond = (field: string) => ({
    sections: [{ rules: [{ field, operator: 'exists', value: true }] }],
  });

  it('finds unique refs in variables, element conditions and the application condition', () => {
    const refs = scanCollectionRefs(
      {
        elements: [
          variable('collectionRank:10165'),
          {
            type: 'tile',
            condition: cond('collectionRank:abc-1'),
            properties: {},
          },
          variable('collectionRank:10165'),
        ],
      },
      cond('collectionRank:only-cond')
    );
    expect(refs.sort()).toEqual(['10165', 'abc-1', 'only-cond']);
  });

  it('ignores text that merely contains the prefix', () => {
    expect(
      scanCollectionRefs({
        elements: [{ type: 'text', properties: { text: 'collectionRank:99' } }],
      })
    ).toEqual([]);
  });

  it('returns nothing for empty or malformed data', () => {
    expect(scanCollectionRefs({ a: 'plain' })).toEqual([]);
    expect(scanCollectionRefs(null, null)).toEqual([]);
  });
});

describe('verifyAsset', () => {
  it('accepts matching bytes and rejects others', () => {
    const buf = Buffer.from('hello');
    const sha =
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
    expect(verifyAsset(buf, sha)).toBe(true);
    expect(verifyAsset(Buffer.from('hellp'), sha)).toBe(false);
  });
});

describe('validateManifest', () => {
  const entry = (over: Record<string, unknown> = {}) => {
    const e: any = {
      key: 'laurels',
      name: 'Laurels',
      description: '',
      type: 'generic',
      tags: ['Atelier'],
      templateData: tokeniseAssetPaths(data()),
      applicationCondition: null,
      placement: {
        mediaTypes: ['movie', 'show'],
        stackOrder: 0,
        defaultEnabled: true,
      },
      ...over,
    };
    e.contentHash = over.contentHash ?? payloadHash(e);
    return e;
  };
  const manifest = (over: Record<string, unknown> = {}): any => ({
    format: 'agregarr-overlay-set',
    formatVersion: 1,
    set: {
      uuid: '3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b',
      name: 'Atelier',
      revision: 3,
    },
    templates: [entry()],
    assets: [{ file: `assets/${SHA16}.svg`, sha256: SHA16 + 'a'.repeat(48) }],
    ...over,
  });
  const names = [`assets/${SHA16}.svg`, 'set.json'];
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(SetFormatError);
      return e as SetFormatError;
    }
    throw new Error('did not throw');
  };
  const invalid = (m: unknown, entryNames = names) => {
    const err = code(() => validateManifest(m, entryNames));
    expect(err.code).toBe('INVALID_SET');
    return err.message;
  };

  it('accepts a valid manifest', () => {
    expect(validateManifest(manifest(), names).set.name).toBe('Atelier');
    expect(
      validateManifest(JSON.stringify(manifest()), names).set.revision
    ).toBe(3);
  });

  it('NOT_OVERLAY_FILE for unparseable, non-object and foreign json', () => {
    for (const bad of ['{nope', 42, null, [], { format: 'other' }, {}]) {
      const err = code(() => validateManifest(bad, names));
      expect(err.code).toBe('NOT_OVERLAY_FILE');
      expect(err.message).toBe(NOT_OVERLAY_FILE_MESSAGE);
    }
    expect(NOT_OVERLAY_FILE_MESSAGE).toBe(
      "This file isn't an overlay template or overlay set."
    );
  });

  it('NEWER_FORMAT for formatVersion 2, with the exact message', () => {
    const err = code(() =>
      validateManifest(manifest({ formatVersion: 2 }), names)
    );
    expect(err.code).toBe('NEWER_FORMAT');
    expect(err.message).toBe(
      'This set was made with a newer version of Agregarr. Update Agregarr to import it.'
    );
    expect(NEWER_FORMAT_MESSAGE).toBe(err.message);
  });

  it('INVALID_SET for a bad formatVersion', () => {
    expect(invalid(manifest({ formatVersion: 'one' }))).toMatch(
      /formatVersion/
    );
  });

  it('INVALID_SET for a bad template key', () => {
    for (const key of ['Bad', '-x', '', 'a'.repeat(65), 'a b']) {
      expect(invalid(manifest({ templates: [entry({ key })] }))).toMatch(/key/);
    }
  });

  it('INVALID_SET for a duplicate key', () => {
    expect(invalid(manifest({ templates: [entry(), entry()] }))).toMatch(
      /duplicate/
    );
  });

  it('INVALID_SET for a bad revision', () => {
    for (const revision of [0, -1, 1.5, '3']) {
      const m = manifest();
      m.set.revision = revision;
      expect(invalid(m)).toMatch(/revision/);
    }
  });

  it('INVALID_SET for a uuid that is not v4', () => {
    for (const uuid of ['nope', '3f2b8c1e-5a4d-1e6f-8a9b-0c1d2e3f4a5b']) {
      const m = manifest();
      m.set.uuid = uuid;
      expect(invalid(m)).toMatch(/uuid/);
    }
  });

  it('INVALID_SET for an unknown media type', () => {
    const e = entry({
      placement: {
        mediaTypes: ['movie', 'episode'],
        stackOrder: 0,
        defaultEnabled: true,
      },
    });
    expect(invalid(manifest({ templates: [e] }))).toMatch(/mediaTypes/);
  });

  it('INVALID_SET for an asset file outside assets/', () => {
    for (const file of [
      'icons/x.svg',
      'assets/../x.svg',
      '/assets/x.svg',
      'assets/a/b.svg',
    ]) {
      const m = manifest({
        assets: [{ file, sha256: SHA16 + 'a'.repeat(48) }],
      });
      expect(invalid(m, [...names, file])).toMatch(/assets\[0\]\.file/);
    }
  });

  it('INVALID_SET for a token whose asset is not listed', () => {
    expect(invalid(manifest({ assets: [] }))).toMatch(
      new RegExp(`${SHA16}\\.svg.*not listed`)
    );
  });

  it('INVALID_SET for a listed asset missing from the zip', () => {
    expect(invalid(manifest(), ['set.json'])).toMatch(/missing/);
  });

  it('INVALID_SET when contentHash does not match', () => {
    const tampered = entry({ contentHash: `sha256:${'0'.repeat(64)}` });
    expect(invalid(manifest({ templates: [tampered] }))).toMatch(/contentHash/);
    const edited = entry();
    edited.templateData.width = 999;
    expect(invalid(manifest({ templates: [edited] }))).toMatch(/contentHash/);
  });

  it('returns a fresh object holding only known fields, with the uuid lowercased', () => {
    const input = manifest({ extra: 'x' });
    input.set.uuid = input.set.uuid.toUpperCase();
    input.set.junk = 1;
    input.templates[0].junk = 1;
    const out: any = validateManifest(input, names);
    expect(out).not.toBe(input);
    expect(out.templates[0]).not.toBe(input.templates[0]);
    expect(out.templates[0].templateData).not.toBe(
      input.templates[0].templateData
    );
    expect(out.extra).toBeUndefined();
    expect(out.set.junk).toBeUndefined();
    expect(out.templates[0].junk).toBeUndefined();
    expect(out.set.uuid).toBe('3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b');
  });

  it('only accepts known template types', () => {
    expect(
      invalid(manifest({ templates: [entry({ type: 'bogus' })] }))
    ).toMatch(/type/);
    for (const type of [
      'rating',
      'metadata',
      'technical',
      'status',
      'generic',
    ]) {
      expect(() =>
        validateManifest(manifest({ templates: [entry({ type })] }), names)
      ).not.toThrow();
    }
  });

  it('checks the shape of application and element conditions', () => {
    const rule = { field: 'a', operator: 'eq', value: 1 };
    const withApp = (applicationCondition: unknown) =>
      manifest({ templates: [entry({ applicationCondition })] });
    const withElement = (condition: unknown) => {
      const e = entry();
      e.templateData.elements[0].condition = condition;
      e.contentHash = payloadHash(e);
      return manifest({ templates: [e] });
    };
    const bad: unknown[] = [
      {},
      { sections: 'x' },
      { sections: [3] },
      { sections: [{}] },
      { sections: [{ rules: [{ operator: 'eq' }] }] },
      { sections: [{ rules: [{ field: 'a' }] }] },
      { sections: [{ rules: [3] }] },
      { sections: [{ sectionOperator: 'xor', rules: [rule] }] },
      { sections: [{ rules: [{ ...rule, ruleOperator: 'xor' }] }] },
      {
        sections: Array.from({ length: MAX_CONDITION_SECTIONS + 1 }, () => ({
          rules: [],
        })),
      },
      {
        sections: [
          {
            rules: Array.from({ length: MAX_CONDITION_RULES + 1 }, () => rule),
          },
        ],
      },
    ];
    for (const condition of bad) {
      expect(invalid(withApp(condition))).toMatch(/applicationCondition/);
      expect(invalid(withElement(condition))).toMatch(/condition/);
    }
    const good = [
      { sections: [] },
      { sections: [{ rules: [rule] }] },
      {
        sections: [
          { rules: [rule, { ...rule, ruleOperator: 'or' }] },
          { sectionOperator: 'and', rules: [{ field: 'b', operator: 'gt' }] },
        ],
      },
      { sections: Array.from({ length: 84 }, () => ({ rules: [rule] })) },
      {
        sections: Array.from({ length: MAX_CONDITION_SECTIONS }, () => ({
          rules: [],
        })),
      },
      {
        sections: [
          { rules: Array.from({ length: MAX_CONDITION_RULES }, () => rule) },
        ],
      },
    ];
    for (const condition of good) {
      expect(() => validateManifest(withApp(condition), names)).not.toThrow();
      expect(() =>
        validateManifest(withElement(condition), names)
      ).not.toThrow();
    }
  });

  it('checks element structure', () => {
    const bad = (mut: (td: any) => void) => {
      const e = entry();
      mut(e.templateData);
      e.contentHash = payloadHash(e);
      return invalid(manifest({ templates: [e] }));
    };
    expect(
      bad((td) => {
        td.elements = 'x';
      })
    ).toMatch(/elements/);
    expect(
      bad((td) => {
        td.elements = [3];
      })
    ).toMatch(/elements\[0\]/);
    expect(
      bad((td) => {
        td.elements[0].type = 'bogus';
      })
    ).toMatch(/type/);
    expect(
      bad((td) => {
        delete td.elements[0].width;
      })
    ).toMatch(/width/);
    expect(
      bad((td) => {
        td.width = '1000';
      })
    ).toMatch(/width and height/);
  });

  it('rejects more than one unconditional variable element', () => {
    const v = (condition?: unknown) => ({
      type: 'variable',
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      properties: { segments: [] },
      condition,
    });
    const make = (els: unknown[]) => {
      const e = entry();
      e.templateData.elements = els;
      e.contentHash = payloadHash(e);
      return manifest({ templates: [e], assets: [] });
    };
    expect(invalid(make([v(), v({ sections: [] })]), names)).toMatch(
      /variable/
    );
    const withRule = {
      sections: [{ rules: [{ field: 'a', operator: 'eq', value: 1 }] }],
    };
    expect(() =>
      validateManifest(make([v(), v(withRule), v(withRule)]), names)
    ).not.toThrow();
  });

  it('enforces the size caps', () => {
    const redo = (e: any) => {
      e.contentHash = payloadHash(e);
      return e;
    };
    expect(invalid(manifest({ templates: [entry({ name: '' })] }))).toMatch(
      /name/
    );
    expect(
      invalid(manifest({ templates: [entry({ name: 'x'.repeat(201) })] }))
    ).toMatch(/name/);
    expect(
      invalid(manifest({ templates: [entry({ tags: Array(51).fill('t') })] }))
    ).toMatch(/tags/);
    expect(
      invalid(manifest({ templates: [entry({ tags: ['x'.repeat(101)] })] }))
    ).toMatch(/tags/);
    const many = entry();
    many.templateData.elements = Array(MAX_ELEMENTS + 1).fill({
      type: 'tile',
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      properties: {},
    });
    expect(invalid(manifest({ templates: [redo(many)], assets: [] }))).toMatch(
      new RegExp(`more than ${MAX_ELEMENTS}`)
    );
    const maps = entry();
    maps.templateData.elements = [
      {
        type: 'mapped-icon',
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        properties: { mappings: Array(1001).fill({ value: 'a' }) },
      },
    ];
    expect(invalid(manifest({ templates: [redo(maps)], assets: [] }))).toMatch(
      /more than 1000/
    );
    const templates = Array.from({ length: 101 }, (_, i) =>
      entry({
        key: `k${i}`,
        placement: {
          mediaTypes: ['movie'],
          stackOrder: i,
          defaultEnabled: true,
        },
      })
    );
    expect(invalid(manifest({ templates }))).toMatch(
      /templates has more than 100/
    );
    const assets = Array.from({ length: 100 }, (_, i) => ({
      file: `assets/${String(i).padStart(16, '0')}.svg`,
      sha256: String(i).padStart(16, '0') + 'a'.repeat(48),
    }));
    expect(
      invalid(manifest({ assets }), [...names, ...assets.map((a) => a.file)])
    ).toMatch(/assets has more than 99/);
  });

  it('requires safe-integer revision and stackOrder', () => {
    const m = manifest();
    m.set.revision = Number.MAX_SAFE_INTEGER + 2;
    expect(invalid(m)).toMatch(/revision/);
    const e = entry({
      placement: {
        mediaTypes: ['movie'],
        stackOrder: 2 ** 60,
        defaultEnabled: true,
      },
    });
    expect(invalid(manifest({ templates: [e] }))).toMatch(/stackOrder/);
  });

  it('assets must be assets/<sha16>.svg|png matching their sha256 and unique', () => {
    const sha = SHA16 + 'a'.repeat(48);
    for (const file of [`assets/${SHA16}.jpg`, 'assets/short.svg']) {
      expect(
        invalid(manifest({ assets: [{ file, sha256: sha }] }), [...names, file])
      ).toMatch(/assets\[0\]\.file/);
    }
    expect(
      invalid(
        manifest({
          assets: [{ file: `assets/${SHA16}.svg`, sha256: 'b'.repeat(64) }],
        })
      )
    ).toMatch(/does not match its sha256/);
    expect(
      invalid(
        manifest({
          assets: [
            { file: `assets/${SHA16}.svg`, sha256: sha },
            { file: `assets/${SHA16}.svg`, sha256: sha },
          ],
        })
      )
    ).toMatch(/duplicate/);
  });

  it('token-looking text outside asset fields is fine', () => {
    const e = entry();
    e.templateData.elements.push({
      type: 'text',
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      properties: { text: 'set-asset:ffffffffffffffff.svg' },
    });
    e.contentHash = payloadHash(e);
    expect(() =>
      validateManifest(manifest({ templates: [e] }), names)
    ).not.toThrow();
  });

  it('every asset field must be a listed token, a system icon or an /assets path', () => {
    const withPath = (iconPath: string) => {
      const e = entry();
      e.templateData.elements[0].properties.iconPath = iconPath;
      e.contentHash = payloadHash(e);
      return manifest({ templates: [e] });
    };
    const bads = [
      USER_URL,
      '/api/v1/posters/icons/user/other.svg',
      '/api/v1/posters/icons/system/a/b.svg',
      '/api/v1/posters/icons/system/..',
      '/api/v1/posters/icons/system/',
      '/assets/../etc/passwd',
      'https://example.com/x.svg',
      'set-asset:ffffffffffffffff.svg',
    ];
    for (const p of bads) {
      expect(invalid(withPath(p))).toMatch(
        /templates\[0\]\.templateData\.elements\[0\]\.properties\.iconPath/
      );
    }
    for (const p of [
      '/api/v1/posters/icons/system/plex.svg',
      '/assets/frames/a.png',
      TOKEN,
    ]) {
      expect(() => validateManifest(withPath(p), names)).not.toThrow();
    }
  });

  it('validates requires and the optional set text fields', () => {
    const ok = manifest({
      requires: {
        fonts: ['A'],
        collections: [{ ref: '1', name: 'n' }, { ref: '2' }],
      },
    });
    ok.set.description = 'd';
    ok.set.exportedAt = 'x';
    ok.set.exportedFrom = 'y';
    const out = validateManifest(ok, names);
    expect(out.requires).toEqual({
      fonts: ['A'],
      collections: [{ ref: '1', name: 'n' }, { ref: '2' }],
    });
    expect(out.set.exportedFrom).toBe('y');
    expect(invalid(manifest({ requires: { fonts: [1] } }))).toMatch(
      /requires\.fonts/
    );
    expect(
      invalid(manifest({ requires: { collections: [{ ref: 5 }] } }))
    ).toMatch(/requires\.collections/);
    expect(
      invalid(manifest({ requires: { collections: [{ ref: '1', name: 5 }] } }))
    ).toMatch(/name/);
    expect(invalid(manifest({ requires: 'x' }))).toMatch(/requires/);
    const m = manifest();
    m.set.description = 5;
    expect(invalid(m)).toMatch(/set\.description/);
  });

  it('stackOrder must be unique and mediaTypes must not repeat', () => {
    const a = entry();
    const b = entry({ key: 'other' });
    expect(invalid(manifest({ templates: [a, b] }))).toMatch(
      /stackOrder is a duplicate/
    );
    const dup = entry({
      placement: {
        mediaTypes: ['movie', 'movie'],
        stackOrder: 0,
        defaultEnabled: true,
      },
    });
    expect(invalid(manifest({ templates: [dup] }))).toMatch(/mediaTypes/);
  });
});
