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

const USER_ICON_URL =
  /^\/api\/v1\/posters\/icons\/user\/set-([0-9a-f]{16}\.[a-z0-9]+)$/;
const ASSET_TOKEN = /^set-asset:([0-9a-f]{16}\.[a-z0-9]+)$/;
const ASSET_TOKEN_SCAN = /set-asset:([0-9a-f]{16}\.[a-z0-9]+)/g;
const COLLECTION_REF = /collectionRank:([A-Za-z0-9_-]+)/g;
const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ASSET_FILE = /^assets\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HASH_PREFIX = 'sha256:';

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const sha256Hex = (data: Buffer | string): string =>
  createHash('sha256').update(data).digest('hex');

function mapAssetPaths(
  templateData: unknown,
  convert: (value: string) => string
): unknown {
  const clone = JSON.parse(JSON.stringify(templateData ?? null));
  if (!isObject(clone) || !Array.isArray(clone.elements)) return clone;
  const swap = (holder: unknown, field: string) => {
    if (isObject(holder) && typeof holder[field] === 'string') {
      holder[field] = convert(holder[field] as string);
    }
  };
  for (const element of clone.elements) {
    if (!isObject(element) || !isObject(element.properties)) continue;
    const props = element.properties;
    if (element.type === 'svg') swap(props, 'iconPath');
    else if (element.type === 'raster') swap(props, 'imagePath');
    else if (element.type === 'mapped-icon' && Array.isArray(props.mappings)) {
      props.mappings.forEach((mapping) => swap(mapping, 'iconPath'));
    }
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
  type: string;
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
      type: payload.type,
      tags,
      templateData: tokeniseAssetPaths(payload.templateData),
      applicationCondition: payload.applicationCondition ?? null,
    })
  );
}

export const payloadHash = (payload: SetPayload): string =>
  HASH_PREFIX + sha256Hex(canonicalPayload(payload));

export function scanCollectionRefs(templateData: unknown): string[] {
  const refs = new Set<string>();
  for (const match of JSON.stringify(templateData ?? null).matchAll(
    COLLECTION_REF
  )) {
    refs.add(match[1]);
  }
  return [...refs];
}

export function verifyAsset(buffer: Buffer, expectedSha256: string): boolean {
  return sha256Hex(buffer) === expectedSha256.toLowerCase();
}

const invalid = (message: string) => new SetFormatError('INVALID_SET', message);

const isPositiveInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1;

function validateTemplate(raw: unknown, index: number): SetTemplateEntry {
  const at = `templates[${index}]`;
  if (!isObject(raw)) throw invalid(`${at} must be an object`);
  if (typeof raw.key !== 'string' || !KEY_PATTERN.test(raw.key)) {
    throw invalid(`${at}.key is not a valid key`);
  }
  if (typeof raw.name !== 'string') throw invalid(`${at}.name must be text`);
  if (typeof raw.type !== 'string') throw invalid(`${at}.type must be text`);
  if (!Array.isArray(raw.tags) || raw.tags.some((t) => typeof t !== 'string')) {
    throw invalid(`${at}.tags must be a list of text`);
  }
  if (!isObject(raw.templateData)) {
    throw invalid(`${at}.templateData must be an object`);
  }
  if (raw.applicationCondition != null && !isObject(raw.applicationCondition)) {
    throw invalid(`${at}.applicationCondition must be an object or null`);
  }
  const placement = raw.placement;
  if (!isObject(placement)) throw invalid(`${at}.placement must be an object`);
  if (
    !Array.isArray(placement.mediaTypes) ||
    placement.mediaTypes.length === 0 ||
    placement.mediaTypes.some((m) => m !== 'movie' && m !== 'show')
  ) {
    throw invalid(`${at}.placement.mediaTypes has an unknown media type`);
  }
  if (
    typeof placement.stackOrder !== 'number' ||
    !Number.isInteger(placement.stackOrder) ||
    placement.stackOrder < 0
  ) {
    throw invalid(`${at}.placement.stackOrder must be a whole number`);
  }
  if (typeof placement.defaultEnabled !== 'boolean') {
    throw invalid(`${at}.placement.defaultEnabled must be true or false`);
  }
  const entry = raw as unknown as SetTemplateEntry;
  if (
    typeof entry.contentHash !== 'string' ||
    entry.contentHash !== payloadHash(entry)
  ) {
    throw invalid(`${at}.contentHash does not match the template content`);
  }
  return entry;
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
  if (typeof set.name !== 'string' || !set.name.trim()) {
    throw invalid('set.name must be text');
  }
  if (!isPositiveInt(set.revision)) {
    throw invalid('set.revision must be a whole number of 1 or more');
  }

  if (!Array.isArray(doc.templates)) throw invalid('templates must be a list');
  const templates = doc.templates.map(validateTemplate);
  const seen = new Set<string>();
  templates.forEach((t, i) => {
    if (seen.has(t.key)) throw invalid(`templates[${i}].key is a duplicate`);
    seen.add(t.key);
  });

  if (!Array.isArray(doc.assets)) throw invalid('assets must be a list');
  const names = new Set(entryNames);
  const listed = new Set<string>();
  doc.assets.forEach((asset: unknown, i: number) => {
    if (
      !isObject(asset) ||
      typeof asset.file !== 'string' ||
      !ASSET_FILE.test(asset.file) ||
      asset.file.includes('..')
    ) {
      throw invalid(`assets[${i}].file must be a file under assets/`);
    }
    if (
      typeof asset.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(asset.sha256)
    ) {
      throw invalid(`assets[${i}].sha256 must be a SHA-256 hex digest`);
    }
    if (!names.has(asset.file)) {
      throw invalid(`assets[${i}].file is listed but missing from the file`);
    }
    listed.add(asset.file.slice('assets/'.length));
  });

  templates.forEach((t, i) => {
    for (const match of JSON.stringify(t.templateData).matchAll(
      ASSET_TOKEN_SCAN
    )) {
      if (!listed.has(match[1])) {
        throw invalid(
          `templates[${i}].templateData uses asset ${match[1]} that is not listed in assets`
        );
      }
    }
  });

  return doc as unknown as SetManifest;
}
