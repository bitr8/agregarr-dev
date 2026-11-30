import { OverlayLibraryConfig } from '@server/entity/OverlayLibraryConfig';
import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import { getIconPath, prepareIcon } from '@server/lib/iconManager';
import { SetRequestError } from '@server/lib/overlays/overlaySets/errors';
import {
  hashTemplateRow,
  mapAssetPaths,
  MAX_NAME_LENGTH,
  MAX_TEMPLATES,
  payloadHash,
  scanCollectionRefs,
  SetFormatError,
  SET_FORMAT,
  SET_FORMAT_VERSION,
  sha256Hex,
  validateManifest,
  type SetManifest,
  type SetMediaType,
  type SetTemplateEntry,
} from '@server/lib/overlays/overlaySets/format';
import {
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_EXPANDED_BYTES,
  MAX_ZIP_RATIO,
  MAX_ZIP_UPLOAD_BYTES,
  validateZipEntries,
} from '@server/lib/overlays/overlaySets/zipLimits';
import { getOverlayTargets } from '@server/lib/overlays/overlayTargets';
import archiver from 'archiver';
import { randomUUID } from 'crypto';
import fs from 'fs';
import StreamZip from 'node-stream-zip';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import type { DataSource } from 'typeorm';

export interface ExportMemberInput {
  templateId: number;
  mediaTypes: SetMediaType[];
  defaultEnabled: boolean;
}

export interface ExportRequest {
  setUuid?: string;
  asNew?: boolean;
  name: string;
  members: ExportMemberInput[];
}

export interface ExportDeps {
  collectionName?: (ref: string) => string | undefined;
  now?: () => Date;
  limits?: { maxZipBytes?: number; maxRatio?: number };
}

export interface ExportResult {
  filename: string;
  zip: Buffer;
  commit: () => Promise<void>;
}

const USER_ICON_PATH = /^\/api\/v1\/posters\/icons\/user\/([^/]+)$/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
}

export function memberKeyFor(
  templateName: string,
  setName: string,
  taken: Set<string>
): string {
  const prefix = `${setName} · `;
  const stripped = templateName.startsWith(prefix)
    ? templateName.slice(prefix.length)
    : templateName;
  const base = slugify(stripped) || 'template';
  let key = base;
  for (let n = 2; taken.has(key); n++) {
    const suffix = `-${n}`;
    key = slugify(base.slice(0, 64 - suffix.length)) + suffix;
  }
  return key;
}

export function collectFontFamilies(templateData: unknown): string[] {
  const fonts = new Set<string>();
  const elements =
    isObject(templateData) && Array.isArray(templateData.elements)
      ? templateData.elements
      : [];
  for (const element of elements) {
    if (!isObject(element) || !isObject(element.properties)) continue;
    const family = element.properties.fontFamily;
    if (typeof family === 'string' && family.trim()) fonts.add(family);
  }
  return [...fonts];
}

function collectUserIconPaths(templateData: unknown): string[] {
  const paths = new Set<string>();
  mapAssetPaths(templateData, (value) => {
    if (USER_ICON_PATH.test(value)) paths.add(value);
    return value;
  });
  return [...paths];
}

function validateRequest(body: unknown): ExportRequest {
  if (!isObject(body)) throw new SetRequestError(400, 'Invalid request');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH) {
    throw new SetRequestError(
      400,
      `Set name must be 1 to ${MAX_NAME_LENGTH} characters`
    );
  }
  if (body.setUuid != null && typeof body.setUuid !== 'string') {
    throw new SetRequestError(400, 'Invalid set');
  }
  if (body.asNew != null && typeof body.asNew !== 'boolean') {
    throw new SetRequestError(400, 'Invalid request');
  }
  if (!Array.isArray(body.members) || body.members.length === 0) {
    throw new SetRequestError(400, 'Choose at least one template');
  }
  if (body.members.length > MAX_TEMPLATES) {
    throw new SetRequestError(
      400,
      `A set can hold at most ${MAX_TEMPLATES} templates`
    );
  }
  const seen = new Set<number>();
  const members = body.members.map((m: unknown) => {
    if (
      !isObject(m) ||
      !Number.isSafeInteger(m.templateId) ||
      typeof m.defaultEnabled !== 'boolean' ||
      !Array.isArray(m.mediaTypes) ||
      m.mediaTypes.length === 0 ||
      m.mediaTypes.some((t) => t !== 'movie' && t !== 'show') ||
      new Set(m.mediaTypes).size !== m.mediaTypes.length
    ) {
      throw new SetRequestError(400, 'Invalid template choice');
    }
    const templateId = m.templateId as number;
    if (seen.has(templateId)) {
      throw new SetRequestError(400, 'A template is listed twice');
    }
    seen.add(templateId);
    return {
      templateId,
      mediaTypes: m.mediaTypes as SetMediaType[],
      defaultEnabled: m.defaultEnabled,
    };
  });
  return {
    setUuid: body.setUuid as string | undefined,
    asNew: body.asNew === true,
    name,
    members,
  };
}

