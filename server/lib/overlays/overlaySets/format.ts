import type {
  OverlayTemplate,
  OverlayTemplateType,
} from '@server/entity/OverlayTemplate';
import { extractRankCollectionIds } from '@server/lib/overlays/collectionRank';
import { hasEffectiveCondition } from '@server/lib/overlays/conditionEvaluator';
import { createHash } from 'crypto';

export const SET_FORMAT = 'agregarr-overlay-set';
export const SET_FORMAT_VERSION = 1;

export type SetMediaType = 'movie' | 'show';

export interface SetTemplateEntry {
  key: string;
  name: string;
  description?: string;
  type: string;
  tags: string[];
  templateData: Record<string, unknown>;
  applicationCondition: Record<string, unknown> | null;
  placement: {
    mediaTypes: SetMediaType[];
    stackOrder: number;
    defaultEnabled: boolean;
  };
  contentHash: string;
}

export interface SetManifest {
  format: typeof SET_FORMAT;
  formatVersion: number;
  set: {
    uuid: string;
    name: string;
    revision: number;
    description?: string;
    exportedAt?: string;
    exportedFrom?: string;
  };
  templates: SetTemplateEntry[];
  assets: { file: string; sha256: string }[];
  requires?: {
    fonts?: string[];
    collections?: { ref: string; name?: string }[];
  };
}

export type SetFormatErrorCode =
  | 'NOT_OVERLAY_FILE'
  | 'NEWER_FORMAT'
  | 'INVALID_SET';

export class SetFormatError extends Error {
  constructor(public readonly code: SetFormatErrorCode, message: string) {
    super(message);
    this.name = 'SetFormatError';
  }
}

export const NOT_OVERLAY_FILE_MESSAGE =
  "This file isn't an overlay template or overlay set.";
export const NEWER_FORMAT_MESSAGE =
  'This set was made with a newer version of Agregarr. Update Agregarr to import it.';

export const MAX_TEMPLATES = 100;
export const MAX_ASSETS = 99;
export const MAX_TAGS = 50;
export const MAX_TAG_LENGTH = 100;
export const MAX_ELEMENTS = 2000;
export const MAX_MAPPINGS = 1000;
export const MAX_NAME_LENGTH = 200;
export const MAX_CONDITION_SECTIONS = 1000;
export const MAX_CONDITION_RULES = 1000;

const TEMPLATE_TYPES: readonly OverlayTemplateType[] = [
  'rating',
  'metadata',
  'technical',
  'status',
  'generic',
];

const USER_ICON_URL =
  /^\/api\/v1\/posters\/icons\/user\/set-([0-9a-f]{16}\.[a-z0-9]+)$/;
const ASSET_TOKEN = /^set-asset:([0-9a-f]{16}\.[a-z0-9]+)$/;
const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ASSET_FILE = /^assets\/([0-9a-f]{16})\.(svg|png)$/;
const SYSTEM_ICON_PREFIX = '/api/v1/posters/icons/system/';
const ELEMENT_TYPES = [
  'text',
  'tile',
  'variable',
  'raster',
  'svg',
  'mapped-icon',
];
const HASH_PREFIX = 'sha256:';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const sha256Hex = (data: Buffer | string): string =>
  createHash('sha256').update(data).digest('hex');

interface AssetField {
  holder: Record<string, unknown>;
  key: string;
  label: string;
}

function assetFields(templateData: unknown): AssetField[] {
  const fields: AssetField[] = [];
  if (!isObject(templateData) || !Array.isArray(templateData.elements)) {
    return fields;
  }
  const add = (holder: unknown, key: string, label: string) => {
    if (isObject(holder) && typeof holder[key] === 'string') {
      fields.push({ holder, key, label });
    }
  };
  templateData.elements.forEach((element, i) => {
    if (!isObject(element) || !isObject(element.properties)) return;
    const props = element.properties;
    const base = `elements[${i}].properties`;
    if (element.type === 'svg') add(props, 'iconPath', `${base}.iconPath`);
    else if (element.type === 'raster') {
      add(props, 'imagePath', `${base}.imagePath`);
    } else if (
      element.type === 'mapped-icon' &&
      Array.isArray(props.mappings)
    ) {
      props.mappings.forEach((mapping, j) =>
        add(mapping, 'iconPath', `${base}.mappings[${j}].iconPath`)
      );
    }
  });
  return fields;
}

