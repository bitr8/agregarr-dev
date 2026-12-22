export const refreshBeforeUnlock = async (
  refresh: () => unknown,
  unlock: () => void
) => {
  try {
    await refresh();
  } catch {
    // A failed refresh only leaves the table as it was.
  }
  unlock();
};
