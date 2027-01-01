import { describe, expect, it, vi } from 'vitest';
import { refreshBeforeUnlock } from './refreshBeforeUnlock';

describe('refreshBeforeUnlock', () => {
  it('unlocks only after the refresh resolves', async () => {
    let resolve!: () => void;
    const refresh = vi.fn(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        })
    );
    const unlock = vi.fn();

    const done = refreshBeforeUnlock(refresh, unlock);
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(unlock).not.toHaveBeenCalled();

    resolve();
    await done;
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it('still unlocks when the refresh rejects', async () => {
    const unlock = vi.fn();
    await refreshBeforeUnlock(() => Promise.reject(new Error('down')), unlock);
    expect(unlock).toHaveBeenCalledTimes(1);
  });
});
