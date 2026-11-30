import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import {
  OverlayTemplate,
  type ApplicationCondition,
  type OverlayTemplateData,
  type OverlayTemplateType,
} from '@server/entity/OverlayTemplate';
import { ensureIcon, prepareIcon } from '@server/lib/iconManager';
import { SetRequestError } from '@server/lib/overlays/overlaySets/errors';
import {
  detokeniseAssetPaths,
  hashTemplateRow,
  SetFormatError,
  sha256Hex,
  validateManifest,
  verifyAsset,
  type SetManifest,
  type SetTemplateEntry,
} from '@server/lib/overlays/overlaySets/format';
import {
  MAX_ZIP_ENTRY_BYTES,
  validateZipEntries,
} from '@server/lib/overlays/overlaySets/zipLimits';
import fs from 'fs';
import StreamZip from 'node-stream-zip';
import os from 'os';
import path from 'path';
import type { DataSource, EntityManager } from 'typeorm';

export type RowStatus = 'new' | 'unchanged' | 'update' | 'edited' | 'retired';
export type Direction = 'new' | 'same' | 'newer' | 'older';

export type ParsedArchive =
  | { kind: 'template' }
  | {
      kind: 'set';
      manifest: SetManifest;
      manifestHash: string;
      assets: Map<string, Buffer>;
    };

const NOT_OVERLAY = () =>
  new SetFormatError(
    'NOT_OVERLAY_FILE',
    "This file isn't an overlay template or overlay set."
  );

export async function readArchive(buffer: Buffer): Promise<ParsedArchive> {
  const tempPath = path.join(
    os.tmpdir(),
    `agregarr-overlay-set-${Date.now()}-${Math.random()
      .toString(36)
      .substring(7)}.zip`
  );
  await fs.promises.writeFile(tempPath, buffer);
  const zip = new StreamZip.async({ file: tempPath });
  try {
    let entries: Awaited<ReturnType<typeof zip.entries>>;
    try {
      entries = await zip.entries();
    } catch (error) {
      if (error instanceof Error && /malicious entry/i.test(error.message)) {
        throw new SetFormatError(
          'INVALID_SET',
          'The file contains an unsafe path.'
        );
      }
      throw NOT_OVERLAY();
    }
    const names = Object.keys(entries);
    try {
      validateZipEntries(entries);
    } catch (error) {
      throw new SetFormatError(
        'INVALID_SET',
        error instanceof Error ? error.message : 'Invalid archive'
      );
    }
    if (!names.includes('set.json')) {
      if (names.includes('template.json')) return { kind: 'template' };
      throw NOT_OVERLAY();
    }

    let setJson: Buffer;
    try {
      setJson = await zip.entryData('set.json');
    } catch {
      throw NOT_OVERLAY();
    }
    if (setJson.length > MAX_ZIP_ENTRY_BYTES) {
      throw new SetFormatError('INVALID_SET', 'set.json is too large');
    }
    const manifest = validateManifest(setJson.toString('utf8'), names);

    const assets = new Map<string, Buffer>();
    for (const asset of manifest.assets) {
      let bytes: Buffer;
      try {
        bytes = await zip.entryData(asset.file);
      } catch {
        throw new SetFormatError(
          'INVALID_SET',
          `${asset.file} is damaged and can't be read.`
        );
      }
      const base = asset.file.slice('assets/'.length);
      if (
        bytes.length > MAX_ZIP_ENTRY_BYTES ||
        !verifyAsset(bytes, asset.sha256)
      ) {
        throw new SetFormatError(
          'INVALID_SET',
          `${asset.file} is damaged: its checksum does not match.`
        );
      }
      let prepared: { filename: string };
      try {
        prepared = await prepareIcon(bytes, path.extname(base));
      } catch (error) {
        throw new SetFormatError(
          'INVALID_SET',
          `${asset.file} can't be used: ${
            error instanceof Error ? error.message : 'unreadable image'
          }`
        );
      }
      if (prepared.filename !== `set-${base}`) {
        throw new SetFormatError(
          'INVALID_SET',
          `${asset.file} would be stored under a different name.`
        );
      }
      assets.set(base, bytes);
    }
    return {
      kind: 'set',
      manifest,
      manifestHash: `sha256:${sha256Hex(setJson)}`,
      assets,
    };
  } finally {
    await zip.close().catch(() => undefined);
    await fs.promises.unlink(tempPath).catch(() => undefined);
  }
}

interface PlannedRow {
  entry: SetTemplateEntry;
  member: OverlaySetMember | null;
  live: OverlayTemplate | null;
  status: Exclude<RowStatus, 'retired'>;
  noop?: boolean;
}

interface Plan {
  set: OverlaySet | null;
  rows: PlannedRow[];
  retired: { member: OverlaySetMember; name: string }[];
}

