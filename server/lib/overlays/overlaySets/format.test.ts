import { describe, expect, it } from 'vitest';
import {
  canonicalPayload,
  detokeniseAssetPaths,
  NEWER_FORMAT_MESSAGE,
  NOT_OVERLAY_FILE_MESSAGE,
  payloadHash,
  scanCollectionRefs,
  SetFormatError,
  tokeniseAssetPaths,
  validateManifest,
  verifyAsset,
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
      properties: { iconType: 'custom-icon', iconPath },
    },
    {
      id: 'b',
      type: 'raster',
      x: 0,
      y: 0,
      properties: { imagePath: '/assets/frame.png' },
    },
    {
      id: 'c',
      type: 'mapped-icon',
      x: 0,
      y: 0,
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

  it('has the sha256: prefix and a canonical string with sorted keys', () => {
    expect(payloadHash(base())).toMatch(/^sha256:[0-9a-f]{64}$/);
    const canon = canonicalPayload({
      type: 'x',
      tags: [],
      templateData: { b: 1, a: 2 },
    });
    expect(canon).toBe(
      '{"applicationCondition":null,"tags":[],"templateData":{"a":2,"b":1},"type":"x"}'
    );
  });
});

describe('scanCollectionRefs', () => {
  it('finds unique collection refs', () => {
    const refs = scanCollectionRefs({
      a: 'collectionRank:10165',
      b: ['x collectionRank:abc-1 y', 'collectionRank:10165'],
    });
    expect(refs.sort()).toEqual(['10165', 'abc-1']);
  });

  it('returns nothing when there are none', () => {
    expect(scanCollectionRefs({ a: 'plain' })).toEqual([]);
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
    assets: [{ file: `assets/${SHA16}.svg`, sha256: 'a'.repeat(64) }],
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
      const m = manifest({ assets: [{ file, sha256: 'a'.repeat(64) }] });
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
});
