import PlexTvAPI from '@server/api/plextv';
import { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import { getSettings } from '@server/lib/settings';

export const OWNER_USER_ID = 1;

export const isPlexUserAllowed = (plexId?: number | null): boolean =>
  !!plexId && !!getSettings().main.allowedPlexUserIds?.includes(plexId);

export const isUserAllowed = (user: {
  id: number;
  plexId?: number | null;
}): boolean => user.id === OWNER_USER_ID || isPlexUserAllowed(user.plexId);

const GRANTED_TTL_MS = 60 * 60 * 1000;
const DENIED_TTL_MS = 60 * 1000;
const accessCache = new Map<number, { ok: boolean; at: number }>();

export const clearAccessCache = (): void => accessCache.clear();

export const hasServerAccess = async (plexId: number): Promise<boolean> => {
  const hit = accessCache.get(plexId);
  if (hit && Date.now() - hit.at < (hit.ok ? GRANTED_TTL_MS : DENIED_TTL_MS)) {
    return hit.ok;
  }
  const owner = await getRepository(User).findOne({
    select: { id: true, plexToken: true },
    where: { id: OWNER_USER_ID },
  });
  const ok = await new PlexTvAPI(owner?.plexToken ?? '').checkUserAccess(
    plexId
  );
  accessCache.set(plexId, { ok, at: Date.now() });
  return ok;
};
