import { OverlaySet } from '@server/entity/OverlaySet';
import { OverlaySetMember } from '@server/entity/OverlaySetMember';
import { OverlayTemplate } from '@server/entity/OverlayTemplate';
import {
  hashTemplateRow,
  type SetMediaType,
} from '@server/lib/overlays/overlaySets/format';
import type { DataSource } from 'typeorm';

export interface ListedMember {
  key: string;
  templateId: number | null;
  name: string | null;
  stackOrder: number;
  mediaTypes: SetMediaType[];
  defaultEnabled: boolean;
  retired: boolean;
  edited: boolean;
}

export interface ListedSet {
  uuid: string;
  name: string;
  revision: number;
  origin: 'authored' | 'imported';
  shortId: string;
  members: ListedMember[];
  memberCount: number;
  editedCount: number;
}

export async function listSets(ds: DataSource): Promise<ListedSet[]> {
  const sets = await ds
    .getRepository(OverlaySet)
    .find({ order: { name: 'ASC', id: 'ASC' } });
  const members = await ds
    .getRepository(OverlaySetMember)
    .find({ order: { stackOrder: 'ASC', id: 'ASC' } });
  const templates = new Map(
    (
      await ds
        .getRepository(OverlayTemplate)
        .find({ where: { isActive: true } })
    ).map((t) => [t.id, t])
  );

  return sets.map((set) => {
    const mine: ListedMember[] = members
      .filter((m) => m.setId === set.id)
      .map((m) => {
        const live =
          m.templateId != null ? templates.get(m.templateId) : undefined;
        return {
          key: m.memberKey,
          templateId: live ? live.id : null,
          name: live?.name ?? null,
          stackOrder: m.stackOrder,
          mediaTypes: m.getMediaTypes(),
          defaultEnabled: m.defaultEnabled,
          retired: m.retired,
          edited: !!live && hashTemplateRow(live) !== m.basePayloadHash,
        };
      });
    return {
      uuid: set.uuid,
      name: set.name,
      revision: set.revision,
      origin: set.origin,
      shortId: set.uuid.slice(0, 6),
      members: mine,
      memberCount: mine.filter((m) => !m.retired && m.templateId !== null)
        .length,
      editedCount: mine.filter((m) => m.edited).length,
    };
  });
}