interface PlannedMember {
  input: ExportMemberInput;
  template: OverlayTemplate;
  key: string;
  stackOrder: number;
  baseHash: string;
}

async function assertImportable(
  zip: Buffer,
  limits: NonNullable<ExportDeps['limits']>
) {
  const maxBytes = limits.maxZipBytes ?? MAX_ZIP_UPLOAD_BYTES;
  if (zip.length > maxBytes) {
    throw new SetRequestError(
      400,
      'This set is too large to export: the file would be bigger than Agregarr accepts on import.'
    );
  }
  const tempPath = path.join(
    os.tmpdir(),
    `agregarr-overlay-export-${Date.now()}-${Math.random()
      .toString(36)
      .substring(7)}.zip`
  );
  await fs.promises.writeFile(tempPath, zip);
  const reader = new StreamZip.async({ file: tempPath });
  try {
    validateZipEntries(
      await reader.entries(),
      limits.maxRatio ?? MAX_ZIP_RATIO
    );
  } catch (error) {
    throw new SetRequestError(
      400,
      `This set can't be exported: the file wouldn't pass import checks (${
        error instanceof Error ? error.message : 'invalid archive'
      }).`
    );
  } finally {
    await reader.close().catch(() => undefined);
    await fs.promises.unlink(tempPath).catch(() => undefined);
  }
}

async function buildZip(
  setJson: Buffer,
  assets: Map<string, Buffer>
): Promise<Buffer> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve, reject) => {
    sink.on('end', resolve);
    sink.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(sink);
  archive.append(setJson, { name: 'set.json' });
  for (const [file, bytes] of assets) archive.append(bytes, { name: file });
  await archive.finalize();
  await done;
  return Buffer.concat(chunks);
}

