import { getSettings } from '@server/lib/settings';

export const OWNER_USER_ID = 1;

export const isPlexUserAllowed = (plexId?: number | null): boolean =>
  !!plexId && !!getSettings().main.allowedPlexUserIds?.includes(plexId);

export const isUserAllowed = (user: {
  id: number;
  plexId?: number | null;
}): boolean => user.id === OWNER_USER_ID || isPlexUserAllowed(user.plexId);