export function mapAssetPaths(
  templateData: unknown,
  convert: (value: string) => string
): unknown {
  const clone = JSON.parse(JSON.stringify(templateData ?? null));
  for (const { holder, key } of assetFields(clone)) {
    holder[key] = convert(holder[key] as string);
  }
  return clone;
}

export const tokeniseAssetPaths = <T>(templateData: T): T =>
  mapAssetPaths(templateData, (value) => {
    const match = USER_ICON_URL.exec(value);
    return match ? `set-asset:${match[1]}` : value;
  }) as T;

export const detokeniseAssetPaths = <T>(templateData: T): T =>
  mapAssetPaths(templateData, (value) => {
    const match = ASSET_TOKEN.exec(value);
    return match ? `/api/v1/posters/icons/user/set-${match[1]}` : value;
  }) as T;

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (isObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys(value[k])])
    );
  }
  return value;
}

export interface SetPayload {
  tags?: string[] | null;
  templateData: unknown;
  applicationCondition?: unknown;
}

export function canonicalPayload(payload: SetPayload): string {
  const tags = [
    ...new Set((payload.tags ?? []).map((t) => t.trim()).filter(Boolean)),
  ].sort();
  return JSON.stringify(
    sortKeys({
      tags,
      templateData: tokeniseAssetPaths(payload.templateData),
      applicationCondition: payload.applicationCondition ?? null,
    })
  );
}

export const payloadHash = (payload: SetPayload): string =>
  HASH_PREFIX + sha256Hex(canonicalPayload(payload));

export const hashTemplateRow = (row: OverlayTemplate): string =>
  payloadHash({
    tags: row.getTags(),
    templateData: row.getTemplateData(),
    applicationCondition: row.getApplicationCondition() ?? null,
  });

export function scanCollectionRefs(
  templateData: unknown,
  applicationCondition?: unknown
): string[] {
  const elements =
    isObject(templateData) && Array.isArray(templateData.elements)
      ? templateData.elements
      : [];
  return [
    ...extractRankCollectionIds(
      [{ elements } as Parameters<typeof extractRankCollectionIds>[0][number]],
      [
        applicationCondition as NonNullable<
          Parameters<typeof extractRankCollectionIds>[1]
        >[number],
      ]
    ),
  ];
}

export function verifyAsset(buffer: Buffer, expectedSha256: string): boolean {
  return sha256Hex(buffer) === expectedSha256.toLowerCase();
}

const invalid = (message: string) => new SetFormatError('INVALID_SET', message);