async function plan(
  em: EntityManager,
  manifest: SetManifest,
  manifestHash: string
): Promise<Plan> {
  const set = await em
    .getRepository(OverlaySet)
    .findOne({ where: { uuid: manifest.set.uuid } });
  const members = set
    ? await em.getRepository(OverlaySetMember).find({
        where: { setId: set.id },
      })
    : [];
  const sameFile =
    !!set &&
    set.revision === manifest.set.revision &&
    set.manifestHash === manifestHash;
  const byKey = new Map(members.map((m) => [m.memberKey, m]));
  const templates = em.getRepository(OverlayTemplate);

  const rows: PlannedRow[] = [];
  for (const entry of manifest.templates) {
    const member = byKey.get(entry.key) ?? null;
    const live =
      member?.templateId != null
        ? await templates.findOne({
            where: { id: member.templateId, isActive: true },
          })
        : null;
    let status: PlannedRow['status'];
    if (!member || !live) status = 'new';
    else if (sameFile) status = 'unchanged';
    else {
      const liveHash = hashTemplateRow(live);
      if (liveHash === entry.contentHash) status = 'unchanged';
      else if (liveHash === member.basePayloadHash) status = 'update';
      else if (entry.contentHash === member.basePayloadHash) {
        status = 'unchanged';
      } else status = 'edited';
    }
    rows.push({
      entry,
      member,
      live,
      status,
      noop: sameFile && status === 'unchanged',
    });
  }

  const inFile = new Set(manifest.templates.map((t) => t.key));
  const retired: Plan['retired'] = [];
  for (const member of members) {
    if (inFile.has(member.memberKey)) continue;
    const live =
      member.templateId != null
        ? await templates.findOne({ where: { id: member.templateId } })
        : null;
    retired.push({ member, name: live?.name ?? member.memberKey });
  }
  return { set, rows, retired };
}

const directionOf = (set: OverlaySet | null, manifest: SetManifest) =>
  !set
    ? 'new'
    : manifest.set.revision === set.revision
    ? 'same'
    : manifest.set.revision > set.revision
    ? 'newer'
    : 'older';

export interface InspectRow {
  key: string;
  name: string;
  status: RowStatus;
  templateId: number | null;
  currentName: string | null;
}

export interface InspectResult {
  kind: 'set';
  manifestHash: string;
  set: { uuid: string; name: string; revision: number };
  installedRevision: number | null;
  direction: Direction;
  rows: InspectRow[];
  missingFonts: string[];
  collections: { ref: string; name?: string }[];
  assetCount: number;
}

const fontKey = (family: string) =>
  family
    .split(',')[0]
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase();

export interface InspectDeps {
  installedFonts?: () => Promise<Set<string>>;
}

export async function inspectArchive(
  ds: DataSource,
  archive: Extract<ParsedArchive, { kind: 'set' }>,
  options: { expectSetUuid?: string } = {},
  deps: InspectDeps = {}
): Promise<InspectResult> {
  const { manifest } = archive;
  if (
    options.expectSetUuid &&
    options.expectSetUuid.toLowerCase() !== manifest.set.uuid
  ) {
    const expected = await ds
      .getRepository(OverlaySet)
      .findOne({ where: { uuid: options.expectSetUuid.toLowerCase() } });
    throw new SetRequestError(
      409,
      `This file is ${manifest.set.name}, not ${
        expected?.name ?? 'this set'
      }. Use Import on the toolbar instead.`,
      'WRONG_SET'
    );
  }

  const planned = await plan(ds.manager, manifest, archive.manifestHash);
  const rows: InspectRow[] = planned.rows.map((r) => ({
    key: r.entry.key,
    name: r.entry.name,
    status: r.status,
    templateId: r.live?.id ?? null,
    currentName: r.live?.name ?? null,
  }));
  for (const r of planned.retired) {
    rows.push({
      key: r.member.memberKey,
      name: r.name,
      status: 'retired',
      templateId: r.member.templateId,
      currentName: r.name,
    });
  }

  let missingFonts: string[] = [];
  const required = manifest.requires?.fonts ?? [];
  if (required.length && deps.installedFonts) {
    try {
      const installed = await deps.installedFonts();
      missingFonts = required.filter((f) => !installed.has(fontKey(f)));
    } catch {
      missingFonts = [];
    }
  }

  return {
    kind: 'set',
    manifestHash: archive.manifestHash,
    set: {
      uuid: manifest.set.uuid,
      name: manifest.set.name,
      revision: manifest.set.revision,
    },
    installedRevision: planned.set?.revision ?? null,
    direction: directionOf(planned.set, manifest),
    rows,
    missingFonts,
    collections: manifest.requires?.collections ?? [],
    assetCount: manifest.assets.length,
  };
}

export interface ImportChoices {
  skip: string[];
  replace: string[];
  copy: string[];
  allowOlder: boolean;
  expectManifestHash: string;
}