export async function buildExport(
  ds: DataSource,
  rawBody: unknown,
  deps: ExportDeps = {}
): Promise<ExportResult> {
  const req = validateRequest(rawBody);
  const setRepo = ds.getRepository(OverlaySet);
  const memberRepo = ds.getRepository(OverlaySetMember);
  const templateRepo = ds.getRepository(OverlayTemplate);

  const reuse = req.setUuid && !req.asNew ? req.setUuid.toLowerCase() : null;
  const sourceUuid = req.setUuid?.toLowerCase();
  const source = sourceUuid
    ? await setRepo.findOne({ where: { uuid: sourceUuid } })
    : null;
  if (req.setUuid && !source) throw new SetRequestError(404, 'Set not found');

  const targetSet = reuse ? source : null;
  const setUuid = targetSet ? targetSet.uuid : randomUUID();
  const revision = targetSet ? targetSet.revision + 1 : 1;

  const existingMembers = targetSet
    ? await memberRepo.find({ where: { setId: targetSet.id } })
    : [];
  const takenKeys = new Set(existingMembers.map((m) => m.memberKey));

  const planned: PlannedMember[] = [];
  const usedKeys = new Set<string>();
  for (const [index, input] of req.members.entries()) {
    const template = await templateRepo.findOne({
      where: { id: input.templateId, isActive: true },
    });
    if (!template) throw new SetRequestError(404, 'Template not found');
    if (template.isDefault) {
      throw new SetRequestError(400, 'Built-in template. Duplicate it first.');
    }
    const membership = await memberRepo.findOne({
      where: { templateId: template.id },
      relations: { set: true },
    });
    if (
      membership &&
      !membership.retired &&
      membership.set &&
      membership.set.uuid !== sourceUuid
    ) {
      throw new SetRequestError(
        400,
        `Already in ${membership.set.name}. Duplicate it first.`
      );
    }
    let key: string;
    if (targetSet && membership && membership.setId === targetSet.id) {
      key = membership.memberKey;
    } else {
      key = memberKeyFor(template.name, req.name, takenKeys);
      takenKeys.add(key);
    }
    if (usedKeys.has(key)) throw new SetRequestError(400, 'Duplicate key');
    usedKeys.add(key);
    planned.push({
      input,
      template,
      key,
      stackOrder: index,
      baseHash: hashTemplateRow(template),
    });
  }

  const assetBytes = new Map<string, Buffer>();
  const assetList: SetManifest['assets'] = [];
  const fonts = new Set<string>();
  const collectionRefs = new Set<string>();
  const entries: SetTemplateEntry[] = [];
  const tokenFor = new Map<string, string>();
  let expanded = 0;

  const tokenForPath = async (
    iconPath: string,
    templateName: string
  ): Promise<string> => {
    const cached = tokenFor.get(iconPath);
    if (cached) return cached;
    const filename = USER_ICON_PATH.exec(iconPath)?.[1] ?? '';
    let bytes: Buffer;
    try {
      bytes = await fs.promises.readFile(getIconPath(filename, 'user'));
    } catch {
      throw new SetRequestError(
        400,
        `Template "${templateName}" uses ${iconPath}, but that file is missing.`
      );
    }
    let prepared: { bytes: Buffer; filename: string };
    try {
      prepared = await prepareIcon(bytes, path.extname(filename));
    } catch (error) {
      throw new SetRequestError(
        400,
        `Template "${templateName}" uses ${iconPath}, which can't be exported: ${
          error instanceof Error ? error.message : 'unreadable image'
        }`
      );
    }
    const name = prepared.filename.slice('set-'.length);
    const sha256 = sha256Hex(prepared.bytes);
    const file = `assets/${name}`;
    if (!assetBytes.has(file)) {
      assetBytes.set(file, prepared.bytes);
      assetList.push({ file, sha256 });
      expanded += prepared.bytes.length;
    }
    const token = `set-asset:${name}`;
    tokenFor.set(iconPath, token);
    return token;
  };

  for (const m of planned) {
    const rawData = m.template.getTemplateData();
    const needed = collectUserIconPaths(rawData);
    for (const p of needed) await tokenForPath(p, m.template.name);
    const templateData = mapAssetPaths(
      rawData,
      (value) => tokenFor.get(value) ?? value
    ) as Record<string, unknown>;
    const tags = m.template.getTags();
    const applicationCondition = m.template.getApplicationCondition() ?? null;

    collectFontFamilies(rawData).forEach((f) => fonts.add(f));
    scanCollectionRefs(rawData, applicationCondition).forEach((r) =>
      collectionRefs.add(r)
    );

    const entry: SetTemplateEntry = {
      key: m.key,
      name: m.template.name,
      type: m.template.type,
      tags,
      templateData,
      applicationCondition: applicationCondition as Record<
        string,
        unknown
      > | null,
      placement: {
        mediaTypes: m.input.mediaTypes,
        stackOrder: m.stackOrder,
        defaultEnabled: m.input.defaultEnabled,
      },
      contentHash: payloadHash({ tags, templateData, applicationCondition }),
    };
    if (m.template.description) entry.description = m.template.description;
    entries.push(entry);
  }

  if (1 + assetList.length > MAX_ZIP_ENTRIES) {
    throw new SetRequestError(
      400,
      `This set has too many icons to export (${assetList.length}).`
    );
  }

  const manifest: SetManifest = {
    format: SET_FORMAT,
    formatVersion: SET_FORMAT_VERSION,
    set: {
      uuid: setUuid,
      name: req.name,
      revision,
      exportedAt: (deps.now ?? (() => new Date()))().toISOString(),
    },
    templates: entries,
    assets: assetList,
    requires: {
      fonts: [...fonts].sort(),
      collections: [...collectionRefs].sort().map((ref) => {
        const name = deps.collectionName?.(ref);
        return name ? { ref, name } : { ref };
      }),
    },
  };

  try {
    validateManifest(JSON.parse(JSON.stringify(manifest)), [
      'set.json',
      ...assetList.map((a) => a.file),
    ]);
  } catch (error) {
    if (error instanceof SetFormatError) {
      throw new SetRequestError(
        400,
        `This set can't be exported: ${error.message}`
      );
    }
    throw error;
  }

  const setJson = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  expanded += setJson.length;
  if (
    setJson.length > MAX_ZIP_ENTRY_BYTES ||
    [...assetBytes.values()].some((b) => b.length > MAX_ZIP_ENTRY_BYTES) ||
    expanded > MAX_ZIP_EXPANDED_BYTES
  ) {
    throw new SetRequestError(400, 'This set is too large to export.');
  }

  const zip = await buildZip(setJson, assetBytes);
  await assertImportable(zip, deps.limits ?? {});
  const manifestHash = `sha256:${sha256Hex(setJson)}`;

  const commit = () =>
    ds.transaction(async (em) => {
      const sets = em.getRepository(OverlaySet);
      const members = em.getRepository(OverlaySetMember);
      let row = targetSet
        ? await sets.findOne({ where: { id: targetSet.id } })
        : null;

      const holders = await members.find({
        where: planned.map((m) => ({ templateId: m.template.id })),
      });
      const foreign = holders.filter((h) => h.setId !== row?.id);
      const blocked = new Set(
        foreign.filter((h) => !h.retired).map((h) => h.templateId)
      );
      if (!row && blocked.size > 0) return;
      const released = foreign.filter((h) => h.retired);
      if (released.length) await members.remove(released);
      const writable = planned.filter((m) => !blocked.has(m.template.id));
      if (!row && writable.length === 0) return;

      if (!row) {
        row = await sets.save(
          new OverlaySet({
            uuid: setUuid,
            name: req.name,
            revision,
            origin: 'authored',
            manifestHash,
          })
        );
      } else {
        row.name = req.name;
        row.revision = revision;
        row.manifestHash = manifestHash;
        row = await sets.save(row);
      }

      const current = await members.find({ where: { setId: row.id } });
      for (const m of writable) {
        const live = await em.findOne(OverlayTemplate, {
          where: { id: m.template.id },
        });
        if (!live) continue;
        const member =
          current.find((c) => c.templateId === live.id) ??
          new OverlaySetMember({
            setId: row.id,
            memberKey: m.key,
            revisionAdded: revision,
          });
        member.templateId = live.id;
        member.basePayloadHash = m.baseHash;
        member.stackOrder = m.stackOrder;
        member.setMediaTypes(m.input.mediaTypes);
        member.defaultEnabled = m.input.defaultEnabled;
        member.retired = false;
        await members.save(member);
      }
      const written = new Set(writable.map((m) => m.template.id));
      for (const c of current) {
        if (!c.retired && !(c.templateId && written.has(c.templateId))) {
          c.retired = true;
          await members.save(c);
        }
      }
    });

  return {
    filename: `${slugify(req.name) || 'overlay-set'}.overlayset.zip`,
    zip,
    commit,
  };
}