const isSafeInt = (v: unknown, min: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min;

const isFiniteNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

const text = (v: unknown, min: number, max: number): v is string =>
  typeof v === 'string' && v.length >= min && v.length <= max;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function validateCondition(condition: unknown, at: string) {
  if (!isObject(condition)) throw invalid(`${at} must be an object`);
  const { sections } = condition;
  if (!Array.isArray(sections)) {
    throw invalid(`${at}.sections must be a list`);
  }
  if (sections.length > MAX_CONDITION_SECTIONS) {
    throw invalid(`${at}.sections has more than ${MAX_CONDITION_SECTIONS}`);
  }
  const operatorOk = (v: unknown) => v == null || v === 'and' || v === 'or';
  sections.forEach((section, i) => {
    const sat = `${at}.sections[${i}]`;
    if (!isObject(section)) throw invalid(`${sat} must be an object`);
    if (!operatorOk(section.sectionOperator)) {
      throw invalid(`${sat}.sectionOperator must be and or or`);
    }
    if (!Array.isArray(section.rules)) {
      throw invalid(`${sat}.rules must be a list`);
    }
    if (section.rules.length > MAX_CONDITION_RULES) {
      throw invalid(`${sat}.rules has more than ${MAX_CONDITION_RULES}`);
    }
    section.rules.forEach((rule, j) => {
      const rat = `${sat}.rules[${j}]`;
      if (!isObject(rule)) throw invalid(`${rat} must be an object`);
      if (typeof rule.field !== 'string' || typeof rule.operator !== 'string') {
        throw invalid(`${rat} needs a field and an operator`);
      }
      if (!operatorOk(rule.ruleOperator)) {
        throw invalid(`${rat}.ruleOperator must be and or or`);
      }
    });
  });
}

function validateElements(templateData: Record<string, unknown>, at: string) {
  if (!isFiniteNum(templateData.width) || !isFiniteNum(templateData.height)) {
    throw invalid(`${at}.templateData width and height must be numbers`);
  }
  const elements = templateData.elements;
  if (!Array.isArray(elements)) {
    throw invalid(`${at}.templateData.elements must be a list`);
  }
  if (elements.length > MAX_ELEMENTS) {
    throw invalid(`${at}.templateData.elements has more than ${MAX_ELEMENTS}`);
  }
  let unconditionalVariables = 0;
  elements.forEach((el, i) => {
    const eat = `${at}.templateData.elements[${i}]`;
    if (!isObject(el)) throw invalid(`${eat} must be an object`);
    if (typeof el.type !== 'string' || !ELEMENT_TYPES.includes(el.type)) {
      throw invalid(`${eat}.type is not a known element type`);
    }
    for (const dim of ['x', 'y', 'width', 'height']) {
      if (!isFiniteNum(el[dim]))
        throw invalid(`${eat}.${dim} must be a number`);
    }
    if (el.condition != null)
      validateCondition(el.condition, `${eat}.condition`);
    if (
      el.type === 'variable' &&
      !hasEffectiveCondition(el.condition as never)
    ) {
      unconditionalVariables++;
    }
    const mappings = isObject(el.properties)
      ? el.properties.mappings
      : undefined;
    if (Array.isArray(mappings) && mappings.length > MAX_MAPPINGS) {
      throw invalid(`${eat}.properties.mappings has more than ${MAX_MAPPINGS}`);
    }
  });
  if (unconditionalVariables > 1) {
    throw invalid(
      `${at} has multiple variable elements without a condition; only one is allowed`
    );
  }
}

function validateAssetFields(
  templateData: Record<string, unknown>,
  at: string,
  listed: Set<string>
) {
  for (const { holder, key, label } of assetFields(templateData)) {
    const value = holder[key] as string;
    if (value === '') continue;
    const where = `${at}.templateData.${label}`;
    const token = ASSET_TOKEN.exec(value);
    if (token) {
      if (!listed.has(token[1])) {
        throw invalid(
          `${where} uses asset ${token[1]} that is not listed in assets`
        );
      }
    } else if (value.startsWith(SYSTEM_ICON_PREFIX)) {
      const name = value.slice(SYSTEM_ICON_PREFIX.length);
      if (!name || name.includes('/') || name.includes('..')) {
        throw invalid(`${where} is not a valid system icon path`);
      }
    } else if (value.startsWith('/assets/')) {
      if (value.split('/').includes('..')) {
        throw invalid(`${where} is not a valid asset path`);
      }
    } else {
      throw invalid(
        `${where} must be a set asset, a system icon or an /assets path`
      );
    }
  }
}

function validateTemplate(
  raw: unknown,
  index: number,
  listed: Set<string>
): SetTemplateEntry {
  const at = `templates[${index}]`;
  if (!isObject(raw)) throw invalid(`${at} must be an object`);
  if (typeof raw.key !== 'string' || !KEY_PATTERN.test(raw.key)) {
    throw invalid(`${at}.key is not a valid key`);
  }
  if (!text(raw.name, 1, MAX_NAME_LENGTH)) {
    throw invalid(`${at}.name must be 1 to ${MAX_NAME_LENGTH} characters`);
  }
  if (raw.description != null && typeof raw.description !== 'string') {
    throw invalid(`${at}.description must be text`);
  }
  if (
    typeof raw.type !== 'string' ||
    !TEMPLATE_TYPES.includes(raw.type as OverlayTemplateType)
  ) {
    throw invalid(`${at}.type is not a known template type`);
  }
  if (
    !Array.isArray(raw.tags) ||
    raw.tags.length > MAX_TAGS ||
    raw.tags.some((t) => !text(t, 0, MAX_TAG_LENGTH))
  ) {
    throw invalid(
      `${at}.tags must be up to ${MAX_TAGS} text values of ${MAX_TAG_LENGTH} characters or fewer`
    );
  }
  if (!isObject(raw.templateData)) {
    throw invalid(`${at}.templateData must be an object`);
  }
  if (raw.applicationCondition != null) {
    validateCondition(raw.applicationCondition, `${at}.applicationCondition`);
  }
  const placement = raw.placement;
  if (!isObject(placement)) throw invalid(`${at}.placement must be an object`);
  if (
    !Array.isArray(placement.mediaTypes) ||
    placement.mediaTypes.length === 0 ||
    placement.mediaTypes.some((m) => m !== 'movie' && m !== 'show') ||
    new Set(placement.mediaTypes).size !== placement.mediaTypes.length
  ) {
    throw invalid(
      `${at}.placement.mediaTypes has an unknown or repeated media type`
    );
  }
  if (!isSafeInt(placement.stackOrder, 0)) {
    throw invalid(`${at}.placement.stackOrder must be a whole number`);
  }
  if (typeof placement.defaultEnabled !== 'boolean') {
    throw invalid(`${at}.placement.defaultEnabled must be true or false`);
  }
  validateElements(raw.templateData, at);
  validateAssetFields(raw.templateData, at, listed);

  const entry: SetTemplateEntry = {
    key: raw.key,
    name: raw.name,
    type: raw.type,
    tags: [...(raw.tags as string[])],
    templateData: clone(raw.templateData),
    applicationCondition: raw.applicationCondition
      ? clone(raw.applicationCondition as Record<string, unknown>)
      : null,
    placement: {
      mediaTypes: [...(placement.mediaTypes as SetMediaType[])],
      stackOrder: placement.stackOrder,
      defaultEnabled: placement.defaultEnabled,
    },
    contentHash: raw.contentHash as string,
  };
  if (typeof raw.description === 'string') entry.description = raw.description;
  if (
    typeof entry.contentHash !== 'string' ||
    entry.contentHash !== payloadHash(entry)
  ) {
    throw invalid(`${at}.contentHash does not match the template content`);
  }
  return entry;
}

function validateAssets(
  raw: unknown,
  entryNames: string[]
): { assets: SetManifest['assets']; listed: Set<string> } {
  if (!Array.isArray(raw)) throw invalid('assets must be a list');
  if (raw.length > MAX_ASSETS) {
    throw invalid(`assets has more than ${MAX_ASSETS} entries`);
  }
  const names = new Set(entryNames);
  const listed = new Set<string>();
  const assets = raw.map((asset: unknown, i: number) => {
    if (!isObject(asset) || typeof asset.file !== 'string') {
      throw invalid(`assets[${i}].file must be a file under assets/`);
    }
    const match = ASSET_FILE.exec(asset.file);
    if (!match) {
      throw invalid(
        `assets[${i}].file must be assets/<16 hex>.svg or assets/<16 hex>.png`
      );
    }
    if (
      typeof asset.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(asset.sha256)
    ) {
      throw invalid(`assets[${i}].sha256 must be a SHA-256 hex digest`);
    }
    const sha256 = asset.sha256.toLowerCase();
    if (sha256.slice(0, 16) !== match[1]) {
      throw invalid(`assets[${i}].file name does not match its sha256`);
    }
    if (!names.has(asset.file)) {
      throw invalid(`assets[${i}].file is listed but missing from the file`);
    }
    const base = asset.file.slice('assets/'.length);
    if (listed.has(base)) throw invalid(`assets[${i}].file is a duplicate`);
    listed.add(base);
    return { file: asset.file, sha256 };
  });
  return { assets, listed };
}

function optionalText(
  holder: Record<string, unknown>,
  key: string,
  at: string
): string | undefined {
  const v = holder[key];
  if (v == null) return undefined;
  if (typeof v !== 'string') throw invalid(`${at}.${key} must be text`);
  return v;
}

function validateRequires(raw: unknown): SetManifest['requires'] {
  if (raw == null) return undefined;
  if (!isObject(raw)) throw invalid('requires must be an object');
  const out: NonNullable<SetManifest['requires']> = {};
  if (raw.fonts != null) {
    if (
      !Array.isArray(raw.fonts) ||
      raw.fonts.some((f) => typeof f !== 'string')
    ) {
      throw invalid('requires.fonts must be a list of text');
    }
    out.fonts = [...raw.fonts];
  }
  if (raw.collections != null) {
    if (!Array.isArray(raw.collections)) {
      throw invalid('requires.collections must be a list');
    }
    out.collections = raw.collections.map((c, i) => {
      if (!isObject(c) || typeof c.ref !== 'string') {
        throw invalid(`requires.collections[${i}].ref must be text`);
      }
      if (c.name != null && typeof c.name !== 'string') {
        throw invalid(`requires.collections[${i}].name must be text`);
      }
      return c.name != null
        ? { ref: c.ref, name: c.name as string }
        : { ref: c.ref };
    });
  }
  return out;
}

export function validateManifest(
  json: unknown,
  entryNames: string[]
): SetManifest {
  let doc = json;
  if (typeof doc === 'string') {
    try {
      doc = JSON.parse(doc);
    } catch {
      throw new SetFormatError('NOT_OVERLAY_FILE', NOT_OVERLAY_FILE_MESSAGE);
    }
  }
  if (!isObject(doc) || doc.format !== SET_FORMAT) {
    throw new SetFormatError('NOT_OVERLAY_FILE', NOT_OVERLAY_FILE_MESSAGE);
  }
  if (typeof doc.formatVersion === 'number' && doc.formatVersion > 1) {
    throw new SetFormatError('NEWER_FORMAT', NEWER_FORMAT_MESSAGE);
  }
  if (doc.formatVersion !== 1) throw invalid('formatVersion must be 1');

  const set = doc.set;
  if (!isObject(set)) throw invalid('set must be an object');
  if (typeof set.uuid !== 'string' || !UUID_V4.test(set.uuid)) {
    throw invalid('set.uuid must be a version 4 UUID');
  }
  if (!text(set.name, 1, MAX_NAME_LENGTH) || !set.name.trim()) {
    throw invalid(`set.name must be 1 to ${MAX_NAME_LENGTH} characters`);
  }
  if (!isSafeInt(set.revision, 1)) {
    throw invalid('set.revision must be a whole number of 1 or more');
  }
  const description = optionalText(set, 'description', 'set');
  const exportedAt = optionalText(set, 'exportedAt', 'set');
  const exportedFrom = optionalText(set, 'exportedFrom', 'set');

  const { assets, listed } = validateAssets(doc.assets, entryNames);

  if (!Array.isArray(doc.templates)) throw invalid('templates must be a list');
  if (doc.templates.length > MAX_TEMPLATES) {
    throw invalid(`templates has more than ${MAX_TEMPLATES} entries`);
  }
  const templates = doc.templates.map((t, i) => validateTemplate(t, i, listed));
  const keys = new Set<string>();
  const orders = new Set<number>();
  templates.forEach((t, i) => {
    if (keys.has(t.key)) throw invalid(`templates[${i}].key is a duplicate`);
    keys.add(t.key);
    if (orders.has(t.placement.stackOrder)) {
      throw invalid(`templates[${i}].placement.stackOrder is a duplicate`);
    }
    orders.add(t.placement.stackOrder);
  });

  const requires = validateRequires(doc.requires);

  const manifest: SetManifest = {
    format: SET_FORMAT,
    formatVersion: 1,
    set: {
      uuid: set.uuid.toLowerCase(),
      name: set.name,
      revision: set.revision,
    },
    templates,
    assets,
  };
  if (description !== undefined) manifest.set.description = description;
  if (exportedAt !== undefined) manifest.set.exportedAt = exportedAt;
  if (exportedFrom !== undefined) manifest.set.exportedFrom = exportedFrom;
  if (requires) manifest.requires = requires;
  return manifest;
}