export function parseChoices(raw: unknown): ImportChoices {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new SetRequestError(400, 'Invalid choices');
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SetRequestError(400, 'Invalid choices');
  }
  const c = value as Record<string, unknown>;
  const list = (v: unknown): string[] => {
    if (v == null) return [];
    if (!Array.isArray(v) || v.some((k) => typeof k !== 'string')) {
      throw new SetRequestError(400, 'Invalid choices');
    }
    return v as string[];
  };
  if (typeof c.expectManifestHash !== 'string' || !c.expectManifestHash) {
    throw new SetRequestError(400, 'Invalid choices');
  }
  if (c.allowOlder != null && typeof c.allowOlder !== 'boolean') {
    throw new SetRequestError(400, 'Invalid choices');
  }
  return {
    skip: list(c.skip),
    replace: list(c.replace),
    copy: list(c.copy),
    allowOlder: c.allowOlder === true,
    expectManifestHash: c.expectManifestHash,
  };
}

export type RowOutcome =
  | 'created'
  | 'updated'
  | 'replaced'
  | 'copied'
  | 'unchanged'
  | 'kept'
  | 'skipped'
  | 'retired';

export interface ImportRowResult {
  key: string;
  name: string;
  templateId: number | null;
  outcome: RowOutcome;
}

export interface ImportResult {
  set: { uuid: string; name: string; revision: number };
  rows: ImportRowResult[];
  newOnReimport: boolean;
}

function validateChoices(
  choices: ImportChoices,
  planned: Plan,
  manifest: SetManifest
) {
  const statusByKey = new Map(planned.rows.map((r) => [r.entry.key, r.status]));
  const seen = new Set<string>();
  for (const [kind, keys] of [
    ['skip', choices.skip],
    ['replace', choices.replace],
    ['copy', choices.copy],
  ] as const) {
    for (const key of keys) {
      const status = statusByKey.get(key);
      if (!status) {
        throw new SetRequestError(400, `${key} is not in this set`);
      }
      if (seen.has(key)) {
        throw new SetRequestError(400, `Conflicting choices for ${key}`);
      }
      seen.add(key);
      if (kind === 'replace' && status === 'new') {
        throw new SetRequestError(
          400,
          `${key} isn't installed, nothing to replace`
        );
      }
      if (kind === 'copy' && status !== 'edited') {
        throw new SetRequestError(400, `${key} hasn't been edited`);
      }
    }
  }
  if (!planned.set) {
    const creates = planned.rows.filter(
      (r) => r.status === 'new' && !choices.skip.includes(r.entry.key)
    );
    if (creates.length === 0) {
      throw new SetRequestError(
        400,
        `Nothing to import from ${manifest.set.name}.`
      );
    }
  }
}

export interface ImportDeps {
  beforeTransaction?: () => Promise<void>;
}

function assertDirection(
  set: OverlaySet | null,
  manifest: SetManifest,
  choices: ImportChoices
) {
  if (directionOf(set, manifest) === 'older' && !choices.allowOlder) {
    throw new SetRequestError(
      409,
      `This is revision ${manifest.set.revision} of ${manifest.set.name}. You have revision ${set?.revision}.`,
      'OLDER_REVISION'
    );
  }
}

