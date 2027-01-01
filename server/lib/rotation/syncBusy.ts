import collectionsSync from '@server/lib/collectionsSync';
import { rotationApply } from '@server/lib/rotation/rotationApply';

export function syncBusy(): boolean {
  const s = collectionsSync.status;
  return s.running || s.pending || rotationApply.status.running;
}