export interface PrefillEntry {
  templateId: number;
  mediaTypes: SetMediaType[];
  stackOrder: number;
  defaultEnabled: boolean;
}

export interface PrefillResult {
  templates: PrefillEntry[];
  fonts: string[];
  set?: { name: string; nextRevision: number };
}

export async function buildPrefill(
  ds: DataSource,
  templateIds: number[],
  setUuid?: string
): Promise<PrefillResult> {
  const templateRepo = ds.getRepository(OverlayTemplate);
  const configs = await ds.getRepository(OverlayLibraryConfig).find();
  const fonts = new Set<string>();
  const templates: PrefillEntry[] = [];

  for (const [index, templateId] of templateIds.entries()) {
    const template = await templateRepo.findOne({
      where: { id: templateId, isActive: true },
    });
    if (!template) throw new SetRequestError(404, 'Template not found');
    collectFontFamilies(template.getTemplateData()).forEach((f) =>
      fonts.add(f)
    );

    const types = new Set<SetMediaType>();
    let best: number | null = null;
    let enabled = false;
    for (const config of configs) {
      const ordered = [...config.enabledOverlays].sort(
        (a, b) => b.layerOrder - a.layerOrder
      );
      const position = ordered.findIndex((o) => o.templateId === templateId);
      if (position === -1) continue;
      types.add(config.mediaType);
      best = best === null ? position : Math.min(best, position);
      if (ordered[position].enabled) enabled = true;
    }

    if (best === null) {
      const targets = getOverlayTargets(template.getTags());
      const mediaTypes: SetMediaType[] = targets.includes('main')
        ? ['movie', 'show']
        : ['show'];
      templates.push({
        templateId,
        mediaTypes,
        stackOrder: index,
        defaultEnabled: true,
      });
    } else {
      templates.push({
        templateId,
        mediaTypes: (['movie', 'show'] as SetMediaType[]).filter((t) =>
          types.has(t)
        ),
        stackOrder: best,
        defaultEnabled: enabled,
      });
    }
  }

  const result: PrefillResult = { templates, fonts: [...fonts].sort() };
  if (setUuid) {
    const set = await ds
      .getRepository(OverlaySet)
      .findOne({ where: { uuid: setUuid.toLowerCase() } });
    if (!set) throw new SetRequestError(404, 'Set not found');
    result.set = { name: set.name, nextRevision: set.revision + 1 };
  }
  return result;
}