export async function importArchive(
  ds: DataSource,
  archive: Extract<ParsedArchive, { kind: 'set' }>,
  rawChoices: unknown,
  deps: ImportDeps = {}
): Promise<ImportResult> {
  const choices = parseChoices(rawChoices);
  const { manifest } = archive;
  if (choices.expectManifestHash !== archive.manifestHash) {
    throw new SetRequestError(
      409,
      'This file changed since it was checked. Choose it again.',
      'MANIFEST_CHANGED'
    );
  }

  const pre = await plan(ds.manager, manifest, archive.manifestHash);
  assertDirection(pre.set, manifest, choices);
  validateChoices(choices, pre, manifest);

  const storedUrls = new Map<string, string>();
  for (const [base, bytes] of archive.assets) {
    const url = await ensureIcon(bytes, path.extname(base));
    if (path.posix.basename(url) !== `set-${base}`) {
      throw new SetRequestError(400, `${base} was stored under another name`);
    }
    storedUrls.set(base, url);
  }

  await deps.beforeTransaction?.();

  return ds.transaction(async (em) => {
    const planned = await plan(em, manifest, archive.manifestHash);
    assertDirection(planned.set, manifest, choices);
    validateChoices(choices, planned, manifest);
    const templates = em.getRepository(OverlayTemplate);
    const members = em.getRepository(OverlaySetMember);
    const sets = em.getRepository(OverlaySet);
    const existed = planned.set !== null;

    let setRow = planned.set;
    if (!setRow) {
      setRow = await sets.save(
        new OverlaySet({
          uuid: manifest.set.uuid,
          name: manifest.set.name,
          revision: manifest.set.revision,
          origin: 'imported',
          manifestHash: archive.manifestHash,
        })
      );
    } else {
      setRow.name = manifest.set.name;
      setRow.revision = manifest.set.revision;
      setRow.manifestHash = archive.manifestHash;
      setRow = await sets.save(setRow);
    }

    const uniqueName = async (base: string) => {
      let name = base;
      for (
        let n = 1;
        await templates.findOne({ where: { name, isActive: true } });
        n++
      ) {
        name = `${base} (${n})`;
      }
      return name;
    };

    const fill = (row: OverlayTemplate, entry: SetTemplateEntry) => {
      row.setTemplateData(
        detokeniseAssetPaths(
          entry.templateData
        ) as unknown as OverlayTemplateData
      );
      row.setTags(entry.tags);
      row.setApplicationCondition(
        entry.applicationCondition as ApplicationCondition | null
      );
      row.type = entry.type as OverlayTemplateType;
    };

    const results: ImportRowResult[] = [];
    let created = 0;
    for (const r of planned.rows) {
      const { entry } = r;
      const skipped = choices.skip.includes(entry.key);
      const replace = choices.replace.includes(entry.key);
      const copy = choices.copy.includes(entry.key);
      let live = r.live;
      let outcome: RowOutcome;
      let resultName = live?.name ?? entry.name;
      let resultId = live?.id ?? null;
      let setBase = false;
      let copyReported = false;

      if (r.noop && live) {
        results.push({
          key: entry.key,
          name: live.name,
          templateId: live.id,
          outcome: 'unchanged',
        });
        continue;
      }

      if (r.status === 'new') {
        if (skipped) {
          results.push({
            key: entry.key,
            name: entry.name,
            templateId: null,
            outcome: 'skipped',
          });
          continue;
        }
        const row = new OverlayTemplate({
          name: await uniqueName(entry.name),
          description: entry.description,
          isDefault: false,
          isActive: true,
        });
        fill(row, entry);
        live = await templates.save(row);
        created++;
        outcome = 'created';
        setBase = true;
      } else if (r.status === 'unchanged') {
        outcome = 'unchanged';
        setBase = true;
        if (replace && live && hashTemplateRow(live) !== entry.contentHash) {
          fill(live, entry);
          live = await templates.save(live);
          outcome = 'replaced';
        }
      } else if (r.status === 'update') {
        if (skipped) outcome = 'skipped';
        else {
          fill(live as OverlayTemplate, entry);
          live = await templates.save(live as OverlayTemplate);
          outcome = replace ? 'replaced' : 'updated';
          setBase = true;
        }
      } else if (replace) {
        fill(live as OverlayTemplate, entry);
        live = await templates.save(live as OverlayTemplate);
        outcome = 'replaced';
        setBase = true;
      } else if (copy) {
        const copyName = `${entry.name} (set r${manifest.set.revision})`;
        const existing = await templates.findOne({
          where: { name: copyName, isActive: true },
        });
        if (existing && hashTemplateRow(existing) === entry.contentHash) {
          outcome = 'unchanged';
          resultName = existing.name;
          resultId = existing.id;
          copyReported = true;
        } else {
          const row = new OverlayTemplate({
            name: await uniqueName(copyName),
            description: entry.description,
            isDefault: false,
            isActive: true,
          });
          fill(row, entry);
          const saved = await templates.save(row);
          outcome = 'copied';
          resultName = saved.name;
          resultId = saved.id;
          copyReported = true;
        }
      } else outcome = 'kept';

      const member =
        r.member ??
        new OverlaySetMember({
          setId: setRow.id,
          memberKey: entry.key,
          revisionAdded: manifest.set.revision,
        });
      if (live) {
        member.templateId = live.id;
        if (!copyReported) {
          resultName = live.name;
          resultId = live.id;
        }
      }
      if (setBase && live) member.basePayloadHash = entry.contentHash;
      member.stackOrder = entry.placement.stackOrder;
      member.setMediaTypes(entry.placement.mediaTypes);
      member.defaultEnabled = entry.placement.defaultEnabled;
      member.retired = false;
      await members.save(member);
      results.push({
        key: entry.key,
        name: resultName,
        templateId: resultId,
        outcome,
      });
    }

    for (const r of planned.retired) {
      if (!r.member.retired) {
        r.member.retired = true;
        await members.save(r.member);
      }
      results.push({
        key: r.member.memberKey,
        name: r.name,
        templateId: r.member.templateId,
        outcome: 'retired',
      });
    }

    return {
      set: {
        uuid: setRow.uuid,
        name: setRow.name,
        revision: setRow.revision,
      },
      rows: results,
      newOnReimport: existed && created > 0,
    };
  });
}
